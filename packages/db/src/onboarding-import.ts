// Regole della migrazione delle richieste di onboarding-italia (tabella "RepositoryRequest")
// in onboarding_requests. Funzioni pure, usate da scripts/import-onboarding-italia.ts.
import { normalizeUrl } from "@sw-catalog/shared";

export type LegacyStatus = "PENDING" | "ONBOARDED" | "REJECTED";
export type Status = "PENDING" | "APPROVED" | "REJECTED";

/** Riga di "RepositoryRequest" di onboarding-italia. */
export interface LegacyRequest {
  id: number;
  ipa: string;
  nomeReferente: string;
  amministrazione: string;
  url: string;
  createdAt: Date;
  updatedAt: Date;
  onboardedCompletedAt: Date | null;
  status: LegacyStatus;
}

/** Campi di onboarding_requests ricavati da una richiesta di onboarding-italia. */
export interface ImportedRequest {
  legacyId: number;
  /** Codice IPA com'era nel vecchio DB (solo spazi tolti): va poi risolto su ipa_entities */
  ipa: string;
  administration: string;
  contactName: string;
  codeHostingUrl: string;
  status: Status;
  decidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Valore di audit_events.data.imported per gli eventi sintetici. */
export const IMPORT_SOURCE = "onboarding-italia";

const STATUS: Record<LegacyStatus, Status> = { PENDING: "PENDING", ONBOARDED: "APPROVED", REJECTED: "REJECTED" };

export function mapLegacyRequest(r: LegacyRequest): ImportedRequest {
  const status = STATUS[r.status];
  if (!status) throw new Error(`stato sconosciuto "${r.status}" nella richiesta ${r.id}`);
  // onboardedCompletedAt c'è solo per le richieste registrate; il rifiuto cambiava solo lo
  // stato, quindi la data della decisione è l'ultimo aggiornamento della riga.
  const decidedAt = status === "PENDING" ? null : status === "APPROVED" ? (r.onboardedCompletedAt ?? r.updatedAt) : r.updatedAt;
  return {
    legacyId: r.id,
    ipa: r.ipa.trim(),
    administration: r.amministrazione.trim(),
    contactName: r.nomeReferente.trim(),
    // Come il form nuovo, così i controlli sui duplicati trovano anche le richieste importate.
    codeHostingUrl: normalizeUrl(r.url).replace(/\/+$/, ""),
    status,
    decidedAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export interface ImportedEvent {
  action: "created" | "approved" | "rejected";
  fromStatus: Status | null;
  toStatus: Status;
  createdAt: Date;
}

/** Eventi sintetici della cronologia: la presentazione e, se c'è, la decisione. */
export function importedEvents(r: ImportedRequest): ImportedEvent[] {
  const events: ImportedEvent[] = [{ action: "created", fromStatus: null, toStatus: "PENDING", createdAt: r.createdAt }];
  if (r.status !== "PENDING") {
    events.push({ action: r.status === "APPROVED" ? "approved" : "rejected", fromStatus: "PENDING", toStatus: r.status, createdAt: r.decidedAt ?? r.updatedAt });
  }
  return events;
}

/** Riga già importata, con quanto serve per decidere se aggiornarla. */
export interface ExistingRequest {
  ipa: string;
  administration: string;
  contactName: string;
  codeHostingUrl: string;
  status: Status;
  decidedAt: Date | null;
  publisherId: string | null;
  /** La richiesta è stata gestita dal sistema nuovo (vedi touchedByNewSystem) */
  touched: boolean;
}

/**
 * Una richiesta importata è passata dal sistema nuovo se ha dati che onboarding-italia non
 * aveva (PEC, token, approvazione di AgID) o eventi nel registro che non sono sintetici: per
 * esempio una nuova domanda dal form per lo stesso ente e URL riusa la richiesta in attesa.
 */
export function touchedByNewSystem(r: {
  pec: string | null;
  confirmTokenHash: string | null;
  reviewApprovedAt: Date | null;
  registrationTokenHash: string | null;
  nativeEvents: number;
}): boolean {
  return Boolean(r.pec || r.confirmTokenHash || r.reviewApprovedAt || r.registrationTokenHash || r.nativeEvents > 0);
}

export type ImportPlan =
  | { kind: "create" }
  | { kind: "unchanged" }
  | { kind: "update"; changed: string[] }
  /** Gestita dal sistema nuovo: resta com'è; `conflict` se onboarding-italia dice altro sullo stato */
  | { kind: "kept"; conflict: boolean };

/**
 * Cosa fare di una richiesta di onboarding-italia, dato quanto c'è già. Lo script si rilancia
 * fino al cutover, mentre onboarding-italia è ancora in uso: una richiesta in attesa può essere
 * stata decisa nel frattempo, e va aggiornata, a meno che non l'abbia già presa in carico il
 * sistema nuovo, che allora ha l'ultima parola.
 */
export function planImport(mapped: ImportedRequest & { ipa: string; publisherId: string | null }, existing: ExistingRequest | null): ImportPlan {
  if (!existing) return { kind: "create" };
  if (existing.touched) return { kind: "kept", conflict: existing.status !== mapped.status };

  const changed: string[] = [];
  if (existing.ipa !== mapped.ipa) changed.push("ipa");
  if (existing.administration !== mapped.administration) changed.push("administration");
  if (existing.contactName !== mapped.contactName) changed.push("contactName");
  if (existing.codeHostingUrl !== mapped.codeHostingUrl) changed.push("codeHostingUrl");
  if (existing.status !== mapped.status) changed.push("status");
  if ((existing.decidedAt?.getTime() ?? null) !== (mapped.decidedAt?.getTime() ?? null)) changed.push("decidedAt");
  // Un publisher già collegato (anche a mano) non si tocca; uno mancante si aggiunge.
  if (!existing.publisherId && mapped.publisherId) changed.push("publisherId");
  return changed.length ? { kind: "update", changed } : { kind: "unchanged" };
}
