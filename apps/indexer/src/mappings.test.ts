import { describe, expect, test } from "bun:test";
import { analysis, indexBody } from "./mappings.ts";
import { ITALIAN_SYNONYMS } from "./synonyms.ts";

describe("analisi del testo", () => {
  test("gli analyzer usano solo filtri definiti o di OpenSearch", () => {
    const builtin = new Set(["lowercase", "asciifolding"]);
    for (const a of Object.values(analysis.analyzer)) {
      for (const f of a.filter) expect(builtin.has(f) || f in analysis.filter).toBe(true);
    }
  });

  test("i sinonimi sono nel formato atteso: minuscolo, senza accenti, almeno due termini", () => {
    for (const rule of ITALIAN_SYNONYMS) {
      expect(rule).toBe(rule.toLowerCase());
      expect(rule).toMatch(/^[a-z0-9 ,]+$/);
      const terms = rule.split(",").map((t) => t.trim());
      expect(terms.length).toBeGreaterThanOrEqual(2);
      expect(terms.every((t) => t.length > 0)).toBe(true);
    }
    // una regola per termine: lo stesso termine in due righe le unirebbe in modo poco leggibile
    const all = ITALIAN_SYNONYMS.flatMap((r) => r.split(",").map((t) => t.trim()));
    expect(new Set(all).size).toBe(all.length);
  });

  test("descrizioni in italiano e in inglese e nome con il sotto-campo .stem", () => {
    const body = indexBody(0);
    expect(body.settings.analysis).toBe(analysis);
    const templates = body.mappings.dynamic_templates.map((t) => Object.keys(t)[0]);
    expect(templates).toEqual(["descriptions_it", "descriptions_en", "strings"]);
    expect(body.mappings.properties.publiccode.properties.name.fields.stem).toEqual({ type: "text", analyzer: "it_index", search_analyzer: "it_search" });
  });
});
