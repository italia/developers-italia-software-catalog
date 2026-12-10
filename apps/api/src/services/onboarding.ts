import { randomUUID } from "node:crypto";
import type { IpaEntity, OnboardingRequest, PrismaClient } from "@sw-catalog/db";
import { normalizeUrl, type OnboardingRequestDto } from "@sw-catalog/shared";
import { type AuditInput, audit } from "../lib/audit.ts";
import { env } from "../lib/env.ts";
import { mailer, mailHtml } from "../lib/mailer.ts";
import { HttpError } from "../lib/problem.ts";
import { hashToken, newToken } from "../lib/session.ts";

// Onboarding delle PA, flusso standard (sostituisce onboarding-italia, chiude S3, S4 e S5):
// form → controllo IPA/PEC su ipa_entities → richiesta PENDING → email ai revisori di AgID
// (ONBOARDING_REVIEWER_EMAILS) con i dati della richiesta e un link con token monouso e
// scadenza, e una ricevuta senza link alla PEC dell'ente → AgID approva o rifiuta dal link
// (o un ADMIN dalla dashboard) → publisher creato o aggiornato nella stessa transazione del
// cambio di stato → esito, con l'eventuale nota, alla PEC dell'ente. L'ente non può
// approvare da sé la propria richiesta.

export function toOnboardingDto(r: OnboardingRequest): OnboardingRequestDto {
  return {
    id: r.id,
    ipa: r.ipa,
    administration: r.administration,
    contactName: r.contactName,
    contactPhone: r.contactPhone,
    pec: r.pec,
    codeHostingUrl: r.codeHostingUrl,
    flow: r.flow,
    status: r.status,
    publisherId: r.publisherId,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    reviewerNote: r.reviewerNote,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

const ORG_HOSTS = new Set(["github.com", "gitlab.com", "bitbucket.org"]);

/**
 * URL di code hosting accettabile: https; su GitHub, GitLab.com e Bitbucket deve essere
 * l'organizzazione (un solo segmento), come in onboarding-italia. Altri domini: GitLab o
 * Gitea su dominio proprio, l'istanza o un gruppo.
 */
export function codeHostingProblem(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "URL non valido";
  }
  if (u.protocol !== "https:") return "L'URL deve iniziare con https://";
  if (ORG_HOSTS.has(u.hostname.toLowerCase()) && !/^\/[^/]+\/?$/.test(u.pathname)) {
    return `Su ${u.hostname} indica l'organizzazione, es. https://${u.hostname}/comune-di-reuso`;
  }
  return null;
}

export interface OnboardingInput {
  ipa: string;
  pec: string;
  contactName: string;
  contactPhone?: string | null;
  codeHostingUrl: string;
}

const copies = () => ({ cc: process.env.EMAIL_ONBOARDING_CC || undefined, bcc: process.env.EMAIL_ONBOARDING_BCC || undefined });

const legalBasis =
  "Linee guida per l'acquisizione e il riuso di software per le pubbliche amministrazioni, artt. 68 e 69 del Codice dell'Amministrazione Digitale";

/** Email ai revisori di AgID: tutti i dati della richiesta e il link per decidere. */
export function reviewMail(r: OnboardingRequest, entity: Pick<IpaEntity, "category" | "fiscalCode" | "website" | "city" | "region">, token: string, to: string[]) {
  const link = `${env.dashboardUrl()}/onboarding/conferma?token=${encodeURIComponent(token)}`;
  const days = Math.round(env.onboardingTtlHours() / 24);
  const place = [entity.city, entity.region].filter(Boolean).join(", ");
  const details: [string, string | null | undefined][] = [
    ["Ente", `${r.administration} (codice IPA ${r.ipa})`],
    ["Tipologia IndicePA", entity.category],
    ["Codice fiscale", entity.fiscalCode],
    ["Sede", place],
    ["Sito istituzionale", entity.website],
    ["PEC dell'ente", r.pec],
    ["Referente", r.contactName],
    ["Telefono del referente", r.contactPhone],
    ["Code hosting", r.codeHostingUrl],
    ["Ricevuta il", r.createdAt.toLocaleString("it-IT", { timeZone: "Europe/Rome" })],
  ];
  const lines = [
    `È arrivata una richiesta di onboarding nel catalogo del software a riuso di Developers Italia (${legalBasis}).`,
    ...details.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`),
    `Verificate che il code hosting appartenga all'ente, poi approvate o rifiutate la richiesta dal link qui sotto, valido ${days} giorni. Potete aggiungere una nota, che l'ente riceverà con l'esito alla PEC. La richiesta è anche nella dashboard, tra le richieste di onboarding.`,
  ];
  return {
    to: to.join(", "),
    ...copies(),
    subject: `Developers Italia: richiesta di onboarding di ${r.administration}`,
    text: `${lines.join("\n\n")}\n\nApprova o rifiuta: ${link}`,
    html: mailHtml("Nuova richiesta di onboarding", lines, [{ label: "Approva o rifiuta la richiesta", url: link }]),
  };
}

/** Ricevuta alla PEC dell'ente: nessun link, la decisione spetta ad AgID. */
export function receiptMail(r: OnboardingRequest) {
  const lines = [
    `Gentile ${r.administration},`,
    `abbiamo ricevuto la richiesta di registrare ${r.codeHostingUrl} come strumento di code hosting della vostra Amministrazione sul portale Developers Italia, per pubblicare il software a riuso (${legalBasis}).`,
    `La richiesta è stata effettuata dal referente ${r.contactName} ed è ora in verifica da parte di AgID. Riceverete l'esito a questo indirizzo.`,
    "Se non riconoscete la richiesta, scrivete a contatti@developers.italia.it.",
  ];
  return {
    to: r.pec!,
    subject: `Developers Italia: richiesta di registrazione ricevuta per ${r.administration}`,
    text: lines.join("\n\n"),
    html: mailHtml("Richiesta ricevuta", lines),
  };
}

export async function createOnboardingRequest(db: PrismaClient, input: OnboardingInput): Promise<OnboardingRequestDto> {
  const reviewers = env.onboardingReviewerEmails();
  if (reviewers.length === 0) {
    console.error("onboarding: ONBOARDING_REVIEWER_EMAILS non è impostata, la richiesta non può essere verificata");
    throw new HttpError(503, "Service Unavailable", "L'onboarding non è al momento disponibile: riprova più tardi o scrivi a contatti@developers.italia.it");
  }

  const entity = await db.ipaEntity.findFirst({ where: { ipa: { equals: input.ipa.trim(), mode: "insensitive" } } });
  if (!entity) throw new HttpError(422, "Unprocessable Entity", "Codice IPA non trovato in IndicePA");

  const pec = input.pec.trim().toLowerCase();
  if (!entity.pec.map((p) => p.toLowerCase()).includes(pec)) {
    throw new HttpError(422, "Unprocessable Entity", "La PEC indicata non è tra quelle dell'ente in IndicePA");
  }

  const problem = codeHostingProblem(input.codeHostingUrl);
  if (problem) throw new HttpError(422, "Unprocessable Entity", problem);
  const url = normalizeUrl(input.codeHostingUrl).replace(/\/+$/, "");

  const registered = await db.codeHosting.findFirst({
    where: { url: { in: [url, `${url}/`], mode: "insensitive" } },
    include: { publisher: { select: { alternativeId: true, description: true } } },
  });
  if (registered) {
    const owner = registered.publisher.alternativeId?.toLowerCase() === entity.ipa.toLowerCase() ? "per questo ente" : `per ${registered.publisher.description}`;
    throw new HttpError(409, "Conflict", `L'URL è già registrato ${owner}`);
  }

  const token = newToken();
  const confirmExpiresAt = new Date(Date.now() + env.onboardingTtlHours() * 3_600_000);

  // Una richiesta ancora in attesa per lo stesso ente e URL viene riusata: nuovo token, nuove email.
  const pending = await db.onboardingRequest.findFirst({ where: { ipa: entity.ipa, codeHostingUrl: url, status: "PENDING" } });
  const request = await db.$transaction(async (tx) => {
    const data = {
      administration: entity.description,
      contactName: input.contactName.trim(),
      contactPhone: input.contactPhone?.trim() || null,
      pec,
      confirmTokenHash: hashToken(token),
      confirmExpiresAt,
    };
    const r = pending
      ? await tx.onboardingRequest.update({ where: { id: pending.id }, data })
      : await tx.onboardingRequest.create({ data: { ...data, ipa: entity.ipa, codeHostingUrl: url, flow: "STANDARD" } });
    if (!pending) {
      await audit(tx, { entityType: "onboarding_requests", entityId: r.id, action: "created", actorType: "REQUESTER", actorId: r.contactName, toStatus: "PENDING" });
    }
    await audit(tx, { entityType: "onboarding_requests", entityId: r.id, action: "email_sent", data: { to: reviewers, receipt: pec, resent: Boolean(pending) } });
    return r;
  });

  await mailer.send(reviewMail(request, entity, token, reviewers));
  // La ricevuta è un di più: se non parte, la richiesta resta comunque in verifica.
  try {
    await mailer.send(receiptMail(request));
  } catch (e) {
    console.error(`onboarding ${request.id}: ricevuta alla PEC non inviata`, e);
  }
  return toOnboardingDto(request);
}

async function byToken(db: PrismaClient, token: string) {
  const r = await db.onboardingRequest.findUnique({ where: { confirmTokenHash: hashToken(token) }, include: { entity: true } });
  if (!r || r.status !== "PENDING") throw new HttpError(404, "Not Found", "Richiesta non trovata o già gestita");
  if (r.confirmExpiresAt && r.confirmExpiresAt <= new Date()) {
    throw new HttpError(410, "Gone", "Il link è scaduto: la richiesta si può ancora decidere dalla dashboard");
  }
  return r;
}

/** Dati che i revisori vedono prima di decidere, dal link nell'email. */
export async function onboardingByToken(db: PrismaClient, token: string) {
  const r = await byToken(db, token);
  return {
    administration: r.administration,
    ipa: r.ipa,
    pec: r.pec,
    codeHostingUrl: r.codeHostingUrl,
    contactName: r.contactName,
    contactPhone: r.contactPhone,
    category: r.entity?.category ?? null,
    fiscalCode: r.entity?.fiscalCode ?? null,
    website: r.entity?.website ?? null,
    city: r.entity?.city ?? null,
    region: r.entity?.region ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

type Actor = Pick<AuditInput, "actorType" | "actorId">;

/** Esito della decisione, con l'eventuale nota dei revisori, alla PEC dell'ente. */
export function decisionMail(r: OnboardingRequest, decision: "APPROVED" | "REJECTED", note?: string | null) {
  const approved = decision === "APPROVED";
  const title = approved ? "Registrazione approvata" : "Registrazione non accolta";
  const lines = [
    `Gentile ${r.administration},`,
    approved
      ? `la richiesta di registrare ${r.codeHostingUrl} come strumento di code hosting della vostra Amministrazione sul portale Developers Italia è stata approvata.`
      : `la richiesta di registrare ${r.codeHostingUrl} come strumento di code hosting della vostra Amministrazione sul portale Developers Italia è stata esaminata e non è stata accolta.`,
    `La richiesta era stata effettuata dal referente ${r.contactName}.`,
    ...(note ? [`Nota della redazione: ${note}`] : []),
    approved
      ? "Lo strumento di code hosting verrà incluso nelle prossime scansioni periodiche del catalogo. Saranno presi in considerazione solo i repository con un file publiccode.yml correttamente compilato."
      : "Potete inviare una nuova richiesta dal form di onboarding. Per chiarimenti potete scrivere a contatti@developers.italia.it.",
  ];
  return {
    to: r.pec!,
    ...copies(),
    subject: `Developers Italia: ${title.toLowerCase()} per ${r.administration}`,
    text: lines.join("\n\n"),
    html: mailHtml(title, lines),
  };
}

/**
 * Approva o rifiuta. All'approvazione, nella stessa transazione: publisher con
 * alternativeId = IPA creato, oppure aggiornato aggiungendo l'URL ai suoi code hosting.
 */
export async function decideOnboarding(
  db: PrismaClient,
  request: OnboardingRequest,
  decision: "APPROVED" | "REJECTED",
  actor: Actor,
  note?: string,
): Promise<OnboardingRequestDto> {
  const updated = await db.$transaction(async (tx) => {
    // Cambio di stato condizionato: due decisioni in parallelo non passano entrambe.
    const { count } = await tx.onboardingRequest.updateMany({
      where: { id: request.id, status: "PENDING" },
      data: { status: decision, decidedAt: new Date(), confirmTokenHash: null, confirmExpiresAt: null, reviewerNote: note || null },
    });
    if (count === 0) throw new HttpError(409, "Conflict", "La richiesta è già stata gestita");

    let publisherId: string | null = null;
    if (decision === "APPROVED") {
      const existing = await tx.publisher.findFirst({
        where: { alternativeId: { equals: request.ipa, mode: "insensitive" } },
        include: { codeHosting: true },
      });
      if (existing) {
        publisherId = existing.id;
        if (!existing.codeHosting.some((ch) => ch.url.toLowerCase() === request.codeHostingUrl.toLowerCase())) {
          await tx.codeHosting.create({ data: { id: randomUUID(), url: request.codeHostingUrl, group: true, publisherId } });
        }
        await tx.publisher.update({ where: { id: publisherId }, data: { active: true, ...(request.pec && { email: request.pec }) } });
        await audit(tx, { entityType: "publishers", entityId: publisherId, action: "code_hosting_added", ...actor, data: { url: request.codeHostingUrl, onboardingRequestId: request.id } });
      } else {
        publisherId = randomUUID();
        await tx.publisher.create({
          data: { id: publisherId, description: request.administration, alternativeId: request.ipa, email: request.pec, active: true },
        });
        await tx.codeHosting.create({ data: { id: randomUUID(), url: request.codeHostingUrl, group: true, publisherId } });
        await audit(tx, { entityType: "publishers", entityId: publisherId, action: "created", ...actor, data: { onboardingRequestId: request.id } });
      }
      await tx.onboardingRequest.update({ where: { id: request.id }, data: { publisherId } });
    }

    await audit(tx, {
      entityType: "onboarding_requests",
      entityId: request.id,
      action: decision === "APPROVED" ? "approved" : "rejected",
      ...actor,
      fromStatus: "PENDING",
      toStatus: decision,
      data: { ...(note && { note }), ...(publisherId && { publisherId }) },
    });
    return tx.onboardingRequest.findUniqueOrThrow({ where: { id: request.id } });
  });

  // La decisione è già salvata: un errore di invio non la annulla, resta nel log e nel registro.
  if (updated.pec) {
    try {
      await mailer.send(decisionMail(updated, decision, note));
      await audit(db, { entityType: "onboarding_requests", entityId: updated.id, action: "email_sent", data: { to: updated.pec, decision } });
    } catch (e) {
      console.error(`onboarding ${updated.id}: email dell'esito non inviata`, e);
    }
  }
  return toOnboardingDto(updated);
}

/** Decisione dei revisori di AgID dal link nell'email (senza login: il token è la prova). */
export async function decideByToken(db: PrismaClient, token: string, decision: "APPROVED" | "REJECTED", note?: string) {
  const r = await byToken(db, token);
  return decideOnboarding(db, r, decision, { actorType: "REVIEWER", actorId: "link nell'email ai revisori" }, note);
}
