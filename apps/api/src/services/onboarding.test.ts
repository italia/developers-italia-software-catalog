import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { OnboardingRequest } from "@sw-catalog/db";
import { toOnboardingDto } from "./onboarding.ts";
import { registrationMail, rejectionMail, reviewRequestMail } from "./onboarding-mails.ts";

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
  status: "PENDING",
  verification: null,
  confirmTokenHash: null,
  confirmExpiresAt: null,
  reviewApprovedAt: null,
  reviewApprovedBy: null,
  registrationTokenHash: null,
  registrationExpiresAt: null,
  publisherId: null,
  decidedAt: null,
  reviewerNote: null,
  createdAt: new Date("2026-12-09T10:00:00Z"),
  updatedAt: new Date("2026-12-10T10:00:00Z"),
};
const approved = { ...request, reviewApprovedAt: new Date("2026-12-10T09:30:00Z"), reviewApprovedBy: "link nell'email ai revisori" };
const entity = { category: "Comuni e loro Consorzi e Associazioni", fiscalCode: "80015010723", website: "www.comune.bari.it", city: "Bari", region: "Puglia" };
const reviewers = ["revisore@agid.gov.it", "altro@agid.gov.it"];

const saved = { url: process.env.DASHBOARD_URL, pec: process.env.ONBOARDING_SEND_TO_PEC };
beforeEach(() => {
  process.env.DASHBOARD_URL = "https://onboarding.example";
  delete process.env.ONBOARDING_SEND_TO_PEC;
});
afterEach(() => {
  for (const [k, v] of [["DASHBOARD_URL", saved.url], ["ONBOARDING_SEND_TO_PEC", saved.pec]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("toOnboardingDto", () => {
  test("fase della richiesta in attesa: prima AgID, poi l'ente", () => {
    expect(toOnboardingDto(request).stage).toBe("AWAITING_REVIEW");
    expect(toOnboardingDto(approved).stage).toBe("AWAITING_REGISTRATION");
    expect(toOnboardingDto({ ...approved, status: "APPROVED" }).stage).toBeNull();
    expect(toOnboardingDto(approved).reviewApprovedAt).toBe("2026-12-10T09:30:00.000Z");
  });
});

describe("1. reviewRequestMail, ai revisori di AgID", () => {
  test("intestazione di onboarding-italia con i dati della richiesta e il pulsante per decidere", () => {
    const m = reviewRequestMail(request, entity, "tok/en+1", reviewers);
    expect(m.to).toBe("revisore@agid.gov.it, altro@agid.gov.it");
    expect(m.subject).toBe("Developers Italia: richiesta di onboarding di Comune di Bari da approvare");
    for (const s of [
      "In data odierna è stata inserita tramite il portale https://onboarding.example/",
      "- Ente: Comune di Bari (c_a662)",
      "- Codice fiscale: 80015010723",
      "- Sede: Bari, Puglia",
      "- Referente: Mario Rossi",
      "- Telefono referente: +390801234567",
      "- PEC: protocollo@pec.comune.bari.it",
      "- URL code hosting: https://github.com/comune-di-bari",
      "Al fine di verificare che la richiesta pervenga effettivamente dall'Ente dichiarato",
      "Approva o rifiuta la richiesta: https://onboarding.example/onboarding/conferma?token=tok%2Fen%2B1",
      "riceverete a questo indirizzo il messaggio da inoltrare alla PEC protocollo@pec.comune.bari.it",
    ]) {
      expect(m.text).toContain(s);
    }
    expect(m.html).toContain("font-style:italic");
    expect(m.html).toContain('href="https://onboarding.example/onboarding/conferma?token=tok%2Fen%2B1"');
  });

  test("con l'invio diretto spiega che l'ente riceverà il link alla PEC", () => {
    process.env.ONBOARDING_SEND_TO_PEC = "true";
    expect(reviewRequestMail(request, entity, "t", reviewers).text).toContain("l'ente riceverà alla PEC protocollo@pec.comune.bari.it il link");
  });

  test("senza i dati facoltativi non scrive righe vuote", () => {
    const m = reviewRequestMail({ ...request, contactPhone: null }, { category: null, fiscalCode: null, website: null, city: null, region: null }, "t", reviewers);
    expect(m.text).not.toContain("Telefono referente");
    expect(m.text).not.toContain("Sede:");
  });
});

describe("2. registrationMail, il link di conferma per l'ente", () => {
  const expires = new Date("2027-01-09T10:00:00Z");

  test("flag spento: ai revisori, con l'intestazione da inoltrare e sotto il messaggio per l'ente", () => {
    const m = registrationMail(approved, "reg-token", expires, reviewers);
    expect(m.forwarded).toBe(true);
    expect(m.channel).toBeUndefined();
    expect(m.to).toBe("revisore@agid.gov.it, altro@agid.gov.it");
    expect(m.subject).toBe("Da inoltrare alla PEC protocollo@pec.comune.bari.it - Developers Italia: conferma la registrazione di https://github.com/comune-di-bari");
    const [header, message] = m.text.split("----------------------------------------");
    expect(header).toContain("In data 9 dicembre 2026 è stata inserita");
    expect(header).toContain("è necessario inviare all'indirizzo PEC protocollo@pec.comune.bari.it il messaggio sotto riportato");
    expect(message).toContain("Gentile Comune di Bari,");
    expect(message).toContain("ci è pervenuta la richiesta di aggiungere la URL https://github.com/comune-di-bari");
    expect(message).toContain("La richiesta è stata effettuata dal seguente referente: Mario Rossi.");
    expect(message).toContain("Completa la registrazione: https://onboarding.example/onboarding/registra?token=reg-token");
    expect(message).toContain("valido fino al 9 gennaio 2027");
    expect(message).not.toContain("inoltrare");
  });

  test("flag acceso: direttamente alla PEC dell'ente, senza intestazione", () => {
    process.env.ONBOARDING_SEND_TO_PEC = "true";
    const m = registrationMail(approved, "reg-token", expires, reviewers);
    expect(m.forwarded).toBe(false);
    expect(m.channel).toBe("pec");
    expect(m.to).toBe("protocollo@pec.comune.bari.it");
    expect(m.subject).toBe("Developers Italia: conferma la registrazione di https://github.com/comune-di-bari");
    expect(m.text.startsWith("Gentile Comune di Bari,")).toBe(true);
    expect(m.text).not.toContain("inoltrare");
  });
});

describe("3. rejectionMail", () => {
  test("con la nota dei revisori, da inoltrare", () => {
    const m = rejectionMail({ ...request, status: "REJECTED" }, "L'organizzazione non appartiene all'ente", reviewers);
    expect(m.forwarded).toBe(true);
    expect(m.text).toContain("non è stata accolta");
    expect(m.text).toContain("Nota della redazione: L'organizzazione non appartiene all'ente");
    expect(m.html).toContain("Nota della redazione: L&#39;organizzazione");
  });

  test("senza nota non scrive la riga", () => {
    process.env.ONBOARDING_SEND_TO_PEC = "true";
    const m = rejectionMail({ ...request, status: "REJECTED" }, null, reviewers);
    expect(m.to).toBe("protocollo@pec.comune.bari.it");
    expect(m.text).not.toContain("Nota della redazione");
  });
});
