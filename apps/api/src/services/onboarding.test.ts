import { describe, expect, test } from "bun:test";
import type { OnboardingRequest } from "@sw-catalog/db";
import { decisionMail, receiptMail, reviewMail, toOnboardingDto } from "./onboarding.ts";

const request: OnboardingRequest = {
  id: "r1",
  legacyId: null,
  ipa: "c_a662",
  administration: "Comune di Bari",
  contactName: "Mario Rossi",
  contactPhone: "+390801234567",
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

describe("reviewMail", () => {
  const entity = { category: "Comuni e loro Consorzi e Associazioni", fiscalCode: "80015010723", website: "www.comune.bari.it", city: "Bari", region: "Puglia" };

  test("ai revisori, con i dati della richiesta e dell'ente e il link con il token", () => {
    const saved = process.env.DASHBOARD_URL;
    process.env.DASHBOARD_URL = "https://onboarding.example";
    const m = reviewMail({ ...request, status: "PENDING" }, entity, "tok/en+1", ["revisore@agid.gov.it", "altro@agid.gov.it"]);
    if (saved === undefined) delete process.env.DASHBOARD_URL;
    else process.env.DASHBOARD_URL = saved;
    expect(m.to).toBe("revisore@agid.gov.it, altro@agid.gov.it");
    expect(m.subject).toBe("Developers Italia: richiesta di onboarding di Comune di Bari");
    for (const s of [
      "Ente: Comune di Bari (codice IPA c_a662)",
      "Codice fiscale: 80015010723",
      "Sede: Bari, Puglia",
      "PEC dell'ente: protocollo@pec.comune.bari.it",
      "Referente: Mario Rossi",
      "Telefono del referente: +390801234567",
      "Code hosting: https://github.com/comune-di-bari",
      "https://onboarding.example/onboarding/conferma?token=tok%2Fen%2B1",
    ]) {
      expect(m.text).toContain(s);
    }
  });

  test("senza i dati facoltativi non scrive righe vuote", () => {
    const m = reviewMail({ ...request, contactPhone: null }, { category: null, fiscalCode: null, website: null, city: null, region: null }, "t", ["r@agid.gov.it"]);
    expect(m.text).not.toContain("Telefono del referente");
    expect(m.text).not.toContain("Sede:");
  });
});

test("receiptMail: alla PEC, senza link per decidere", () => {
  const m = receiptMail(request);
  expect(m.to).toBe("protocollo@pec.comune.bari.it");
  expect(m.text).toContain("in verifica da parte di AgID");
  expect(m.text).not.toContain("onboarding/conferma");
  expect(m.html).not.toContain("onboarding/conferma");
});
