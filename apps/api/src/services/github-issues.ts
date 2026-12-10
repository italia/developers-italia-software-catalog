import { Prisma, type PrismaClient, type RequestStatus } from "@sw-catalog/db";
import { normalizeUrl, type PubliccodeCheck, type ThirdPartyDeclarations } from "@sw-catalog/shared";
import { audit } from "../lib/audit.ts";
import { checkRepository, isRepositoryUrl, withoutYaml } from "./publiccode-check.ts";

// Issue GitHub della template add_new_software.yaml (oggi su italia/catalogo-software)
// censite nella stessa coda delle richieste di terze parti del form (Fase 6). Lettura
// periodica con l'API REST, senza webhook: serve solo un token, anche di sola lettura.
//
// - Le issue si riconoscono dalla struttura del corpo (sezione "### URL" e le tre
//   conferme), non dall'etichetta new-software, che su GitHub può mancare.
// - Idempotente sul vincolo unico (repo, numero): una issue modificata aggiorna la stessa
//   richiesta finché è in attesa; una issue chiusa su GitHub chiude la richiesta
//   (approvata se chiusa come completata, rifiutata se non pianificata o duplicata).
// - Il primo giro (nessuna esecuzione riuscita prima) legge tutte le issue, comprese le
//   chiuse: è l'import iniziale con lo storico. I giri successivi solo quelle cambiate.
// - Per ora non scrive su GitHub (commenti, etichette, chiusura): servirà un token o una
//   GitHub App con il permesso Issues in scrittura.

export const ISSUE_HEADINGS = {
  relevantForPa: "Il software è rilevante per la Pubblica Amministrazione italiana",
  notPaOwned: "Il software NON è di titolarità di una Pubblica Amministrazione",
  validPubliccode: "Il repository contiene un file publiccode.yml valido",
} as const satisfies Record<keyof ThirdPartyDeclarations, string>;
const URL_HEADING = "URL";
const NOTES_HEADING = "Ulteriori informazioni";

export interface IssueForm {
  /** URL del repository come scritto nella issue, null se manca o non è un URL */
  url: string | null;
  declarations: ThirdPartyDeclarations;
  notes: string | null;
}

const empty = (s: string) => !s || /^_?no response_?$/i.test(s);

/** Sezioni "### Titolo" di una issue form di GitHub. */
function sections(body: string): Map<string, string> {
  const out = new Map<string, string>();
  const parts = body.replace(/\r\n/g, "\n").split(/^###[ \t]+/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf("\n");
    const title = (nl === -1 ? part : part.slice(0, nl)).trim();
    out.set(title, nl === -1 ? "" : part.slice(nl + 1).trim());
  }
  return out;
}

/**
 * Legge il corpo di una issue creata dalla template add_new_software.yaml. Restituisce
 * null se la issue non viene da quella template (manca la sezione URL o le conferme).
 */
export function parseIssueForm(body: string | null | undefined): IssueForm | null {
  if (!body) return null;
  const s = sections(body);
  if (!s.has(URL_HEADING) || !Object.values(ISSUE_HEADINGS).some((h) => s.has(h))) return null;

  const rawUrl = s.get(URL_HEADING)!;
  const match = empty(rawUrl) ? null : rawUrl.match(/https?:\/\/[^\s<>)\]]+/i);
  const url = match ? match[0].replace(/[.,;:]+$/, "") : null;

  const checked = (heading: string) => /^\s*[-*]\s*\[[xX]\]/m.test(s.get(heading) ?? "");
  const notes = (s.get(NOTES_HEADING) ?? "").trim();
  return {
    url,
    declarations: {
      relevantForPa: checked(ISSUE_HEADINGS.relevantForPa),
      notPaOwned: checked(ISSUE_HEADINGS.notPaOwned),
      validPubliccode: checked(ISSUE_HEADINGS.validPubliccode),
    },
    notes: empty(notes) ? null : notes.slice(0, 4000),
  };
}

/** Il sottoinsieme della issue restituita dall'API REST che serve qui. */
export interface GithubIssue {
  number: number;
  html_url: string;
  body: string | null;
  state: "open" | "closed";
  state_reason?: string | null;
  user: { login: string } | null;
  created_at: string;
  closed_at: string | null;
  pull_request?: unknown;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Tutte le issue di un repository (le pull request escluse), seguendo la paginazione. */
export async function* listIssues(repo: string, opts: { token?: string; since?: Date | null; fetch?: Fetch } = {}) {
  const doFetch = opts.fetch ?? fetch;
  const params = new URLSearchParams({ state: "all", per_page: "100", sort: "updated", direction: "asc" });
  if (opts.since) params.set("since", opts.since.toISOString());
  let next: string | null = `https://api.github.com/repos/${repo}/issues?${params}`;
  while (next) {
    const res = await doFetch(next, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "developers-italia-software-catalog",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(opts.token && { Authorization: `Bearer ${opts.token}` }),
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`GitHub ${repo}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    for (const issue of (await res.json()) as GithubIssue[]) {
      if (!issue.pull_request) yield issue;
    }
    next = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
  }
}

const canonical = (url: string) => normalizeUrl(url).replace(/\/+$/, "");

export interface IssueSyncStats {
  /** Issue lette (pull request escluse) */
  read: number;
  /** Issue che non vengono dalla template */
  skipped: number;
  created: number;
  updated: number;
  /** Richieste in attesa chiuse perché la issue è stata chiusa su GitHub */
  closed: number;
  unchanged: number;
}

export interface IssueSyncOptions {
  repos: string[];
  token?: string;
  /** Solo le issue cambiate da questo momento; null o assente: tutte */
  since?: Date | null;
  fetch?: Fetch;
  /** Controllo del publiccode.yml; sostituibile nei test */
  check?: (url: string) => Promise<PubliccodeCheck | null>;
  log?: (msg: string) => void;
}

async function defaultCheck(url: string): Promise<PubliccodeCheck | null> {
  try {
    return withoutYaml(await checkRepository(url));
  } catch {
    return null;
  }
}

/**
 * Esito di una issue chiusa su GitHub, dal motivo di chiusura: "completata" (anche senza
 * motivo, come le issue chiuse prima che GitHub lo registrasse) vale approvata, perché è
 * così che si chiudono le issue dopo aver aggiunto il software; "non pianificata" o
 * "duplicata" vale rifiutata. Il software viene collegato se il repository è nel catalogo.
 */
async function closedOutcome(db: PrismaClient, issue: GithubIssue, url: string | null) {
  const found = url ? await db.softwareUrl.findFirst({ where: { url: { in: [url, `${url}.git`], mode: "insensitive" } } }) : null;
  const approved = issue.state_reason !== "not_planned" && issue.state_reason !== "duplicate";
  const day = issue.closed_at ? new Date(issue.closed_at).toLocaleDateString("it-IT", { timeZone: "Europe/Rome" }) : "?";
  const reason = { not_planned: "come non pianificata", duplicate: "come duplicata", completed: "come completata" }[issue.state_reason ?? ""] ?? "";
  return {
    status: (approved ? "APPROVED" : "REJECTED") as RequestStatus,
    softwareId: found?.softwareId ?? null,
    decidedAt: issue.closed_at ? new Date(issue.closed_at) : new Date(),
    reviewerNote: `Issue chiusa su GitHub il ${day}${reason && ` ${reason}`}; il repository ${found ? "è" : "non risulta ancora"} nel catalogo.`,
  };
}

/** Censisce le issue della template nella coda delle richieste di terze parti. */
export async function syncGithubIssues(db: PrismaClient, opts: IssueSyncOptions): Promise<IssueSyncStats> {
  const stats: IssueSyncStats = { read: 0, skipped: 0, created: 0, updated: 0, closed: 0, unchanged: 0 };
  const check = opts.check ?? defaultCheck;
  const log = opts.log ?? (() => {});

  for (const repo of opts.repos) {
    for await (const issue of listIssues(repo, { token: opts.token, since: opts.since, fetch: opts.fetch })) {
      stats.read++;
      const form = parseIssueForm(issue.body);
      if (!form || !form.url) {
        stats.skipped++;
        continue;
      }
      const url = canonical(form.url);
      const login = issue.user?.login ?? null;
      const key = { githubRepo_githubIssueNumber: { githubRepo: repo, githubIssueNumber: issue.number } };
      const existing = await db.thirdPartyRequest.findUnique({ where: key });

      if (!existing) {
        const outcome = issue.state === "closed" ? await closedOutcome(db, issue, url) : null;
        const validation = !outcome && isRepositoryUrl(url) ? await check(url) : null;
        await db.$transaction(async (tx) => {
          const r = await tx.thirdPartyRequest.create({
            data: {
              source: "GITHUB_ISSUE",
              repositoryUrl: url,
              requesterGithub: login,
              githubRepo: repo,
              githubIssueNumber: issue.number,
              githubIssueUrl: issue.html_url,
              githubIssueBody: issue.body,
              notes: form.notes,
              declarations: form.declarations as unknown as Prisma.InputJsonValue,
              validation: (validation ?? undefined) as unknown as Prisma.InputJsonValue | undefined,
              createdAt: new Date(issue.created_at),
              ...(outcome ?? {}),
            },
          });
          await audit(tx, { entityType: "third_party_requests", entityId: r.id, action: "created", actorType: "GITHUB", actorId: login, toStatus: "PENDING", data: { issue: issue.html_url } });
          if (outcome) {
            await audit(tx, { entityType: "third_party_requests", entityId: r.id, action: "closed_on_github", actorType: "GITHUB", fromStatus: "PENDING", toStatus: outcome.status, data: { stateReason: issue.state_reason ?? null } });
          }
        });
        log(`${repo}#${issue.number}: nuova richiesta ${outcome ? `(${outcome.status}, issue chiusa)` : "in attesa"} per ${url}`);
        stats.created++;
        continue;
      }

      // Una richiesta già decisa (dalla dashboard o da un giro precedente) non cambia più.
      if (existing.status !== "PENDING") {
        stats.unchanged++;
        continue;
      }

      if (issue.state === "closed") {
        const outcome = await closedOutcome(db, issue, url);
        await db.$transaction(async (tx) => {
          await tx.thirdPartyRequest.update({ where: { id: existing.id }, data: outcome });
          await audit(tx, { entityType: "third_party_requests", entityId: existing.id, action: "closed_on_github", actorType: "GITHUB", fromStatus: "PENDING", toStatus: outcome.status, data: { stateReason: issue.state_reason ?? null } });
        });
        log(`${repo}#${issue.number}: issue chiusa su GitHub, richiesta ${outcome.status}`);
        stats.closed++;
        continue;
      }

      if (existing.githubIssueBody === issue.body) {
        stats.unchanged++;
        continue;
      }
      const urlChanged = existing.repositoryUrl !== url;
      const validation = urlChanged ? (isRepositoryUrl(url) ? await check(url) : null) : undefined;
      await db.$transaction(async (tx) => {
        await tx.thirdPartyRequest.update({
          where: { id: existing.id },
          data: {
            repositoryUrl: url,
            githubIssueBody: issue.body,
            notes: form.notes,
            declarations: form.declarations as unknown as Prisma.InputJsonValue,
            ...(validation !== undefined && { validation: validation ? (validation as unknown as Prisma.InputJsonValue) : Prisma.DbNull }),
          },
        });
        await audit(tx, { entityType: "third_party_requests", entityId: existing.id, action: "updated", actorType: "GITHUB", actorId: login, data: { issue: issue.html_url, urlChanged } });
      });
      log(`${repo}#${issue.number}: issue modificata, richiesta aggiornata`);
      stats.updated++;
    }
  }
  return stats;
}
