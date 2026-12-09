import { describe, expect, test } from "bun:test";
import { fetchEnti } from "./ipa.ts";

const page = (records: number, total: number) =>
  new Response(JSON.stringify({ success: true, result: { records: Array.from({ length: records }, (_, i) => ({ Codice_IPA: `e${i}` })), total } }));

const reset = () => Object.assign(new Error("The socket connection was closed unexpectedly"), { code: "ECONNRESET" });

describe("fetchEnti", () => {
  test("riprova la pagina che fallisce e continua dalla stessa pagina", async () => {
    const urls: string[] = [];
    let calls = 0;
    const fake = (async (url: string) => {
      urls.push(url);
      calls++;
      if (calls === 2 || calls === 3) throw reset();
      return calls === 1 ? page(2, 3) : page(1, 3);
    }) as unknown as typeof fetch;
    const log: string[] = [];
    const enti = await fetchEnti((m) => log.push(m), { fetch: fake, pageSize: 2, retryDelayMs: 1 });
    expect(enti).toHaveLength(3);
    expect(urls.map((u) => new URL(u).searchParams.get("offset"))).toEqual(["0", "2", "2", "2"]);
    expect(log.filter((m) => m.includes("riprovo"))).toHaveLength(2);
  });

  test("si arrende dopo l'ultimo tentativo", async () => {
    const fake = (async () => {
      throw reset();
    }) as unknown as typeof fetch;
    await expect(fetchEnti(() => {}, { fetch: fake, attempts: 3, retryDelayMs: 1 })).rejects.toThrow(/IndicePA: ECONNRESET/);
  });

  test("non riprova gli errori 4xx", async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response("no", { status: 404 });
    }) as unknown as typeof fetch;
    await expect(fetchEnti(() => {}, { fetch: fake, retryDelayMs: 1 })).rejects.toThrow(/HTTP 404/);
    expect(calls).toBe(1);
  });

  test("riprova i 5xx e il 429", async () => {
    const statuses = [503, 429];
    const fake = (async () => {
      const s = statuses.shift();
      return s ? new Response("busy", { status: s }) : page(1, 1);
    }) as unknown as typeof fetch;
    expect(await fetchEnti(() => {}, { fetch: fake, retryDelayMs: 1 })).toHaveLength(1);
  });
});
