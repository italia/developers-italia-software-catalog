import { describe, expect, test } from "bun:test";
import type { OnboardingRequest } from "@sw-catalog/db";
import { decisionMail, toOnboardingDto } from "./onboarding.ts";

const request: OnboardingRequest = {
  id: "r1",
  legacyId: null,
  ipa: "c_a662",
  administration: "Comune di Bari",
  contactName: "Mario Rossi",
  contactPhone: null,
  pec: "protocollo@pec.comune.bari.it",
  codeHostingUrl: "https://github.com/comune-di-bari",
  flow: "STANDARD",
  status: "REJECTED",
  verification: null,
  confirmTokenHash: null,
  confirmExpiresAt: null,
  publisherId: null,
  decidedAt: new Date("2026-12-10T10:00:00Z"),
  reviewerNote: null,
  createdAt: new Date("2026-12-09T10:00:00Z"),
  updatedAt: new Date("2026-12-10T10:00:00Z"),
};

describe("decisionMail", () => {
  test("rifiuto con nota: alla PEC, con la nota e come ripresentare la richiesta", () => {
    const m = decisionMail(request, "REJECTED", "L'organizzazione non appartiene all'ente");
    expect(m.to).toBe("protocollo@pec.comune.bari.it");
    expect(m.subject).toBe("Developers Italia: registrazione non accolta per Comune di Bari");
    expect(m.text).toContain("non è stata accolta");
    expect(m.text).toContain("Nota della redazione: L'organizzazione non appartiene all'ente");
    expect(m.text).toContain("nuova richiesta");
    expect(m.html).toContain("Nota della redazione: L&#39;organizzazione");
  });

  test("approvazione senza nota: niente riga della nota", () => {
    const m = decisionMail({ ...request, status: "APPROVED" }, "APPROVED");
    expect(m.subject).toBe("Developers Italia: registrazione approvata per Comune di Bari");
    expect(m.text).toContain("è stata approvata");
    expect(m.text).toContain("https://github.com/comune-di-bari");
    expect(m.text).not.toContain("Nota della redazione");
  });
});

test("toOnboardingDto espone la nota", () => {
  expect(toOnboardingDto({ ...request, reviewerNote: "Ok" }).reviewerNote).toBe("Ok");
});
