#!/usr/bin/env bun
// Migrazione delle richieste di onboarding-italia (tabella "RepositoryRequest" del suo
// database) in onboarding_requests, con la cronologia in audit_events.
//
//   ONBOARDING_DATABASE_URL=postgresql://… bun run db:import:onboarding [--dry-run] [--verbose]
//
// Il database di onboarding-italia si legge soltanto. Lo script è idempotente e si rilancia
// fino al cutover, mentre onboarding-italia è ancora in uso:
//   - le richieste nuove vengono create (legacy_id = id originale), con le date originali;
//   - quelle già importate vengono aggiornate se nel frattempo sono cambiate (per esempio una
//     richiesta in attesa poi registrata), a meno che non le abbia già prese in carico il
//     sistema nuovo: allora restano come sono, e un esito diverso viene segnalato;
//   - il publisher si collega cercando il codice IPA in publishers.alternative_id, oppure
//     l'URL tra i code hosting; un publisher già collegato non si cambia;
//   - per ogni richiesta, eventi sintetici in audit_events ("created" e, se c'è, "approved"
//     o "rejected"), con data.imported = "onboarding-italia".
// PEC, telefono e flusso non erano salvati da onboarding-italia: restano NULL.
//
// Il codice IPA deve essere in ipa_entities (chiave esterna): va lanciato dopo `bun run
// ipa:sync`. Le richieste di enti che non sono più in IndicePA vengono saltate e riportate.
import { parseArgs } from "node:util";
import { normalizeUrl } from "@sw-catalog/shared";
import { SQL } from "bun";
import { getDb } from "../src/index.ts";
import {
  type ExistingRequest,
  IMPORT_SOURCE,
  type ImportedEvent,
  importedEvents,
  type LegacyRequest,
  mapLegacyRequest,
  planImport,
  touchedByNewSystem,
} from "../src/onboarding-import.ts";

const { values: args } = parseArgs({
  options: {
    "dry-run": { type: "boolean", short: "n", default: false },
    verbose: { type: "boolean", short: "v", default: false },
  },
});
const dryRun = args["dry-run"];
const LIST_LIMIT = args.verbose ? Infinity : 15;

const sourceUrl = process.env.ONBOARDING_DATABASE_URL;
if (!sourceUrl) {
  console.error("ONBOARDING_DATABASE_URL non impostata: serve la connessione (in sola lettura) al database di onboarding-italia");
  process.exit(1);
}

// --- Lettura da onboarding-italia ----------------------------------------------------------

// Client Postgres di Bun, in una transazione di sola lettura.
const source = new SQL(sourceUrl);
let legacy: LegacyRequest[];
try {
  legacy = await source.begin("read only", (tx) => tx<LegacyRequest[]>`
    SELECT "id", "ipa", "nomeReferente", "amministrazione", "url", "createdAt", "updatedAt",
           "onboardedCompletedAt", "status"::text AS "status"
      FROM "RepositoryRequest" ORDER BY "id"`);
} finally {
  await source.close();
}
console.log(`onboarding-italia: ${legacy.length} richieste`);

// --- Stato attuale del database dell'API ------------------------------------------------------

const db = getDb();

const entities = new Map((await db.ipaEntity.findMany({ select: { ipa: true } })).map((e) => [e.ipa.toLowerCase(), e.ipa]));
if (entities.size === 0) {
  console.error("ipa_entities è vuota: lancia prima `bun run ipa:sync`");
  process.exit(1);
}

const hostingKey = (url: string) => normalizeUrl(url).replace(/\/+$/, "").replace(/\.git$/, "").toLowerCase();
const publishers = await db.publisher.findMany({ select: { id: true, alternativeId: true, codeHosting: { select: { url: true } } } });
const byIpa = new Map<string, string>();
const byHosting = new Map<string, string>();
for (const p of publishers) {
  if (p.alternativeId) byIpa.set(p.alternativeId.toLowerCase(), p.id);
  for (const h of p.codeHosting) byHosting.set(hostingKey(h.url), p.id);
}

const imported = await db.onboardingRequest.findMany({
  where: { legacyId: { not: null } },
  select: {
    id: true,
    legacyId: true,
    ipa: true,
    administration: true,
    contactName: true,
    codeHostingUrl: true,
    status: true,
    decidedAt: true,
    publisherId: true,
    pec: true,
    confirmTokenHash: true,
    reviewApprovedAt: true,
    registrationTokenHash: true,
  },
});
const events = await db.auditEvent.findMany({
  where: { entityType: "onboarding_requests", entityId: { in: imported.map((r) => r.id) } },
  select: { entityId: true, action: true, data: true },
});
const isImported = (data: unknown) => typeof data === "object" && data !== null && (data as Record<string, unknown>).imported === IMPORT_SOURCE;
const importedActions = new Map<string, Set<string>>();
const nativeEvents = new Map<string, number>();
for (const e of events) {
  if (isImported(e.data)) {
    if (!importedActions.has(e.entityId)) importedActions.set(e.entityId, new Set());
    importedActions.get(e.entityId)!.add(e.action);
  } else {
    nativeEvents.set(e.entityId, (nativeEvents.get(e.entityId) ?? 0) + 1);
  }
}
const existingByLegacy = new Map(imported.map((r) => [r.legacyId!, r]));

// --- Confronto e scrittura -----------------------------------------------------------------

const count = { created: 0, updated: 0, unchanged: 0, kept: 0, skipped: 0, events: 0, withPublisher: 0 };
const missingIpa: string[] = [];
const conflicts: string[] = [];
const updates: string[] = [];
const approvedWithoutPublisher: string[] = [];

const eventData = (legacyId: number, e: ImportedEvent, contactName: string) => ({
  entityType: "onboarding_requests",
  action: e.action,
  // La decisione la prendeva AgID fuori da onboarding-italia: chi l'ha presa non è noto.
  actorType: e.action === "created" ? ("REQUESTER" as const) : ("SYSTEM" as const),
  actorId: e.action === "created" ? contactName : IMPORT_SOURCE,
  fromStatus: e.fromStatus,
  toStatus: e.toStatus,
  createdAt: e.createdAt,
  data: { imported: IMPORT_SOURCE, legacyId },
});

for (const row of legacy) {
  const mapped = mapLegacyRequest(row);
  const label = `#${row.id} ${mapped.administration} (${mapped.ipa}) ${mapped.codeHostingUrl}`;

  const ipa = entities.get(mapped.ipa.toLowerCase());
  if (!ipa) {
    count.skipped++;
    missingIpa.push(`${label}, ${mapped.status}`);
    continue;
  }
  const publisherId = byIpa.get(ipa.toLowerCase()) ?? byHosting.get(hostingKey(mapped.codeHostingUrl)) ?? null;
  const target = { ...mapped, ipa, publisherId };

  const found = existingByLegacy.get(row.id);
  const existing: ExistingRequest | null = found
    ? {
        ...found,
        touched: touchedByNewSystem({ ...found, nativeEvents: nativeEvents.get(found.id) ?? 0 }),
      }
    : null;
  const plan = planImport(target, existing);

  if (plan.kind === "kept") {
    count.kept++;
    if (plan.conflict) conflicts.push(`${label}: onboarding-italia dice ${mapped.status}, il sistema nuovo ${existing!.status}`);
    continue;
  }

  const finalPublisher = existing?.publisherId ?? publisherId;
  if (finalPublisher) count.withPublisher++;
  else if (mapped.status === "APPROVED") approvedWithoutPublisher.push(label);

  const done = found ? (importedActions.get(found.id) ?? new Set<string>()) : new Set<string>();
  const missingEvents = importedEvents(mapped).filter((e) => !done.has(e.action));
  count.events += missingEvents.length;

  if (plan.kind === "create") count.created++;
  else if (plan.kind === "update") {
    count.updated++;
    updates.push(`${label}: ${plan.changed.join(", ")}`);
  } else count.unchanged++;

  if (dryRun || (plan.kind === "unchanged" && missingEvents.length === 0)) continue;

  await db.$transaction(async (tx) => {
    let id = found?.id;
    if (plan.kind === "create") {
      const r = await tx.onboardingRequest.create({
        data: {
          legacyId: mapped.legacyId,
          ipa,
          administration: mapped.administration,
          contactName: mapped.contactName,
          codeHostingUrl: mapped.codeHostingUrl,
          status: mapped.status,
          decidedAt: mapped.decidedAt,
          publisherId,
          createdAt: mapped.createdAt,
          updatedAt: mapped.updatedAt,
        },
      });
      id = r.id;
    } else if (plan.kind === "update") {
      await tx.onboardingRequest.update({
        where: { id: found!.id },
        data: {
          ipa,
          administration: mapped.administration,
          contactName: mapped.contactName,
          codeHostingUrl: mapped.codeHostingUrl,
          status: mapped.status,
          decidedAt: mapped.decidedAt,
          ...(!found!.publisherId && publisherId && { publisherId }),
          updatedAt: mapped.updatedAt,
        },
      });
    }
    if (missingEvents.length) {
      await tx.auditEvent.createMany({ data: missingEvents.map((e) => ({ ...eventData(mapped.legacyId, e, mapped.contactName), entityId: id! })) });
    }
  });
}

// --- Riepilogo ---------------------------------------------------------------------------------

const list = (title: string, items: string[]) => {
  if (items.length === 0) return;
  console.log(`\n${title} (${items.length}):`);
  for (const line of items.slice(0, LIST_LIMIT)) console.log(`  - ${line}`);
  if (items.length > LIST_LIMIT) console.log(`  … altri ${items.length - LIST_LIMIT} (--verbose per vederli tutti)`);
};

list("Saltate: codice IPA non presente in ipa_entities (ente cessato, codice sbagliato o ipa:sync da lanciare)", missingIpa);
list("Aggiornate", updates);
list("Gestite dal sistema nuovo con un esito diverso da onboarding-italia (lasciate com'erano)", conflicts);
list("Registrate ma senza publisher nel database (manca un db:import recente?)", approvedWithoutPublisher);

console.log(
  `\nRichieste: ${legacy.length}. Nuove: ${count.created}, aggiornate: ${count.updated}, uguali: ${count.unchanged}, ` +
    `gestite dal sistema nuovo (lasciate): ${count.kept}, saltate: ${count.skipped}. ` +
    `Con publisher: ${count.withPublisher}. Eventi della cronologia ${dryRun ? "da creare" : "creati"}: ${count.events}.` +
    (dryRun ? " --dry-run: niente è stato scritto." : ""),
);
await db.$disconnect();
