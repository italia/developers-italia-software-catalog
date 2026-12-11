import nodemailer, { type Transporter } from "nodemailer";

// Invio delle email con due trasporti:
//   - SMTP_* per tutto (magic link, email ai revisori di AgID, terze parti);
//   - PEC_SMTP_* per i messaggi all'ente quando partono direttamente alla sua PEC
//     (ONBOARDING_SEND_TO_PEC=true): una casella PEC del gestore, così il messaggio arriva
//     come PEC e non viene rifiutato dalle caselle che accettano solo PEC.
// In sviluppo arrivano entrambi in Mailpit (bun run infra:mail, http://localhost:8025).
// Da spostare in packages/mailer con i template MJML di onboarding-italia (Fase 6).

export type Channel = "smtp" | "pec";

interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

function smtpConfig(): SmtpConfig {
  return {
    host: process.env.SMTP_HOST ?? "localhost",
    port: Number(process.env.SMTP_PORT ?? 1025),
    secure: process.env.SMTP_SECURE === "true",
    user: process.env.SMTP_USERNAME || undefined,
    pass: process.env.SMTP_PASSWORD ?? "",
    from: process.env.EMAIL_FROM ?? "no-reply@developers.italia.it",
  };
}

/** Casella PEC per i messaggi diretti all'ente; null se PEC_SMTP_HOST non è impostata. */
export function pecConfig(): SmtpConfig | null {
  const host = process.env.PEC_SMTP_HOST;
  if (!host) return null;
  const user = process.env.PEC_SMTP_USERNAME || undefined;
  return {
    host,
    port: Number(process.env.PEC_SMTP_PORT ?? 465),
    secure: (process.env.PEC_SMTP_SECURE ?? "true") === "true",
    user,
    pass: process.env.PEC_SMTP_PASSWORD ?? "",
    // Il gestore accetta solo messaggi con il mittente della casella con cui ci si autentica
    from: process.env.PEC_FROM || user || "",
  };
}

function config(channel: Channel): SmtpConfig {
  if (channel === "smtp") return smtpConfig();
  const pec = pecConfig();
  if (!pec) throw new Error("Invio PEC non configurato: imposta PEC_SMTP_HOST, PEC_SMTP_USERNAME, PEC_SMTP_PASSWORD e PEC_FROM");
  if (!pec.from) throw new Error("Invio PEC non configurato: manca PEC_FROM (o PEC_SMTP_USERNAME)");
  return pec;
}

const transporters = new Map<Channel, Transporter>();

function transport(channel: Channel): Transporter {
  let t = transporters.get(channel);
  if (!t) {
    const c = config(channel);
    t = nodemailer.createTransport({ host: c.host, port: c.port, secure: c.secure, auth: c.user ? { user: c.user, pass: c.pass ?? "" } : undefined });
    transporters.set(channel, t);
  }
  return t;
}

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
  cc?: string;
  bcc?: string;
  /** Va sempre a `to`, anche con EMAIL_OVERRIDE_RECIPIENT: per il magic link, che parte solo verso indirizzi ammessi alla dashboard. */
  direct?: boolean;
  /** "pec": dalla casella PEC (PEC_SMTP_*), per i messaggi diretti alla PEC dell'ente. Default "smtp". */
  channel?: Channel;
}

/** Destinatari e oggetto effettivi: EMAIL_OVERRIDE_RECIPIENT (solo sviluppo/staging) reindirizza tutto, copie comprese, tranne le email `direct`. */
export function addressing(mail: Mail) {
  const override = mail.direct ? "" : process.env.EMAIL_OVERRIDE_RECIPIENT;
  return {
    to: override || mail.to,
    cc: override ? undefined : mail.cc,
    bcc: override ? undefined : mail.bcc,
    subject: override ? `[per ${mail.to}] ${mail.subject}` : mail.subject,
  };
}

export interface Sent {
  /**
   * Message-ID del messaggio inviato. Per una PEC è l'identificativo che il gestore riporta
   * nelle ricevute di accettazione e consegna (daticert.xml): serve ad abbinarle al messaggio.
   */
  messageId: string;
  channel: Channel;
  from: string;
}

/** Sostituibile nei test. */
export const mailer = {
  /** Controlla che il server risponda e accetti le credenziali (stato degli strumenti). */
  async verify(channel: Channel = "smtp") {
    await transport(channel).verify();
    const c = config(channel);
    return `${c.host}:${c.port}`;
  },

  async send(mail: Mail): Promise<Sent> {
    const channel = mail.channel ?? "smtp";
    const { from } = config(channel);
    const info = await transport(channel).sendMail({ from, ...addressing(mail), text: mail.text, html: mail.html });
    return { messageId: info.messageId, channel, from };
  },
};

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// --- Email a blocchi: HTML e testo semplice dalla stessa sorgente ------------------

export type MailBlock =
  /** Paragrafo di testo; gli URL diventano link */
  | { p: string }
  /** Elenco "etichetta: valore"; le righe senza valore vengono saltate */
  | { list: [string, string | null | undefined][] }
  | { button: string; url: string }
  /** URL da copiare se il pulsante non funziona */
  | { url: string }
  | { divider: true }
  /** Riquadro in corsivo, come l'intestazione per l'operatore nei template di onboarding-italia */
  | { box: MailBlock[] };

const TRAILING = /[.,;:)]+$/;

/** Testo con gli URL resi link (dopo l'escape: niente HTML dall'input). */
function linkify(text: string) {
  return escape(text).replace(/https?:\/\/[^\s<]+/g, (m) => {
    const tail = m.match(TRAILING)?.[0] ?? "";
    const url = tail ? m.slice(0, -tail.length) : m;
    return `<a href="${url}" style="color:#0066cc">${url}</a>${tail}`;
  });
}

function blockHtml(b: MailBlock): string {
  if ("p" in b) return `<p style="margin:0 0 16px">${linkify(b.p)}</p>`;
  if ("list" in b) {
    const items = b.list.filter(([, v]) => v).map(([k, v]) => `<li style="margin:0 0 4px"><b>${escape(k)}:</b> ${linkify(v!)}</li>`);
    return `<ul style="margin:0 0 16px;padding-left:20px">${items.join("")}</ul>`;
  }
  if ("button" in b) {
    return `<p style="margin:8px 0 24px"><a href="${escape(b.url)}" style="display:inline-block;padding:12px 24px;background:#0066cc;color:#fff;text-decoration:none;border-radius:4px;font-weight:600">${escape(b.button)}</a></p>`;
  }
  if ("url" in b) return `<p style="margin:0 0 16px;word-break:break-all;font-size:14px;color:#5c6f82">${escape(b.url)}</p>`;
  if ("divider" in b) return `<hr style="border:0;border-top:1px solid #d9dadb;margin:24px 0">`;
  return `<div style="margin:0 0 8px;padding:16px 20px 4px;background:#f2f7fc;border-left:4px solid #0066cc;font-style:italic">${b.box.map(blockHtml).join("")}</div>`;
}

function blockText(b: MailBlock): string {
  if ("p" in b) return b.p;
  if ("list" in b) return b.list.filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v}`).join("\n");
  if ("button" in b) return `${b.button}: ${b.url}`;
  if ("url" in b) return b.url;
  if ("divider" in b) return "----------------------------------------";
  return b.box.map(blockText).join("\n\n");
}

/** Email con l'intestazione Developers Italia: HTML con i colori .italia e la versione testo. */
export function renderMail(title: string | null, blocks: MailBlock[]) {
  const heading = title ? `<h1 style="margin:0 0 24px;font-size:24px">${escape(title)}</h1>` : "";
  const html = `<!doctype html><html lang="it"><body style="margin:0;padding:24px;background:#f5f5f5;font-family:'Titillium Web',Geneva,Tahoma,sans-serif;color:#1a1a1a;line-height:1.5">
<div style="max-width:600px;margin:0 auto;background:#fff;padding:32px;border-top:4px solid #0066cc">
<p style="margin:0 0 8px;color:#5c6f82;font-size:14px">Developers Italia · Catalogo del software</p>
${heading}${blocks.map(blockHtml).join("\n")}
</div></body></html>`;
  return { html, text: blocks.map(blockText).join("\n\n") };
}

/** HTML minimo con i colori .italia; i paragrafi sono testo, i link vengono resi pulsanti. */
export function mailHtml(title: string, paragraphs: string[], actions: { label: string; url: string }[] = []) {
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px">${escape(p)}</p>`).join("");
  const buttons = actions
    .map(
      (a) =>
        `<a href="${escape(a.url)}" style="display:inline-block;margin:0 8px 8px 0;padding:12px 20px;background:#0066cc;color:#fff;text-decoration:none;border-radius:4px;font-weight:600">${escape(a.label)}</a>`,
    )
    .join("");
  return `<!doctype html><html lang="it"><body style="margin:0;padding:24px;background:#f5f5f5;font-family:'Titillium Web',Geneva,Tahoma,sans-serif;color:#1a1a1a">
<div style="max-width:560px;margin:0 auto;background:#fff;padding:32px;border-top:4px solid #0066cc">
<p style="margin:0 0 8px;color:#5c6f82;font-size:14px">Developers Italia · Catalogo del software</p>
<h1 style="margin:0 0 24px;font-size:24px">${escape(title)}</h1>${body}<div style="margin-top:8px">${buttons}</div>
</div></body></html>`;
}
