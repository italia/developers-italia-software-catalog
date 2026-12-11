import type { IpaEntity, OnboardingRequest } from "@sw-catalog/db";
import { env } from "../lib/env.ts";
import { type Mail, type MailBlock, renderMail } from "../lib/mailer.ts";

// Template delle email dell'onboarding, ripresi da onboarding-italia (templates/email.mjml):
// l'intestazione in corsivo per l'operatore di AgID e il messaggio "Gentile …" per l'ente.
//
//   1. reviewRequestMail   ai revisori di AgID: dati della richiesta + pulsante per approvare o rifiutare
//   2. registrationMail    per l'ente: link per confermare la registrazione (dopo l'approvazione)
//   3. rejectionMail       per l'ente: richiesta non accolta, con la nota dei revisori
//
// I messaggi per l'ente vanno ai revisori di AgID con l'intestazione "da inoltrare alla PEC
// dell'ente", oppure direttamente alla PEC se ONBOARDING_SEND_TO_PEC=true: in quel caso
// partono dalla casella PEC (canale "pec", PEC_SMTP_*).

export type EntityDetails = Pick<IpaEntity, "category" | "fiscalCode" | "website" | "city" | "region">;

const LEGAL_BASIS =
  "secondo quanto disposto dalle Linee guida per l'acquisizione e il riuso di software per le pubbliche amministrazioni, con riferimento agli artt. 68 e 69 del Codice dell'Amministrazione Digitale";
const PUBLICCODE_DOCS = "https://docs.italia.it/italia/developers-italia/publiccodeyml/it/master/";
const PUBLISHING_INFO = "https://developers.italia.it/it/riuso/pubblicazione";
const CONTACT = "contatti@developers.italia.it";

const copies = () => ({ cc: process.env.EMAIL_ONBOARDING_CC || undefined, bcc: process.env.EMAIL_ONBOARDING_BCC || undefined });
const when = (d: Date) => d.toLocaleString("it-IT", { timeZone: "Europe/Rome", dateStyle: "long", timeStyle: "short" });
const day = (d: Date) => d.toLocaleDateString("it-IT", { timeZone: "Europe/Rome", dateStyle: "long" });

/** Riepilogo della richiesta, come nell'intestazione di onboarding-italia, più i dati IndicePA. */
function details(r: OnboardingRequest, entity?: EntityDetails | null): MailBlock {
  return {
    list: [
      ["Ente", `${r.administration} (${r.ipa})`],
      ["Tipologia IndicePA", entity?.category],
      ["Codice fiscale", entity?.fiscalCode],
      ["Sede", [entity?.city, entity?.region].filter(Boolean).join(", ")],
      ["Sito istituzionale", entity?.website],
      ["Referente", r.contactName],
      ["Telefono referente", r.contactPhone],
      ["PEC", r.pec],
      ["URL code hosting", r.codeHostingUrl],
    ],
  };
}

const intro = (r: OnboardingRequest, today: boolean) =>
  `In data ${today ? "odierna" : day(r.createdAt)} è stata inserita tramite il portale ${env.dashboardUrl()}/ una richiesta di registrazione di uno strumento di code hosting da cui avviare la scansione periodica finalizzata a individuare software a riuso:`;

// --- 1. Ai revisori di AgID ----------------------------------------------------------

/** Prima email: ai revisori di AgID, con i dati della richiesta e il pulsante per decidere. */
export function reviewRequestMail(r: OnboardingRequest, entity: EntityDetails | null, token: string, reviewers: string[]): Mail {
  const link = `${env.dashboardUrl()}/onboarding/conferma?token=${encodeURIComponent(token)}`;
  const days = Math.round(env.onboardingTtlHours() / 24);
  const next = env.onboardingSendToPec()
    ? `Dopo l'approvazione l'ente riceverà alla PEC ${r.pec} il link per completare la registrazione.`
    : `Dopo l'approvazione riceverete a questo indirizzo il messaggio da inoltrare alla PEC ${r.pec}: il clic sul link riportato in tale messaggio completerà la procedura.`;
  const { html, text } = renderMail("Richiesta di onboarding da approvare", [
    {
      box: [
        { p: intro(r, true) },
        details(r, entity),
        { p: `Al fine di verificare che la richiesta pervenga effettivamente dall'Ente dichiarato è necessario controllare che lo strumento di code hosting appartenga all'Ente, e quindi approvare o rifiutare la richiesta. ${next}` },
      ],
    },
    { button: "Approva o rifiuta la richiesta", url: link },
    { p: `Il link è valido ${days} giorni. Se il pulsante non funziona, copiate questo indirizzo nel browser:` },
    { url: link },
    { p: "La richiesta è anche nella dashboard del catalogo, tra le richieste di onboarding: da lì si può decidere anche dopo la scadenza del link." },
  ]);
  return {
    to: reviewers.join(", "),
    ...copies(),
    subject: `Developers Italia: richiesta di onboarding di ${r.administration} da approvare`,
    text,
    html,
  };
}

// --- 2 e 3. Per l'ente (da inoltrare, o direttamente alla PEC) -------------------------

interface EntityMessage {
  /** Oggetto quando il messaggio arriva direttamente alla PEC dell'ente */
  subject: string;
  /** Cosa devono fare i revisori quando lo ricevono da inoltrare */
  forwardNote: string;
  blocks: MailBlock[];
}

/** Il messaggio per l'ente: ai revisori con l'intestazione da inoltrare, o direttamente alla PEC. */
function deliver(r: OnboardingRequest, message: EntityMessage, reviewers: string[]): Mail & { forwarded: boolean } {
  if (env.onboardingSendToPec()) {
    const { html, text } = renderMail(null, message.blocks);
    return { to: r.pec!, ...copies(), subject: message.subject, text, html, channel: "pec", forwarded: false };
  }
  const { html, text } = renderMail(null, [
    { box: [{ p: intro(r, false) }, details(r), { p: message.forwardNote }] },
    { divider: true },
    ...message.blocks,
  ]);
  return {
    to: reviewers.join(", "),
    ...copies(),
    subject: `Da inoltrare alla PEC ${r.pec} - ${message.subject}`,
    text,
    html,
    forwarded: true,
  };
}

/** Dopo l'approvazione di AgID: il link con cui l'ente conferma la registrazione. */
export function registrationMail(r: OnboardingRequest, token: string, expiresAt: Date, reviewers: string[]) {
  const link = `${env.dashboardUrl()}/onboarding/registra?token=${encodeURIComponent(token)}`;
  return deliver(
    r,
    {
      subject: `Developers Italia: conferma la registrazione di ${r.codeHostingUrl}`,
      forwardNote: `La richiesta è stata approvata${r.reviewApprovedAt ? ` il ${when(r.reviewApprovedAt)}` : ""}. Al fine di verificare che la richiesta pervenga effettivamente dall'Ente dichiarato è necessario inviare all'indirizzo PEC ${r.pec} il messaggio sotto riportato. Il clic sul link riportato in tale messaggio completerà la procedura: non apritelo voi, è riservato all'Ente.`,
      blocks: [
        { p: `Gentile ${r.administration},` },
        { p: `ci è pervenuta la richiesta di aggiungere la URL ${r.codeHostingUrl} al portale Developers Italia come strumento di code hosting ufficiale utilizzato dalla vostra Amministrazione per pubblicare il software a riuso (${LEGAL_BASIS}).` },
        { p: `La richiesta è stata effettuata dal seguente referente: ${r.contactName}.` },
        { p: "Se la richiesta è corretta, potete confermare la registrazione cliccando sul seguente link:" },
        { button: "Completa la registrazione", url: link },
        { p: `Una volta completata la procedura, lo strumento di code hosting dichiarato verrà incluso nelle scansioni periodiche finalizzate al popolamento del catalogo di Developers Italia. Saranno presi in considerazione i soli repository contenenti un file publiccode.yml (${PUBLICCODE_DOCS}) correttamente compilato.` },
        { p: `Il link è valido fino al ${day(expiresAt)}. Se si riscontrano problemi nell'utilizzo del pulsante, si prega di copiare ed incollare il seguente link nel browser:` },
        { url: link },
        { p: `Se non riconoscete la richiesta, non cliccate il link e scrivete a ${CONTACT}. Per ulteriori informazioni riguardo al processo è possibile consultare la pagina di Developers Italia: ${PUBLISHING_INFO}` },
      ],
    },
    reviewers,
  );
}

/** Rifiuto dei revisori di AgID, con la loro nota. */
export function rejectionMail(r: OnboardingRequest, note: string | null | undefined, reviewers: string[]) {
  return deliver(
    r,
    {
      subject: `Developers Italia: registrazione non accolta per ${r.administration}`,
      forwardNote: `La richiesta è stata rifiutata. Per comunicare l'esito all'Ente è necessario inviare all'indirizzo PEC ${r.pec} il messaggio sotto riportato.`,
      blocks: [
        { p: `Gentile ${r.administration},` },
        { p: `la richiesta di aggiungere la URL ${r.codeHostingUrl} al portale Developers Italia come strumento di code hosting ufficiale della vostra Amministrazione, effettuata dal referente ${r.contactName}, è stata esaminata e non è stata accolta.` },
        ...(note ? [{ p: `Nota della redazione: ${note}` }] : []),
        { p: `Potete inviare una nuova richiesta dal portale ${env.dashboardUrl()}/. Per chiarimenti potete scrivere a ${CONTACT}.` },
      ],
    },
    reviewers,
  );
}
