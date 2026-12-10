import { describe, expect, test } from "bun:test";
import type { PrismaClient } from "@sw-catalog/db";
import { type GithubIssue, listIssues, parseIssueForm, syncGithubIssues } from "./github-issues.ts";

// Corpo reale di una issue della template add_new_software.yaml (italia/catalogo-software#56)
const BODY = `### Il software è rilevante per la Pubblica Amministrazione italiana

- [x] Confermo

### Il software NON è di titolarità di una Pubblica Amministrazione

- [x] Confermo

### Il repository contiene un file publiccode.yml valido

- [x] Confermo

### URL

https://github.com/gridpin/gridpin

### Ulteriori informazioni

GridPin is an open-source (Apache-2.0) offline geocoder.`;

describe("parseIssueForm", () => {
  test("legge URL, conferme e note della template", () => {
    expect(parseIssueForm(BODY)).toEqual({
      url: "https://github.com/gridpin/gridpin",
      declarations: { relevantForPa: true, notPaOwned: true, validPubliccode: true },
      notes: "GridPin is an open-source (Apache-2.0) offline geocoder.",
    });
  });

  test("conferme non spuntate, note vuote, URL tra parentesi angolari e CRLF", () => {
    const body = BODY.replace("- [x] Confermo", "- [ ] Confermo")
      .replace("https://github.com/gridpin/gridpin", "<https://github.com/gridpin/gridpin>.")
      .replace(/### Ulteriori informazioni[\s\S]*$/, "### Ulteriori informazioni\n\n_No response_")
      .replace(/\n/g, "\r\n");
    expect(parseIssueForm(body)).toEqual({
      url: "https://github.com/gridpin/gridpin",
      declarations: { relevantForPa: false, notPaOwned: true, validPubliccode: true },
      notes: null,
    });
  });

  test("issue non della template o senza URL", () => {
    expect(parseIssueForm(null)).toBeNull();
    expect(parseIssueForm("Il sito non funziona\n\n### Passi\n\n1. apro la pagina")).toBeNull();
    expect(parseIssueForm(BODY.replace("https://github.com/gridpin/gridpin", "_No response_"))?.url).toBeNull();
  });
});

const issue = (over: Partial<GithubIssue> = {}): GithubIssue => ({
  number: 56,
  html_url: "https://github.com/italia/catalogo-software/issues/56",
  body: BODY,
  state: "open",
  state_reason: null,
  user: { login: "gridpin-reserve" },
  created_at: "2026-11-30T10:00:00Z",
  closed_at: null,
  ...over,
});

/** fetch finto: una pagina per elemento di `pages`, collegate con l'header Link. */
function fakeFetch(pages: GithubIssue[][], seen: string[] = []) {
  return async (url: string) => {
    seen.push(url);
    const i = Number(new URL(url).searchParams.get("page") ?? 0);
    const headers = new Headers({ "content-type": "application/json" });
    if (i + 1 < pages.length) headers.set("link", `<https://api.github.com/repos/o/r/issues?page=${i + 1}>; rel="next"`);
    return new Response(JSON.stringify(pages[i] ?? []), { headers });
  };
}

test("listIssues segue la paginazione e salta le pull request", async () => {
  const seen: string[] = [];
  const out = [];
  for await (const i of listIssues("o/r", { since: new Date("2026-12-01T00:00:00Z"), fetch: fakeFetch([[issue({ number: 1 }), issue({ number: 2, pull_request: {} })], [issue({ number: 3 })]], seen) })) {
    out.push(i.number);
  }
  expect(out).toEqual([1, 3]);
  expect(seen[0]).toContain("since=2026-12-01T00%3A00%3A00.000Z");
  expect(seen[0]).toContain("state=all");
});

/** Database finto con solo ciò che usa syncGithubIssues. */
function fakeDb(catalogUrls: Record<string, string> = {}) {
  const rows: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  const db = {
    thirdPartyRequest: {
      findUnique: async ({ where }: { where: { githubRepo_githubIssueNumber: { githubRepo: string; githubIssueNumber: number } } }) =>
        rows.find((r) => r.githubRepo === where.githubRepo_githubIssueNumber.githubRepo && r.githubIssueNumber === where.githubRepo_githubIssueNumber.githubIssueNumber) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const r = { id: `r${rows.length + 1}`, status: "PENDING", ...data };
        rows.push(r);
        return r;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(rows.find((r) => r.id === where.id)!, data),
    },
    softwareUrl: {
      findFirst: async ({ where }: { where: { url: { in: string[] } } }) => {
        const url = where.url.in.find((u) => u in catalogUrls);
        return url ? { url, softwareId: catalogUrls[url] } : null;
      },
    },
    auditEvent: { create: async ({ data }: { data: Record<string, unknown> }) => events.push(data) },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  return { db: db as unknown as PrismaClient, rows, events };
}

const okCheck = async () => ({ fileUrl: "f", found: true, valid: true, name: "GridPin", errors: [], warnings: [], declaredIpa: null });
const run = (db: PrismaClient, issues: GithubIssue[]) =>
  syncGithubIssues(db, { repos: ["italia/catalogo-software"], fetch: fakeFetch([issues]), check: okCheck });

describe("syncGithubIssues", () => {
  test("una issue aperta diventa una richiesta in attesa, con il controllo del publiccode.yml", async () => {
    const { db, rows, events } = fakeDb();
    const stats = await run(db, [issue(), issue({ number: 57, body: "segnalazione generica" })]);
    expect(stats).toMatchObject({ read: 2, created: 1, skipped: 1 });
    expect(rows[0]).toMatchObject({
      source: "GITHUB_ISSUE",
      status: "PENDING",
      repositoryUrl: "https://github.com/gridpin/gridpin",
      requesterGithub: "gridpin-reserve",
      githubRepo: "italia/catalogo-software",
      githubIssueNumber: 56,
      validation: { valid: true, name: "GridPin" },
    });
    expect(events[0]).toMatchObject({ action: "created", actorType: "GITHUB" });
  });

  test("rileggere la stessa issue non cambia nulla; una modifica aggiorna la richiesta", async () => {
    const { db, rows } = fakeDb();
    await run(db, [issue()]);
    expect(await run(db, [issue()])).toMatchObject({ created: 0, unchanged: 1 });
    const edited = BODY.replace("https://github.com/gridpin/gridpin", "https://github.com/gridpin/gridpin-it");
    expect(await run(db, [issue({ body: edited })])).toMatchObject({ updated: 1 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.repositoryUrl).toBe("https://github.com/gridpin/gridpin-it");
  });

  test("issue chiusa su GitHub: l'esito viene dal motivo di chiusura", async () => {
    const { db, rows } = fakeDb({ "https://github.com/gridpin/gridpin": "sw1" });
    await run(db, [issue()]);
    expect(await run(db, [issue({ state: "closed", state_reason: "completed", closed_at: "2026-12-01T09:00:00Z" })])).toMatchObject({ closed: 1 });
    expect(rows[0]).toMatchObject({ status: "APPROVED", softwareId: "sw1" });

    // completata ma non (ancora) nel catalogo: approvata lo stesso, senza collegamento
    const done = fakeDb();
    await run(done.db, [issue({ state: "closed", state_reason: "completed", closed_at: "2026-12-01T09:00:00Z" })]);
    expect(done.rows[0]).toMatchObject({ status: "APPROVED", softwareId: null });
    expect(done.rows[0]!.reviewerNote).toContain("non risulta ancora nel catalogo");

    for (const reason of ["not_planned", "duplicate"]) {
      const other = fakeDb({ "https://github.com/gridpin/gridpin": "sw1" });
      await run(other.db, [issue({ state: "closed", state_reason: reason, closed_at: "2026-12-01T09:00:00Z" })]);
      expect(other.rows[0]).toMatchObject({ status: "REJECTED" });
      expect(other.rows[0]!.validation).toBeUndefined();
    }
  });

  test("una richiesta già decisa non viene toccata", async () => {
    const { db, rows } = fakeDb();
    await run(db, [issue()]);
    rows[0]!.status = "REJECTED";
    expect(await run(db, [issue({ state: "closed", closed_at: "2026-12-01T09:00:00Z" })])).toMatchObject({ unchanged: 1, closed: 0 });
    expect(rows[0]!.status).toBe("REJECTED");
  });
});
