// Credenziali delle API di GitHub: GitHub App, token statico o nessuna.
//
// Con la GitHub App (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY e, se l'App ha più
// installazioni, GITHUB_APP_INSTALLATION_ID) il crawler usa token di installazione
// da un'ora, rinnovati prima della scadenza, con un limite di richieste dell'App
// invece di quello condiviso dell'utente a cui appartiene un token personale.
// I repository pubblici si leggono anche fuori dall'installazione.
import { createSign } from "node:crypto";
import { config } from "./config.ts";
import { fetchWithRetry } from "./http.ts";

const API = "https://api.github.com";
/** Il token di installazione si rinnova quando mancano meno di 5 minuti alla scadenza. */
const REFRESH_MARGIN_MS = 5 * 60_000;

export interface GitHubAppCredentials {
  appId: string;
  privateKey: string;
  installationId?: string;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/** JWT RS256 dell'App: emesso 60 s nel passato per gli orologi non allineati, scade dopo 9 minuti (GitHub accetta al massimo 10). */
export function appJwt(appId: string, privateKey: string, now = Date.now()): string {
  const iat = Math.floor(now / 1000) - 60;
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iat, exp: iat + 600, iss: appId }));
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(privateKey);
  return `${header}.${payload}.${b64url(signature)}`;
}

export function createGitHubAuth(opts: { token?: string; app?: GitHubAppCredentials; fetch?: Fetch; now?: () => number }) {
  const { token, app } = opts;
  const doFetch: Fetch = opts.fetch ?? ((url, init) => fetchWithRetry(url, init ?? {}));
  const now = opts.now ?? Date.now;
  // Chiave con i ritorni a capo scritti come \n (variabili d'ambiente su una riga).
  const privateKey = app?.privateKey.replace(/\\n/g, "\n");
  let installationId = app?.installationId || undefined;
  let cached: { token: string; expiresAt: number } | null = null;
  let pending: Promise<string> | null = null;

  const appHeaders = () => ({
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    Authorization: `Bearer ${appJwt(app!.appId, privateKey!, now())}`,
  });

  async function installationToken(): Promise<string> {
    if (!installationId) {
      const res = await doFetch(`${API}/app/installations`, { headers: appHeaders() });
      if (!res.ok) throw new Error(`GitHub App ${app!.appId}: installazioni non leggibili (HTTP ${res.status})`);
      const list = (await res.json()) as { id: number }[];
      if (list.length !== 1) {
        throw new Error(`GitHub App ${app!.appId}: ${list.length} installazioni, indicare GITHUB_APP_INSTALLATION_ID`);
      }
      installationId = String(list[0]!.id);
    }
    const res = await doFetch(`${API}/app/installations/${installationId}/access_tokens`, { method: "POST", headers: appHeaders() });
    if (!res.ok) throw new Error(`GitHub App ${app!.appId}: token di installazione non emesso (HTTP ${res.status})`);
    const body = (await res.json()) as { token: string; expires_at: string };
    cached = { token: body.token, expiresAt: Date.parse(body.expires_at) };
    return body.token;
  }

  return {
    mode: app ? ("app" as const) : token ? ("token" as const) : ("anonymous" as const),

    /** Valore dell'header Authorization, o undefined senza credenziali. */
    async authorization(): Promise<string | undefined> {
      if (!app) return token ? `Bearer ${token}` : undefined;
      if (cached && cached.expiresAt - now() > REFRESH_MARGIN_MS) return `Bearer ${cached.token}`;
      // Una sola richiesta anche con molti repository elaborati in parallelo.
      pending ??= installationToken().finally(() => {
        pending = null;
      });
      return `Bearer ${await pending}`;
    },
  };
}

/**
 * Limiti delle API REST di GitHub con le credenziali del crawler, registrati a fine
 * giro per lo stato degli strumenti: l'API non ha la chiave dell'App per leggerli.
 * GET /rate_limit non consuma richieste. Senza risposta resta solo githubAuth.
 */
export async function rateLimitStats(
  auth: { mode: string; authorization(): Promise<string | undefined> },
  doFetch: Fetch = (url, init) => fetchWithRetry(url, init ?? {}),
): Promise<Record<string, number | string>> {
  const stats: Record<string, number | string> = { githubAuth: auth.mode };
  try {
    const authorization = await auth.authorization();
    const headers: Record<string, string> = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    if (authorization) headers.Authorization = authorization;
    const res = await doFetch(`${API}/rate_limit`, { headers });
    if (!res.ok) return stats;
    const core = ((await res.json()) as { resources: { core: { limit: number; remaining: number; reset: number } } }).resources.core;
    return { ...stats, githubLimit: core.limit, githubRemaining: core.remaining, githubReset: new Date(core.reset * 1000).toISOString() };
  } catch {
    return stats;
  }
}

export const githubAuth = createGitHubAuth({
  token: config.githubToken,
  app:
    config.githubAppId && config.githubAppPrivateKey
      ? { appId: config.githubAppId, privateKey: config.githubAppPrivateKey, installationId: config.githubAppInstallationId }
      : undefined,
});
