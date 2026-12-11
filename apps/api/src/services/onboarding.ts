import { randomUUID } from "node:crypto";
import type { OnboardingRequest, Prisma, PrismaClient } from "@sw-catalog/db";
import { normalizeUrl, type OnboardingRequestDto } from "@sw-catalog/shared";
import { type AuditInput, audit } from "../lib/audit.ts";
import { env } from "../lib/env.ts";
import { mailer, type Sent } from "../lib/mailer.ts";
import { HttpError } from "../lib/problem.ts";
import { hashToken, newToken } from "../lib/session.ts";
import { registrationMail, rejectionMail, reviewRequestMail } from "./onboarding-mails.ts";

// Onboarding delle PA, flusso standard (sostituisce onboarding-italia, chiude S3, S4 e S5).
// Porta nella dashboard il passaggio che in onboarding-italia AgID faceva a mano, inoltrando
// la mail dalla propria PEC all'ente:
//
//   1. form → controllo IPA/PEC su ipa_entities → richiesta PENDING
//      → email ai revisori di AgID (ONBOARDING_REVIEWER_EMAILS) con il pulsante per decidere
//   2. AgID approva (dal link o, da ADMIN, dalla dashboard): review_approved_at, la richiesta
//      resta PENDING e aspetta l'ente → messaggio per l'ente con il link di conferma
//      AgID rifiuta: REJECTED → messaggio per l'ente con la nota
//   3. l'ente conferma dal link: publisher creato o aggiornato nella stessa transazione,
//      richiesta APPROVED. Il publisher si crea solo qui.
//
// I messaggi per l'ente vanno ai revisori, da inoltrare alla PEC dell'ente, finché
// ONBOARDING_SEND_TO_PEC non è true (vedi onboarding-mails.ts).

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
    stage: r.status !== "PENDING" ? null : r.reviewApprovedAt ? "AWAITING_REGISTRATION" : "AWAITING_REVIEW",
    reviewApprovedAt: r.reviewApprovedAt?.toISOString() ?? null,
    reviewApprovedBy: r.reviewApprovedBy,
    registrationExpiresAt: r.registrationExpiresAt?.toISOString() ?? null,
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

/** Revisori di AgID; senza, l'onboarding non può funzionare. */
function reviewers() {
  const list = env.onboardingReviewerEmails();
  if (list.length === 0) {
    console.error("onboarding: ONBOARDING_REVIEWER_EMAILS non è impostata, la richiesta non può essere verificata");
    throw new HttpError(503, "Service Unavailable", `L'onboarding non è al momento disponibile: riprova più tardi o scrivi a contatti@developers.italia.it`);
  }
  return list;
}

const expiry = () => new Date(Date.now() + env.onboardingTtlHours() * 3_600_000);

export async function createOnboardingRequest(db: PrismaClient, input: OnboardingInput): Promise<OnboardingRequestDto> {
  const to = reviewers();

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

  const pending = await db.onboardingRequest.findFirst({ where: { ipa: entity.ipa, codeHostingUrl: url, status: "PENDING" } });
  if (pending?.reviewApprovedAt) {
    throw new HttpError(409, "Conflict", "La richiesta è già stata approvata da AgID: per completarla si usa il link inviato alla PEC dell'ente");
  }

  // Una richiesta ancora da approvare per lo stesso ente e URL viene riusata: nuovo token, nuova email.
  const token = newToken();
  const request = await db.$transaction(async (tx) => {
    const data = {
      administration: entity.description,
      contactName: input.contactName.trim(),
      contactPhone: input.contactPhone?.trim() || null,
      pec,
      confirmTokenHash: hashToken(token),
      confirmExpiresAt: expiry(),
    };
    const r = pending
      ? await tx.onboardingRequest.update({ where: { id: pending.id }, data })
      : await tx.onboardingRequest.create({ data: { ...data, ipa: entity.ipa, codeHostingUrl: url, flow: "STANDARD" } });
    if (!pending) {
      await audit(tx, { entityType: "onboarding_requests", entityId: r.id, action: "created", actorType: "REQUESTER", actorId: r.contactName, toStatus: "PENDING" });
    }
    return r;
  });

  const sent = await mailer.send(reviewRequestMail(request, entity, token, to));
  await audit(db, { entityType: "onboarding_requests", entityId: request.id, action: "email_sent", data: { to, mail: "review_request", resent: Boolean(pending), ...sentData(sent) } });
  return toOnboardingDto(request);
}

// --- Revisori di AgID -----------------------------------------------------------------

async function byReviewToken(db: PrismaClient, token: string) {
  const r = await db.onboardingRequest.findUnique({ where: { confirmTokenHash: hashToken(token) }, include: { entity: true } });
  if (!r || r.status !== "PENDING" || r.reviewApprovedAt) throw new HttpError(404, "Not Found", "Richiesta non trovata o già gestita");
  if (r.confirmExpiresAt && r.confirmExpiresAt <= new Date()) {
    throw new HttpError(410, "Gone", "Il link è scaduto: la richiesta si può ancora decidere dalla dashboard");
  }
  return r;
}

/** Dati che i revisori vedono prima di decidere, dal link nell'email. */
export async function onboardingByToken(db: PrismaClient, token: string) {
  const r = await byReviewToken(db, token);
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
    /** Dove vanno i messaggi per l'ente: ai revisori da inoltrare, o direttamente alla PEC */
    delivery: env.onboardingSendToPec() ? "pec" : "forward",
  };
}

type Actor = Pick<AuditInput, "actorType" | "actorId">;

/** Nel registro: Message-ID (per abbinare le ricevute della PEC), canale e mittente. */
const sentData = (s: Sent) => ({ messageId: s.messageId, channel: s.channel, from: s.from });

/** Invia il link di conferma all'ente (o ai revisori, da inoltrare) con un token nuovo. */
async function sendRegistration(db: PrismaClient, request: OnboardingRequest, resent: boolean) {
  const token = newToken();
  const registrationExpiresAt = expiry();
  const updated = await db.onboardingRequest.update({
    where: { id: request.id },
    data: { registrationTokenHash: hashToken(token), registrationExpiresAt },
  });
  const mail = registrationMail(updated, token, registrationExpiresAt, env.onboardingReviewerEmails());
  const sent = await mailer.send(mail);
  await audit(db, {
    entityType: "onboarding_requests",
    entityId: request.id,
    action: "email_sent",
    data: { to: mail.to, mail: "registration", forwardTo: mail.forwarded ? updated.pec : undefined, resent, ...sentData(sent) },
  });
  return updated;
}

/**
 * Decisione dei revisori di AgID. L'approvazione non crea ancora il publisher: sblocca la
 * conferma dell'ente e gli manda il link. Il rifiuto chiude la richiesta, anche se era già
 * approvata e l'ente non aveva ancora confermato.
 */
export async function reviewOnboarding(
  db: PrismaClient,
  request: OnboardingRequest,
  decision: "APPROVED" | "REJECTED",
  actor: Actor,
  note?: string,
): Promise<OnboardingRequestDto> {
  const approve = decision === "APPROVED";
  const now = new Date();
  // Cambio di stato condizionato: due decisioni in parallelo non passano entrambe.
  const where: Prisma.OnboardingRequestWhereInput = { id: request.id, status: "PENDING", ...(approve && { reviewApprovedAt: null }) };
  const data: Prisma.OnboardingRequestUpdateManyMutationInput = approve
    ? { reviewApprovedAt: now, reviewApprovedBy: actor.actorId ?? null, confirmTokenHash: null, confirmExpiresAt: null, reviewerNote: note || null }
    : {
        status: "REJECTED",
        decidedAt: now,
        confirmTokenHash: null,
        confirmExpiresAt: null,
        registrationTokenHash: null,
        registrationExpiresAt: null,
        reviewerNote: note || null,
      };

  const updated = await db.$transaction(async (tx) => {
    const { count } = await tx.onboardingRequest.updateMany({ where, data });
    if (count === 0) throw new HttpError(409, "Conflict", approve ? "La richiesta è già stata approvata o chiusa" : "La richiesta è già stata chiusa");
    await audit(tx, {
      entityType: "onboarding_requests",
      entityId: request.id,
      action: approve ? "review_approved" : "rejected",
      ...actor,
      fromStatus: "PENDING",
      toStatus: approve ? "PENDING" : "REJECTED",
      data: { ...(note && { note }), ...(!approve && request.reviewApprovedAt && { afterReviewApproval: true }) },
    });
    return tx.onboardingRequest.findUniqueOrThrow({ where: { id: request.id } });
  });

  // La decisione è già salvata: un errore di invio non la annulla, resta nel log, e il
  // messaggio per l'ente si può reinviare dalla dashboard.
  if (!updated.pec) return toOnboardingDto(updated);
  try {
    if (approve) {
      return toOnboardingDto(await sendRegistration(db, updated, false));
    }
    const mail = rejectionMail(updated, note, env.onboardingReviewerEmails());
    const sent = await mailer.send(mail);
    await audit(db, {
      entityType: "onboarding_requests",
      entityId: updated.id,
      action: "email_sent",
      data: { to: mail.to, mail: "rejection", forwardTo: mail.forwarded ? updated.pec : undefined, ...sentData(sent) },
    });
  } catch (e) {
    console.error(`onboarding ${updated.id}: messaggio per l'ente non inviato`, e);
  }
  return toOnboardingDto(updated);
}

/** Decisione dei revisori di AgID dal link nell'email (senza login: il token è la prova). */
export async function reviewByToken(db: PrismaClient, token: string, decision: "APPROVED" | "REJECTED", note?: string) {
  const r = await byReviewToken(db, token);
  return reviewOnboarding(db, r, decision, { actorType: "REVIEWER", actorId: "link nell'email ai revisori" }, note);
}

/** Dalla dashboard: nuovo link per l'ente, se quello inviato è scaduto o andato perso. */
export async function resendRegistration(db: PrismaClient, request: OnboardingRequest, actor: Actor) {
  if (request.status !== "PENDING" || !request.reviewApprovedAt) {
    throw new HttpError(409, "Conflict", "Il messaggio per l'ente si può reinviare solo per una richiesta approvata da AgID e non ancora confermata");
  }
  if (!request.pec) throw new HttpError(409, "Conflict", "La richiesta non ha una PEC");
  await audit(db, { entityType: "onboarding_requests", entityId: request.id, action: "registration_resent", ...actor });
  return toOnboardingDto(await sendRegistration(db, request, true));
}

// --- Ente -----------------------------------------------------------------------------

async function byRegistrationToken(db: PrismaClient, token: string) {
  const r = await db.onboardingRequest.findUnique({ where: { registrationTokenHash: hashToken(token) } });
  if (!r || r.status !== "PENDING" || !r.reviewApprovedAt) throw new HttpError(404, "Not Found", "Richiesta non trovata o già completata");
  if (r.registrationExpiresAt && r.registrationExpiresAt <= new Date()) {
    throw new HttpError(410, "Gone", "Il link è scaduto: scrivi a contatti@developers.italia.it per riceverne uno nuovo");
  }
  return r;
}

/** Riepilogo che l'ente vede prima di confermare, dal link ricevuto alla PEC. */
export async function registrationByToken(db: PrismaClient, token: string) {
  const r = await byRegistrationToken(db, token);
  return {
    administration: r.administration,
    ipa: r.ipa,
    codeHostingUrl: r.codeHostingUrl,
    contactName: r.contactName,
    createdAt: r.createdAt.toISOString(),
  };
}

/**
 * Conferma dell'ente: nella stessa transazione la richiesta diventa APPROVED e il publisher
 * con alternativeId = IPA viene creato, oppure aggiornato aggiungendo l'URL ai suoi code hosting.
 */
export async function confirmRegistration(db: PrismaClient, token: string) {
  const request = await byRegistrationToken(db, token);
  const actor: Actor = { actorType: "ADMINISTRATION", actorId: request.pec ?? request.ipa };

  const updated = await db.$transaction(async (tx) => {
    const { count } = await tx.onboardingRequest.updateMany({
      where: { id: request.id, status: "PENDING", registrationTokenHash: hashToken(token) },
      data: { status: "APPROVED", decidedAt: new Date(), registrationTokenHash: null, registrationExpiresAt: null },
    });
    if (count === 0) throw new HttpError(409, "Conflict", "La registrazione è già stata completata");

    let publisherId: string;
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

    await audit(tx, {
      entityType: "onboarding_requests",
      entityId: request.id,
      action: "approved",
      ...actor,
      fromStatus: "PENDING",
      toStatus: "APPROVED",
      data: { publisherId },
    });
    return tx.onboardingRequest.update({ where: { id: request.id }, data: { publisherId } });
  });
  return { status: updated.status, administration: updated.administration, codeHostingUrl: updated.codeHostingUrl };
}
