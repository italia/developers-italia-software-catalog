import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { PubliccodeNotFoundError, type Publisher, type Repository } from "../types.ts";
import { bitbucket } from "./bitbucket.ts";

const publisher: Publisher = { id: "p1", kind: "publisher", alternativeId: null, name: "Ente", sources: [] };
const repo = (slug: string) => ({ slug, full_name: `ente/${slug}`, is_private: false, mainbranch: { name: "main" } });

// Stato HTTP di publiccode.yml per repository
const files: Record<string, number> = { limitato: 403, senza: 404, buono: 200 };

const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
  const { pathname } = new URL(String(input));
  const [, , , , slug, src] = pathname.split("/");
  if (src) return new Response("", { status: files[slug!] });
  return Response.json(slug ? repo(slug) : { values: Object.keys(files).map(repo) });
}) as typeof fetch);
const errorSpy = spyOn(console, "error").mockImplementation(() => {});

afterEach(() => errorSpy.mockClear());
// Ripristina fetch e console per gli altri file di test
afterAll(() => {
  fetchSpy.mockRestore();
  errorSpy.mockRestore();
});

test("list: un errore su un repository è segnalato e non ferma gli altri", async () => {
  const found: Repository[] = [];
  await bitbucket.list("https://bitbucket.org/ente", publisher, (r) => void found.push(r));
  expect(found.map((r) => r.name)).toEqual(["ente/buono"]);
  expect(errorSpy).toHaveBeenCalledTimes(1);
  expect(errorSpy.mock.calls[0]![0]).toContain("ente/limitato");
  expect(errorSpy.mock.calls[0]![0]).toContain("HTTP 403");
});

test("scan: distingue il file mancante da quello non leggibile", async () => {
  const scan = (slug: string) => bitbucket.scan(`https://bitbucket.org/ente/${slug}`, publisher, () => {});
  await expect(scan("senza")).rejects.toBeInstanceOf(PubliccodeNotFoundError);
  await expect(scan("limitato")).rejects.toThrow("HTTP 403");
});
