// Settings e mappings dell'indice del catalogo.
//
// Sono ricavate dalle query di apps/catalog-website (src/api/elasticsearch.ts), perché le
// mappings di produzione non sono leggibili pubblicamente. I campi usati nei filtri `term`
// sono `keyword` con in più un sotto-campo `.keyword`: così funzionano sia `term` sul campo
// sia su `.keyword`. In produzione oggi `intendedAudience.scope` è testo analizzato e il
// filtro con valori come "local-authorities" non trova nulla (B13).

import { ITALIAN_SYNONYMS } from "./synonyms.ts";

const keywordWithSubfield = { type: "keyword", fields: { keyword: { type: "keyword" } } } as const;
const textWithKeyword = { type: "text", fields: { keyword: { type: "keyword", ignore_above: 256 } } } as const;

// Sotto-campo `.stem`: il testo con le regole della lingua (radici delle parole, parole vuote,
// accenti) e, per l'italiano, i sinonimi nella domanda. Lo legge solo GET /v2/search; il campo
// principale resta con l'analisi standard, quella che usa il catalogo pubblico (phrase_prefix).
const textWithStem = (lang: "it" | "en") =>
  ({
    type: "text",
    fields: {
      keyword: { type: "keyword", ignore_above: 256 },
      stem: { type: "text", analyzer: `${lang}_index`, search_analyzer: `${lang}_search` },
    },
  }) as const;

// L'ordine dei filtri conta: i sinonimi vengono letti con i filtri che li precedono (minuscole,
// apostrofi, parole vuote, accenti) e lo stemmer, dopo, riduce sia la domanda sia i sinonimi.
// synonym_graph solo nella domanda: gestisce i sinonimi di più parole (suap ↔ sportello unico…).
export const analysis = {
  filter: {
    it_elision: {
      type: "elision",
      articles_case: true,
      articles: ["c", "l", "all", "dall", "dell", "nell", "sull", "coll", "pell", "gl", "agl", "dagl", "degl", "negl", "sugl", "un", "m", "t", "s", "v", "d"],
    },
    it_stop: { type: "stop", stopwords: "_italian_" },
    it_stemmer: { type: "stemmer", language: "italian" },
    it_synonyms: { type: "synonym_graph", synonyms: [...ITALIAN_SYNONYMS] },
    en_stop: { type: "stop", stopwords: "_english_" },
    en_possessive: { type: "stemmer", language: "possessive_english" },
    en_stemmer: { type: "stemmer", language: "english" },
  },
  analyzer: {
    it_index: { tokenizer: "standard", filter: ["lowercase", "it_elision", "it_stop", "asciifolding", "it_stemmer"] },
    it_search: { tokenizer: "standard", filter: ["lowercase", "it_elision", "it_stop", "asciifolding", "it_synonyms", "it_stemmer"] },
    en_index: { tokenizer: "standard", filter: ["en_possessive", "lowercase", "en_stop", "asciifolding", "en_stemmer"] },
    en_search: { tokenizer: "standard", filter: ["en_possessive", "lowercase", "en_stop", "asciifolding", "en_stemmer"] },
  },
};

export function indexBody(replicas: number) {
  return {
    settings: {
      number_of_shards: 1,
      number_of_replicas: replicas,
      // Un valore di tipo sbagliato in un publiccode.yml non deve far fallire il documento.
      "index.mapping.ignore_malformed": true,
      "index.mapping.total_fields.limit": 5000,
      analysis,
    },
    mappings: {
      date_detection: false,
      dynamic_templates: [
        // Le descrizioni in italiano e in inglese (anche it-IT, en-GB…) hanno il sotto-campo .stem
        { descriptions_it: { path_match: "publiccode.description.it*.*", match_mapping_type: "string", mapping: textWithStem("it") } },
        { descriptions_en: { path_match: "publiccode.description.en*.*", match_mapping_type: "string", mapping: textWithStem("en") } },
        { strings: { match_mapping_type: "string", mapping: textWithKeyword } },
      ],
      properties: {
        type: { type: "keyword" },
        slug: { type: "keyword" },
        crawltime: { type: "date" },
        vitalityScore: { type: "float" },
        aliases: { type: "keyword" },
        publisherId: { type: "keyword" },
        publisher: { properties: { name: textWithKeyword, ipa: { type: "keyword" } } },
        "it-riuso-codiceIPA": { type: "keyword" },
        "it-riuso-codiceIPA-label": textWithKeyword,
        publiccode: {
          properties: {
            name: textWithStem("it"),
            releaseDate: { type: "date", format: "yyyy-MM-dd||strict_date_optional_time" },
            developmentStatus: keywordWithSubfield,
            softwareType: keywordWithSubfield,
            platforms: keywordWithSubfield,
            categories: keywordWithSubfield,
            intendedAudience: {
              properties: {
                scope: keywordWithSubfield,
                countries: keywordWithSubfield,
                unsupportedCountries: keywordWithSubfield,
              },
            },
            organisation: { properties: { uri: keywordWithSubfield } },
          },
        },
      },
    },
  };
}
