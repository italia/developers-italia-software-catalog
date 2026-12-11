import { describe, expect, test } from "bun:test";
import { type ExistingRequest, type LegacyRequest, importedEvents, mapLegacyRequest, planImport, touchedByNewSystem } from "./onboarding-import.ts";

const created = new Date("2025-03-01T10:00:00Z");
const updated = new Date("2025-03-05T09:00:00Z");
const completed = new Date("2025-03-04T15:30:00Z");

const legacy = (extra: Partial<LegacyRequest> = {}): LegacyRequest => ({
  id: 7,
  ipa: " c_a662 ",
  nomeReferente: "Mario Rossi ",
  amministrazione: "Comune di Bari",
  url: "https://www.GitHub.com/comunedibari/",
  createdAt: created,
  updatedAt: updated,
  onboardedCompletedAt: null,
  status: "PENDING",
  ...extra,
});

describe("mapLegacyRequest", () => {
  test("in attesa: niente data della decisione, URL normalizzato come il form nuovo", () => {
    expect(mapLegacyRequest(legacy())).toEqual({
      legacyId: 7,
      ipa: "c_a662",
      administration: "Comune di Bari",
      contactName: "Mario Rossi",
      codeHostingUrl: "https://github.com/comunedibari",
      status: "PENDING",
      decidedAt: null,
      createdAt: created,
      updatedAt: updated,
    });
  });

  test("ONBOARDED diventa APPROVED, decisa quando è stata completata la registrazione", () => {
    const m = mapLegacyRequest(legacy({ status: "ONBOARDED", onboardedCompletedAt: completed }));
    expect(m.status).toBe("APPROVED");
    expect(m.decidedAt).toEqual(completed);
  });

  test("rifiutata: la data della decisione è l'ultimo aggiornamento (il rifiuto non salvava altro)", () => {
    const m = mapLegacyRequest(legacy({ status: "REJECTED" }));
    expect(m.status).toBe("REJECTED");
    expect(m.decidedAt).toEqual(updated);
  });

  test("stato sconosciuto: errore invece di un import sbagliato", () => {
    expect(() => mapLegacyRequest(legacy({ status: "BOH" as never }))).toThrow("stato sconosciuto");
  });
});

describe("importedEvents", () => {
  test("presentazione e decisione, alle date originali", () => {
    expect(importedEvents(mapLegacyRequest(legacy({ status: "ONBOARDED", onboardedCompletedAt: completed })))).toEqual([
      { action: "created", fromStatus: null, toStatus: "PENDING", createdAt: created },
      { action: "approved", fromStatus: "PENDING", toStatus: "APPROVED", createdAt: completed },
    ]);
    expect(importedEvents(mapLegacyRequest(legacy())).map((e) => e.action)).toEqual(["created"]);
  });
});

describe("touchedByNewSystem", () => {
  const none = { pec: null, confirmTokenHash: null, reviewApprovedAt: null, registrationTokenHash: null, nativeEvents: 0 };
  test("solo dati e eventi importati: non toccata", () => {
    expect(touchedByNewSystem(none)).toBe(false);
  });
  test("PEC, token, approvazione di AgID o eventi del sistema nuovo: toccata", () => {
    expect(touchedByNewSystem({ ...none, pec: "protocollo@pec.comune.bari.it" })).toBe(true);
    expect(touchedByNewSystem({ ...none, reviewApprovedAt: new Date() })).toBe(true);
    expect(touchedByNewSystem({ ...none, nativeEvents: 1 })).toBe(true);
  });
});

describe("planImport", () => {
  const mapped = { ...mapLegacyRequest(legacy()), publisherId: null };
  const existing = (extra: Partial<ExistingRequest> = {}): ExistingRequest => ({
    ipa: mapped.ipa,
    administration: mapped.administration,
    contactName: mapped.contactName,
    codeHostingUrl: mapped.codeHostingUrl,
    status: "PENDING",
    decidedAt: null,
    publisherId: null,
    touched: false,
    ...extra,
  });

  test("nuova, uguale, aggiornata", () => {
    expect(planImport(mapped, null)).toEqual({ kind: "create" });
    expect(planImport(mapped, existing())).toEqual({ kind: "unchanged" });
    const approved = { ...mapLegacyRequest(legacy({ status: "ONBOARDED", onboardedCompletedAt: completed })), publisherId: "p1" };
    expect(planImport(approved, existing())).toEqual({ kind: "update", changed: ["status", "decidedAt", "publisherId"] });
  });

  test("un publisher già collegato non viene sostituito", () => {
    expect(planImport({ ...mapped, publisherId: "p2" }, existing({ publisherId: "p1" }))).toEqual({ kind: "unchanged" });
  });

  test("gestita dal sistema nuovo: resta com'è, con conflitto se lo stato è diverso", () => {
    expect(planImport(mapped, existing({ touched: true }))).toEqual({ kind: "kept", conflict: false });
    expect(planImport(mapped, existing({ touched: true, status: "APPROVED" }))).toEqual({ kind: "kept", conflict: true });
  });
});
