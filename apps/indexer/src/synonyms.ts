// Sinonimi e sigle della ricerca in italiano (sotto-campi `.stem` dell'indice, letti da
// GET /v2/search e quindi dal server MCP; il catalogo pubblico non li usa).
//
// Formato Solr: termini equivalenti separati da virgola, validi in entrambe le direzioni.
// Si applicano solo alla domanda (search_analyzer): cambiarli non richiede di reindicizzare i
// documenti, ma l'indice nuovo del giro dell'indexer.
//
// Regole per chi aggiunge una riga:
// - minuscolo, senza accenti (prima dei sinonimi il testo passa da minuscole e asciifolding);
// - solo l'italiano di base: singolare e plurale, "protocollo" e "protocollazione" li unisce
//   già lo stemmer, non servono righe;
// - le parole vuote (di, per, le, …) vengono tolte, quindi una sigla che è anche una parola
//   vuota (sue, io) non funziona come sinonimo, e "e-learning" diventa "learning";
// - niente parole generiche (comune, gestione, sistema): allargherebbero ogni ricerca.
//   Una sigla diventa sinonimo solo se nel catalogo ha un significato prevalente.
// - misurare l'effetto con `bun run mcp:eval`.

export const ITALIAN_SYNONYMS: readonly string[] = [
  // Sportelli e procedimenti
  "suap, sportello unico attivita produttive",
  "sportello unico edilizia, sportello edilizia",
  "albo pretorio, albo online",
  "urp, ufficio relazioni pubblico",
  "cup, centro unico prenotazione",

  // Segnalazioni
  "whistleblowing, whistleblower, segnalazione illeciti",

  // Documenti
  "protocollo informatico, protocollo elettronico",
  "gestione documentale, document management",
  "firma digitale, firma elettronica",
  "conservazione digitale, conservazione sostitutiva",
  "pec, posta elettronica certificata",

  // Piattaforme nazionali
  "spid, sistema pubblico identita digitale",
  "cie, carta identita elettronica",
  "anpr, anagrafe nazionale popolazione residente",
  "fse, fascicolo sanitario elettronico",

  // Territorio e dati
  "gis, webgis, sistema informativo territoriale, sistema informativo geografico",
  "open data, opendata, dati aperti",
  "ztl, zona traffico limitato",

  // Altro
  "cms, content management system",
  "elearning, formazione distanza",
  "eprocurement, gare telematiche, appalti telematici",
  "wifi, wi fi",
  "gdpr, protezione dati personali",
];
