#!/usr/bin/env bun
// Censisce nella coda delle richieste di terze parti le issue GitHub della template
// add_new_software.yaml (Fase 6, lettura periodica senza webhook).
//   bun run issues:sync           solo le issue cambiate dall'ultimo giro riuscito
//   bun run issues:sync --all     tutte (il primo giro lo fa comunque: import iniziale)
// Repository in GITHUB_ISSUES_REPOS (default italia/catalogo-software), token in
// GITHUB_ISSUES_TOKEN o GITHUB_TOKEN (facoltativo per un repository pubblico, ma senza
// il limite è di 60 richieste l'ora). L'esecuzione viene registrata in job_runs.
import { getDb } from "../lib/db.ts";
import { syncGithubIssues } from "../services/github-issues.ts";
import { lastSuccessfulRuns, recordJob } from "../services/job-runs.ts";

const repos = (process.env.GITHUB_ISSUES_REPOS ?? "italia/catalogo-software")
  .split(",")
  .map((r) => r.trim())
  .filter(Boolean);
const token = process.env.GITHUB_ISSUES_TOKEN || process.env.GITHUB_TOKEN || undefined;

const db = getDb();
try {
  // Un'ora di margine sull'inizio dell'ultimo giro riuscito: una issue cambiata mentre il
  // giro girava non va persa. Rileggerla non fa danni (idempotente).
  const lastOk = process.argv.includes("--all") ? null : (await lastSuccessfulRuns(db, ["github-issues"])).get("github-issues");
  const since = lastOk ? new Date(lastOk.startedAt.getTime() - 3_600_000) : null;
  console.log(`issue di ${repos.join(", ")} ${since ? `cambiate dal ${since.toISOString()}` : "(tutte)"}${token ? "" : " senza token"}`);

  const stats = await recordJob(
    db,
    "github-issues",
    () => syncGithubIssues(db, { repos, token, since, log: console.log }),
    (r) => ({ ...r, repos: repos.join(", ") }),
    process.env.JOB_TRIGGER,
  );
  console.log(stats);
  process.exit(0);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
