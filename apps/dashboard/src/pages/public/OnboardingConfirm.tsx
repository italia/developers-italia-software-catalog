import { type ReactNode, useState } from "react";
import { useSearchParams } from "react-router";
import { FormAlert, TextArea } from "../../components/Form.tsx";
import { Icon } from "../../components/Icon.tsx";
import { ErrorAlert, Loading } from "../../components/States.tsx";
import { api, useApi } from "../../lib/api.ts";
import { formatDate } from "../../lib/format.ts";

interface Summary {
  administration: string;
  ipa: string;
  pec: string | null;
  codeHostingUrl: string;
  contactName: string;
  contactPhone: string | null;
  category: string | null;
  fiscalCode: string | null;
  website: string | null;
  city: string | null;
  region: string | null;
  createdAt: string;
  /** Dove vanno i messaggi per l'ente: ai revisori da inoltrare, o direttamente alla PEC */
  delivery: "forward" | "pec";
}

/**
 * Pagina aperta dal link nella prima email ai revisori di AgID: verificano la richiesta di
 * onboarding e la approvano o la rifiutano, con una nota facoltativa per l'ente.
 * L'approvazione non registra ancora nulla: sblocca il messaggio per l'ente con il link di
 * conferma, che arriva ai revisori da inoltrare alla PEC dell'ente (o direttamente alla PEC
 * con ONBOARDING_SEND_TO_PEC). Il code hosting entra nel catalogo quando l'ente conferma.
 */
export function OnboardingConfirm() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const summary = useApi<Summary>(token ? `/onboarding-requests/confirm?token=${encodeURIComponent(token)}` : null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<"APPROVED" | "REJECTED" | null>(null);

  const decide = async (decision: "confirm" | "reject") => {
    setBusy(true);
    setError(null);
    try {
      const body = { token, decision, ...(note.trim() && { note: note.trim() }) };
      // Approvata da AgID la richiesta resta PENDING, in attesa della conferma dell'ente
      const r = await api<{ status: "PENDING" | "REJECTED" }>("POST", "/onboarding-requests/confirm", body);
      setDone(r.status === "REJECTED" ? "REJECTED" : "APPROVED");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!token) return <ErrorAlert error={new Error("Link incompleto: apri il link ricevuto per email.")} />;
  if (summary.loading && !done) return <Loading />;
  if (!done && (summary.error || !summary.data)) return <ErrorAlert error={summary.error ?? new Error("Richiesta non trovata")} />;
  const s = summary.data!;
  const forward = s.delivery === "forward";
  if (done) {
    const approved = done === "APPROVED";
    return (
      <div role="status" className={`ita-callout ${approved ? "ita-callout-success" : "ita-callout-warning"} max-w-3xl`}>
        <p className="ita-callout-title flex items-center gap-2">
          <Icon name={approved ? "it-check-circle" : "it-close-circle"} />
          {approved ? "Richiesta approvata" : "Richiesta rifiutata"}
        </p>
        <p>
          {approved
            ? forward
              ? `Vi abbiamo inviato per email il messaggio da inoltrare alla PEC ${s.pec}: contiene il link con cui l'ente completa la registrazione.`
              : `L'ente riceverà alla PEC ${s.pec} il link per completare la registrazione.`
            : forward
              ? `Vi abbiamo inviato per email il messaggio con l'esito${note.trim() ? " e la nota" : ""} da inoltrare alla PEC ${s.pec}.`
              : `L'esito${note.trim() ? ", con la nota," : ""} è stato inviato alla PEC ${s.pec}.`}{" "}
          {approved
            ? "Il code hosting entrerà nel catalogo solo dopo la conferma dell'ente, e saranno considerati i soli repository con un publiccode.yml valido."
            : "La richiesta è stata chiusa e nessun dato è stato aggiunto al catalogo."}
        </p>
      </div>
    );
  }
  const place = [s.city, s.region].filter(Boolean).join(", ");
  const rows: [string, ReactNode][] = [
    [
      "Ente",
      <>
        {s.administration} (<code>{s.ipa}</code>)
      </>,
    ],
    ...(s.category ? [["Tipologia IndicePA", s.category] as [string, ReactNode]] : []),
    ...(s.fiscalCode ? [["Codice fiscale", <code key="cf">{s.fiscalCode}</code>] as [string, ReactNode]] : []),
    ...(place ? [["Sede", place] as [string, ReactNode]] : []),
    ...(s.website
      ? [
          [
            "Sito istituzionale",
            <a key="web" className="ita-link" href={/^https?:\/\//.test(s.website) ? s.website : `https://${s.website}`} target="_blank" rel="noreferrer">
              {s.website}
            </a>,
          ] as [string, ReactNode],
        ]
      : []),
    ["PEC dell'ente", s.pec ?? "—"],
    ["Referente", s.contactName],
    ...(s.contactPhone ? [["Telefono del referente", s.contactPhone] as [string, ReactNode]] : []),
    [
      "Code hosting",
      <a key="ch" className="ita-link break-all" href={s.codeHostingUrl} target="_blank" rel="noreferrer">
        {s.codeHostingUrl}
      </a>,
    ],
    ["Ricevuta il", formatDate(s.createdAt)],
  ];

  return (
    <article className="max-w-3xl space-y-6">
      <h1 className="text-3xl font-bold">Verifica la richiesta di onboarding</h1>
      <p>
        {s.administration} chiede di registrare questo strumento di code hosting nel catalogo di Developers Italia, come strumento ufficiale
        dell'amministrazione per pubblicare il software a riuso. Verificate che appartenga all'ente prima di approvare.
      </p>
      <p>
        Approvando, {forward ? `riceverete per email il messaggio da inoltrare alla PEC dell'ente` : "l'ente riceverà alla sua PEC un messaggio"} con il link per
        completare la registrazione: il code hosting entra nel catalogo solo quando l'ente conferma.
      </p>
      <dl className="grid gap-x-8 gap-y-3 rounded-box bg-base-200 p-5 sm:grid-cols-[12rem_1fr]">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="font-semibold">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <TextArea
        label="Nota per l'ente (facoltativa)"
        hint={
          !s.pec
            ? "La richiesta non ha una PEC: all'ente non viene inviato nulla."
            : forward
              ? `Compare nel messaggio per l'ente che riceverete da inoltrare alla PEC ${s.pec}.`
              : `Inviata all'ente, alla PEC ${s.pec}.`
        }
        rows={3}
        maxLength={2000}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        className="max-w-none"
      />
      {error && <FormAlert kind="danger">{error}</FormAlert>}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="ita-btn ita-btn-primary" disabled={busy} onClick={() => void decide("confirm")}>
          <Icon name="it-check" /> Approva
        </button>
        <button type="button" className="ita-btn ita-btn-outline ita-btn-danger" disabled={busy} onClick={() => void decide("reject")}>
          Rifiuta
        </button>
      </div>
    </article>
  );
}
