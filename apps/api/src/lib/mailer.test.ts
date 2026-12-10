import { afterEach, describe, expect, test } from "bun:test";
import { addressing } from "./mailer";

const mail = { to: "ente@pec.example.it", cc: "copia@example.it", bcc: "nascosta@example.it", subject: "Oggetto", text: "", html: "" };

describe("addressing", () => {
  afterEach(() => {
    delete process.env.EMAIL_OVERRIDE_RECIPIENT;
  });

  test("senza override l'email va ai destinatari indicati", () => {
    expect(addressing(mail)).toEqual({ to: mail.to, cc: mail.cc, bcc: mail.bcc, subject: "Oggetto" });
  });

  test("EMAIL_OVERRIDE_RECIPIENT reindirizza tutto, copie comprese", () => {
    process.env.EMAIL_OVERRIDE_RECIPIENT = "dev@example.com";
    expect(addressing(mail)).toEqual({ to: "dev@example.com", cc: undefined, bcc: undefined, subject: "[per ente@pec.example.it] Oggetto" });
  });

  test("le email direct vanno sempre al destinatario (magic link)", () => {
    process.env.EMAIL_OVERRIDE_RECIPIENT = "dev@example.com";
    expect(addressing({ ...mail, cc: undefined, bcc: undefined, to: "nome@innovazione.gov.it", direct: true })).toEqual({
      to: "nome@innovazione.gov.it",
      cc: undefined,
      bcc: undefined,
      subject: "Oggetto",
    });
  });
});
