import { afterEach, describe, expect, test } from "bun:test";
import { addressing, mailer, pecConfig, renderMail } from "./mailer";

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

describe("renderMail", () => {
  test("stessa sorgente per HTML e testo, con l'escape e gli URL resi link", () => {
    const { html, text } = renderMail("Titolo", [
      { box: [{ p: "Intestazione <b>per AgID</b>" }, { list: [["Ente", "Comune"], ["Telefono", null]] }] },
      { divider: true },
      { p: "Vedi https://example.it/pagina." },
      { button: "Conferma", url: "https://example.it/ok?a=1&b=2" },
    ]);
    expect(html).toContain("Intestazione &lt;b&gt;per AgID&lt;/b&gt;");
    expect(html).toContain("font-style:italic");
    expect(html).toContain('<a href="https://example.it/pagina" style="color:#0066cc">https://example.it/pagina</a>.');
    expect(html).toContain('href="https://example.it/ok?a=1&amp;b=2"');
    expect(html).not.toContain("Telefono");
    expect(text).toBe(
      "Intestazione <b>per AgID</b>\n\n- Ente: Comune\n\n----------------------------------------\n\nVedi https://example.it/pagina.\n\nConferma: https://example.it/ok?a=1&b=2",
    );
  });
});

describe("casella PEC", () => {
  const keys = ["PEC_SMTP_HOST", "PEC_SMTP_PORT", "PEC_SMTP_SECURE", "PEC_SMTP_USERNAME", "PEC_SMTP_PASSWORD", "PEC_FROM"] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  test("senza PEC_SMTP_HOST non è configurata, e un invio sul canale pec fallisce con un messaggio chiaro", async () => {
    for (const k of keys) delete process.env[k];
    expect(pecConfig()).toBeNull();
    await expect(mailer.send({ ...mail, channel: "pec" })).rejects.toThrow("Invio PEC non configurato");
  });

  test("default del gestore: porta 465 con TLS, mittente = utente della casella", () => {
    for (const k of keys) delete process.env[k];
    process.env.PEC_SMTP_HOST = "smtps.pec.example.it";
    process.env.PEC_SMTP_USERNAME = "developers@pec.example.it";
    expect(pecConfig()).toMatchObject({ host: "smtps.pec.example.it", port: 465, secure: true, from: "developers@pec.example.it" });
    process.env.PEC_FROM = "Developers Italia <developers@pec.example.it>";
    process.env.PEC_SMTP_PORT = "1025";
    process.env.PEC_SMTP_SECURE = "false";
    expect(pecConfig()).toMatchObject({ port: 1025, secure: false, from: "Developers Italia <developers@pec.example.it>" });
  });
});
