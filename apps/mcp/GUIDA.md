# Cercare software a riuso con un assistente AI

Il Catalogo del software a riuso e open source della Pubblica Amministrazione ha un server [MCP](https://modelcontextprotocol.io) (Model Context Protocol). Lo si collega al proprio assistente AI (Claude, VS Code con Copilot, Cursor e altri) e da quel momento basta chiedere, in italiano e con parole proprie:

> Un comune di 15.000 abitanti deve sostituire il software di protocollo informatico. Cosa c'è a riuso?

L'assistente cerca nel catalogo, apre le schede dei software più adatti e risponde con un elenco motivato, con i link alle schede.

- **Indirizzo:** `https://catalogo.developers.italia.it/mcp`
- **Accesso:** gratuito, senza account e senza chiavi.
- **Uso:** in sola lettura. L'assistente può consultare il catalogo, ma non può modificarlo né inviare richieste.

## Indice

- [Collegarlo al proprio assistente](#collegarlo-al-proprio-assistente)
- [Cosa chiedere](#cosa-chiedere)
- [Cosa fa l'assistente dietro le quinte](#cosa-fa-lassistente-dietro-le-quinte)
- [Limiti da conoscere](#limiti-da-conoscere)
- [Domande frequenti](#domande-frequenti)

## Collegarlo al proprio assistente

Il server usa il trasporto *Streamable HTTP* senza autenticazione. Va bene qualunque client che supporti i server MCP remoti. Le schermate dei client cambiano spesso: se un passaggio non corrisponde, cerca nella documentazione del client la voce "server MCP remoto" o "connettore personalizzato".

### Claude (claude.ai e app desktop)

1. Apri **Impostazioni → Connettori**.
2. Scegli **Aggiungi connettore personalizzato**.
3. Inserisci:
   - nome: `Catalogo software PA`
   - URL: `https://catalogo.developers.italia.it/mcp`
4. In una nuova conversazione, controlla che il connettore sia attivo nel menu degli strumenti, sotto la casella di testo.

I connettori personalizzati non sono disponibili su tutti i piani. Nelle organizzazioni (piani Team ed Enterprise) può essere l'amministratore a doverli abilitare.

### Claude Code

```sh
claude mcp add --transport http catalogo-software https://catalogo.developers.italia.it/mcp
```

Per controllare che risponda: `claude mcp list`, oppure il comando `/mcp` dentro Claude Code.

### VS Code (GitHub Copilot, modalità agente)

1. Crea nel progetto il file `.vscode/mcp.json`:

   ```json
   {
     "servers": {
       "catalogo-software": {
         "type": "http",
         "url": "https://catalogo.developers.italia.it/mcp"
       }
     }
   }
   ```

2. Apri la chat di Copilot in modalità **Agent**. Gli strumenti del catalogo compaiono nel selettore degli strumenti.

### Cursor

Nel file `~/.cursor/mcp.json` (per tutti i progetti) o `.cursor/mcp.json` (per un solo progetto):

```json
{
  "mcpServers": {
    "catalogo-software": {
      "url": "https://catalogo.developers.italia.it/mcp"
    }
  }
}
```

### Gemini CLI

Nel file `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "catalogo-software": {
      "httpUrl": "https://catalogo.developers.italia.it/mcp"
    }
  }
}
```

### Altri client

Servono tre dati:

- l'URL `https://catalogo.developers.italia.it/mcp`;
- il trasporto **Streamable HTTP**, cioè HTTP e non SSE;
- nessuna autenticazione.

Il server non tiene sessioni: risponde solo a `POST` e a `GET` risponde 405, come prevede il protocollo per i server senza stato.

## Cosa chiedere

Funziona meglio se si descrive il **bisogno**, non il nome di un prodotto. È utile dire chi lo userà e se serve software **a riuso**, cioè di titolarità di una PA e cedibile gratuitamente ad altre amministrazioni secondo le Linee guida AgID.

| Richiesta | Cosa ottieni |
|---|---|
| *Cerco un software a riuso per lo sportello unico delle attività produttive (SUAP).* | I SUAP pubblicati da regioni e comuni, con chi li mantiene e la licenza |
| *Dobbiamo attivare un canale per le segnalazioni di illeciti dei dipendenti.* | Le piattaforme di whistleblowing del catalogo |
| *Quali software pubblica la Regione Piemonte sulla qualità dell'aria?* | I software di un'amministrazione su un tema |
| *Che software pubblica il Comune di Bari?* | L'amministrazione, il codice IPA e i software più recenti |
| *Software per il PNRR, misura 1.4.1, per i comuni.* | I software segnalati per la misura e i suoi beneficiari |
| *Confronta PiTre e DocWay: licenza, manutenzione, ultimo rilascio.* | Le due schede messe a confronto |
| *Dimmi di più su https://github.com/globaleaks/globaleaks-whistleblowing-software* | La scheda del software a partire dal suo repository |

Consigli:

- **Sigle e parole diverse vanno bene.** "SUAP" e "sportello unico attività produttive", "whistleblowing" e "segnalazione illeciti", "protocollazione" e "protocollo" danno gli stessi risultati. Alcune sigle però hanno più significati: se la risposta va fuori strada, scrivi la frase per intero.
- **Chiedi di approfondire.** "Apri la scheda dei primi tre e dimmi chi li mantiene e quando è uscito l'ultimo rilascio": l'assistente legge le schede invece di basarsi solo sull'elenco.
- **Chiedi i link.** Ogni risultato ha il link alla scheda del catalogo e al repository: controlla lì prima di decidere.

### Il prompt guidato

Nei client che mostrano i *prompt* dei server MCP (di solito in un menu della casella di testo o richiamandoli con `/`) c'è **"Trova software a riuso per un ambito"** (`find_reusable_software`). Si compila un modulo con:

- il bisogno;
- l'ambito, facoltativo, con il completamento dalle etichette (per esempio "Enti locali");
- l'amministrazione, facoltativa.

Il prompt fa seguire all'assistente un metodo preciso:

1. chiarisce il bisogno;
2. cerca prima tra il software a riuso;
3. prova formulazioni diverse;
4. apre le schede di 3-5 candidati;
5. propone una rosa motivata, dichiarando cosa non ha trovato.

Le risposte sono più complete ma più lente.

## Cosa fa l'assistente dietro le quinte

Il server mette a disposizione dell'assistente questi strumenti, che restituiscono sempre dati del catalogo, senza interpretazioni:

| Strumento | A cosa serve |
|---|---|
| `search_software` | Ricerca per testo, con filtri su ambito, categoria, stato di sviluppo, solo a riuso, misura PNRR, amministrazione, piattaforma e licenza |
| `get_software` | La scheda di un software: descrizione, funzionalità, licenza, manutenzione e contatti, dipendenze, lingue |
| `find_administration` | Un'amministrazione per nome o codice IPA, anche se non pubblica ancora nel catalogo (dati di IndicePA) |
| `list_scopes`, `list_categories` | Gli ambiti e le categorie dello standard publiccode.yml, con le etichette in italiano e quanti software ci sono |
| `list_pnrr_measures` | Le misure e i beneficiari PNRR delle liste editoriali |

Il server non usa nessun modello di AI: cerca nel catalogo e restituisce sempre gli stessi risultati alla stessa domanda. Capire la richiesta, scegliere i filtri e scrivere la risposta lo fa l'assistente che hai collegato. Per questo la qualità della risposta dipende anche dal modello che usi.

## Limiti da conoscere

- **I dati sono dichiarati da chi pubblica.** Descrizioni, funzionalità e contatti vengono dal file `publiccode.yml` di ogni software, scritto dall'amministrazione o dal fornitore. Il catalogo li raccoglie ma non ne verifica il contenuto.
- **Non è una valutazione ufficiale.** L'assistente può ordinare i software usando stato di sviluppo, manutenzione e data dell'ultimo rilascio, ma la sua rosa non è una raccomandazione di AgID né del Dipartimento per la trasformazione digitale.
- **Molti software non dichiarano l'ambito.** Un filtro per ambito da solo può escluderli. L'assistente lo sa e combina il filtro con la ricerca per parole chiave.
- **L'assistente può sbagliare.** Prima di decidere, controlla sempre le schede e i repository indicati.
- **C'è un limite di richieste:** 120 al minuto per indirizzo IP. Basta per l'uso normale, anche con molte conversazioni in parallelo dallo stesso ufficio.

## Domande frequenti

**Devo installare qualcosa?** No. Si aggiunge l'indirizzo al proprio assistente, come descritto sopra.

**Serve un account su Developers Italia?** No. Il server è pubblico e non chiede di accedere.

**Quanto costa?** Il server è gratuito. L'eventuale costo è quello dell'abbonamento all'assistente che usi.

**L'assistente può pubblicare o modificare software nel catalogo?** No, il server è in sola lettura. Per pubblicare un software segui la [guida alla pubblicazione di Developers Italia](https://developers.italia.it/it/riuso/pubblicazione).

**I dati sono aggiornati?** Sono gli stessi del catalogo, che si aggiorna ogni notte leggendo i repository delle amministrazioni.

**C'è un ambiente di prova?** Sì: `https://catalogo-test.developers.italia.it/mcp`, con le funzioni in sviluppo. I dati possono essere incompleti.

**Voglio farlo girare in locale o contribuire.** Le istruzioni per sviluppatori sono nel [README](README.md).
