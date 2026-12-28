import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import type { SearchFilters } from '../types';
import { ALL_CATALOGUE, RELEVANCE, SOFTWARE_OPEN } from '../utils/constants';
import { searchCatalogue } from './elasticsearch';

const noFilters: SearchFilters = {
  categories: [],
  developmentStatuses: [],
  intendedAudiences: [],
  pnrr: false,
  pnrrTargets: 'Tutti',
  pnrrMeasures: 'Tutte',
};

let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>;

beforeEach(() => {
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () =>
    Response.json({ hits: { hits: [], total: { value: 0 } } })) as unknown as typeof fetch);
});

afterEach(() => {
  fetchSpy.mockRestore();
});

/** La query bool inviata a OpenSearch per una ricerca. */
async function sentQuery(type: string, searchValue: string) {
  await searchCatalogue(type, searchValue, noFilters, RELEVANCE, 0, 12);
  return JSON.parse(fetchSpy.mock.calls[0]![1]!.body as string).query.bool;
}

test('la ricerca testuale legge anche il nome localizzato mostrato nella scheda', async () => {
  const { must } = await sentQuery(ALL_CATALOGUE, 'selezioni online');
  const search = must.find((clause: object) => 'multi_match' in clause);
  expect(search.multi_match.fields).toContain('publiccode.description.it.localisedName^3');
});

test('il filtro open source esclude i software non adatti all\'Italia, in minuscolo e in maiuscolo', async () => {
  const { must_not } = await sentQuery(SOFTWARE_OPEN, '');
  expect(must_not).toContainEqual({
    terms: { 'publiccode.intendedAudience.unsupportedCountries': ['it', 'IT'] },
  });
});
