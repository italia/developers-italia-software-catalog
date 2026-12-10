import { describe, expect, test } from "bun:test";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { appJwt, createGitHubAuth, rateLimitStats } from "./github-auth.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const NOW = Date.parse("2026-12-10T10:00:00Z");

/** fetch finto: registra le chiamate e risponde come le API delle GitHub App. */
function fakeGitHub(installations: { id: number }[] = [{ id: 42 }]) {
  const calls: { url: string; method: string; authorization: string }[] = [];
  let issued = 0;
  let clock = NOW;
  const fetch = async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method ?? "GET", authorization: headers.get("authorization") ?? "" });
    if (url.endsWith("/app/installations")) return Response.json(installations);
    if (url.endsWith("/access_tokens")) {
      issued++;
      return Response.json({ token: `ghs_${issued}`, expires_at: new Date(clock + 3_600_000).toISOString() }, { status: 201 });
    }
    return new Response("not found", { status: 404 });
  };
  return { calls, fetch, now: () => clock, advance: (ms: number) => (clock += ms) };
}

describe("appJwt", () => {
  test("firma RS256 verificabile con la chiave pubblica, emessa 60 s prima e valida 10 minuti", () => {
    const jwt = appJwt("123", privateKey, NOW);
    const [h, p, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const payload = JSON.parse(Buffer.from(p!, "base64url").toString());
    expect(payload).toEqual({ iss: "123", iat: NOW / 1000 - 60, exp: NOW / 1000 + 540 });
    const ok = createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, Buffer.from(s!, "base64url"));
    expect(ok).toBe(true);
  });
});

describe("createGitHubAuth", () => {
  test("senza credenziali nessun header, con il token statico quello", async () => {
    expect(await createGitHubAuth({}).authorization()).toBeUndefined();
    const auth = createGitHubAuth({ token: "ghp_x" });
    expect(auth.mode).toBe("token");
    expect(await auth.authorization()).toBe("Bearer ghp_x");
  });

  test("l'App trova l'unica installazione, chiede un token e lo riusa", async () => {
    const gh = fakeGitHub();
    const auth = createGitHubAuth({ token: "ghp_ignorato", app: { appId: "123", privateKey }, fetch: gh.fetch, now: gh.now });
    expect(auth.mode).toBe("app");

    // Richieste in parallelo: una sola emissione.
    const all = await Promise.all([auth.authorization(), auth.authorization(), auth.authorization()]);
    expect(all).toEqual(["Bearer ghs_1", "Bearer ghs_1", "Bearer ghs_1"]);
    expect(gh.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET https://api.github.com/app/installations",
      "POST https://api.github.com/app/installations/42/access_tokens",
    ]);
    // Le chiamate dell'App usano il JWT, non il token statico.
    expect(gh.calls.every((c) => c.authorization.startsWith("Bearer ey") && c.authorization.split(".").length === 3)).toBe(true);

    gh.advance(50 * 60_000);
    expect(await auth.authorization()).toBe("Bearer ghs_1");
    expect(gh.calls).toHaveLength(2);
  });

  test("rinnova il token a meno di 5 minuti dalla scadenza, senza rileggere le installazioni", async () => {
    const gh = fakeGitHub();
    const auth = createGitHubAuth({ app: { appId: "123", privateKey }, fetch: gh.fetch, now: gh.now });
    expect(await auth.authorization()).toBe("Bearer ghs_1");
    gh.advance(56 * 60_000);
    expect(await auth.authorization()).toBe("Bearer ghs_2");
    expect(gh.calls.filter((c) => c.url.endsWith("/app/installations"))).toHaveLength(1);
  });

  test("con GITHUB_APP_INSTALLATION_ID e la chiave su una riga", async () => {
    const gh = fakeGitHub();
    const oneLine = privateKey.replace(/\n/g, "\\n");
    const auth = createGitHubAuth({ app: { appId: "123", privateKey: oneLine, installationId: "7" }, fetch: gh.fetch, now: gh.now });
    expect(await auth.authorization()).toBe("Bearer ghs_1");
    expect(gh.calls.map((c) => c.url)).toEqual(["https://api.github.com/app/installations/7/access_tokens"]);
  });

  test("più installazioni senza GITHUB_APP_INSTALLATION_ID: errore, poi un nuovo tentativo", async () => {
    const gh = fakeGitHub([{ id: 1 }, { id: 2 }]);
    const auth = createGitHubAuth({ app: { appId: "123", privateKey }, fetch: gh.fetch, now: gh.now });
    await expect(auth.authorization()).rejects.toThrow("2 installazioni, indicare GITHUB_APP_INSTALLATION_ID");
    await auth.authorization().catch(() => {});
    expect(gh.calls).toHaveLength(2);
  });
});

describe("rateLimitStats", () => {
  const auth = { mode: "app", authorization: async () => "Bearer ghs_1" };

  test("registra credenziali e limiti di /rate_limit", async () => {
    let seen = "";
    const fetch = async (url: string, init?: RequestInit) => {
      seen = `${url} ${new Headers(init?.headers).get("authorization")}`;
      return Response.json({ resources: { core: { limit: 15000, remaining: 14200, reset: NOW / 1000 } } });
    };
    expect(await rateLimitStats(auth, fetch)).toEqual({
      githubAuth: "app",
      githubLimit: 15000,
      githubRemaining: 14200,
      githubReset: "2026-12-10T10:00:00.000Z",
    });
    expect(seen).toBe("https://api.github.com/rate_limit Bearer ghs_1");
  });

  test("senza risposta o senza credenziali resta solo il tipo di credenziali", async () => {
    const down = async () => new Response("errore", { status: 503 });
    expect(await rateLimitStats(auth, down)).toEqual({ githubAuth: "app" });
    const broken = { mode: "app", authorization: async () => Promise.reject(new Error("chiave")) };
    expect(await rateLimitStats(broken, down)).toEqual({ githubAuth: "app" });
  });
});
