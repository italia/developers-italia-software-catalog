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
}

/**
 * Pagina aperta dal link nell'email ai revisori di AgID: verificano la richiesta di
 * onboarding e la approvano o la rifiutano, con una nota facoltativa per l'ente.
 * L'ente riceve solo una ricevuta e poi l'esito: non può approvare da sé la richiesta.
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
      setDone((await api<{ status: "APPROVED" | "REJECTED" }>("POST", "/onboarding-requests/confirm", body)).status);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!token) return <ErrorAlert error={new Error("Link incompleto: apri il link ricevuto per email.")} />;
  if (done) {
    return (
      <div role="status" className={`ita-callout ${done === "APPROVED" ? "ita-callout-success" : "ita-callout-warning"} max-w-3xl`}>
        <p className="ita-callout-title flex items-center gap-2">
          <Icon name={done === "APPROVED" ? "it-check-circle" : "it-close-circle"} />
          {done === "APPROVED" ? "Richiesta approvata" : "Richiesta rifiutata"}
        </p>
        <p>
          {done === "APPROVED"
            ? "Il code hosting sarà incluso nelle prossime scansioni notturne del catalogo. Entreranno nel catalogo solo i repository con un publiccode.yml valido."
            : "La richiesta è stata chiusa e nessun dato è stato aggiunto al catalogo."}{" "}
          L'esito{note.trim() ? ", con la nota," : ""} è stato inviato alla PEC dell'ente.
        </p>
      </div>
    );
  }
  if (summary.loading) return <Loading />;
  if (summary.error || !summary.data) return <ErrorAlert error={summary.error ?? new Error("Richiesta non trovata")} />;
  const s = summary.data;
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
        hint={s.pec ? `Inviata con l'esito alla PEC ${s.pec}.` : "La richiesta non ha una PEC: l'esito non viene inviato."}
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
