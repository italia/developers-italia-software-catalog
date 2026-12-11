import { useState } from "react";
import { useSearchParams } from "react-router";
import { FormAlert } from "../../components/Form.tsx";
import { Icon } from "../../components/Icon.tsx";
import { ErrorAlert, Loading } from "../../components/States.tsx";
import { api, useApi } from "../../lib/api.ts";
import { formatDate } from "../../lib/format.ts";

interface Summary {
  administration: string;
  ipa: string;
  codeHostingUrl: string;
  contactName: string;
  createdAt: string;
}

/**
 * Pagina aperta dall'ente dal link ricevuto alla PEC, dopo l'approvazione dei revisori di
 * AgID: riepilogo e pulsante "Registra". La registrazione è un POST dal pulsante, così le
 * anteprime dei link nelle email non la completano da sole.
 */
export function OnboardingRegister() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const summary = useApi<Summary>(token ? `/onboarding-requests/register?token=${encodeURIComponent(token)}` : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const register = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("POST", "/onboarding-requests/register", { token });
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!token) return <ErrorAlert error={new Error("Link incompleto: apri il link ricevuto alla PEC.")} />;
  if (summary.loading && !done) return <Loading />;
  if (!done && (summary.error || !summary.data)) return <ErrorAlert error={summary.error ?? new Error("Richiesta non trovata")} />;
  const s = summary.data!;

  if (done) {
    return (
      <div role="status" className="ita-callout ita-callout-success max-w-3xl">
        <p className="ita-callout-title flex items-center gap-2">
          <Icon name="it-check-circle" /> Registrazione completata
        </p>
        <p>
          <strong>{s.codeHostingUrl}</strong> è registrato come strumento di code hosting di {s.administration}. Sarà incluso nelle prossime
          scansioni del catalogo di Developers Italia: entreranno nel catalogo i repository con un file{" "}
          <a className="ita-link" href="https://docs.italia.it/italia/developers-italia/publiccodeyml/it/master/" target="_blank" rel="noreferrer">
            publiccode.yml
          </a>{" "}
          correttamente compilato.
        </p>
      </div>
    );
  }

  return (
    <article className="max-w-3xl space-y-6">
      <h1 className="text-3xl font-bold">Completa la registrazione</h1>
      <p>
        È stata richiesta la registrazione di questo strumento di code hosting come strumento ufficiale di {s.administration} per pubblicare il
        software a riuso sul portale Developers Italia. La richiesta è stata verificata da AgID: se è corretta, confermatela.
      </p>
      <dl className="grid gap-x-8 gap-y-3 rounded-box bg-base-200 p-5 sm:grid-cols-[12rem_1fr]">
        <dt className="font-semibold">Ente</dt>
        <dd>
          {s.administration} (<code>{s.ipa}</code>)
        </dd>
        <dt className="font-semibold">Code hosting</dt>
        <dd>
          <a className="ita-link break-all" href={s.codeHostingUrl} target="_blank" rel="noreferrer">
            {s.codeHostingUrl}
          </a>
        </dd>
        <dt className="font-semibold">Referente</dt>
        <dd>{s.contactName}</dd>
        <dt className="font-semibold">Richiesta del</dt>
        <dd>{formatDate(s.createdAt)}</dd>
      </dl>
      {error && <FormAlert kind="danger">{error}</FormAlert>}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="ita-btn ita-btn-primary" disabled={busy} onClick={() => void register()}>
          <Icon name="it-check" /> Registra
        </button>
      </div>
      <p className="text-sm">
        Se non riconoscete la richiesta, non confermatela e scrivete a{" "}
        <a className="ita-link" href="mailto:contatti@developers.italia.it">
          contatti@developers.italia.it
        </a>
        .
      </p>
    </article>
  );
}
