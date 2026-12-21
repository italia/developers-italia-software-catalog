import { expect, test } from "bun:test";
import { rateLimitWait } from "./http.ts";

const limited = (retryAfter: string) => new Response(null, { status: 429, headers: { "retry-after": retryAfter } });

test("retry-after in secondi", () => {
  expect(rateLimitWait(limited("120"))).toBe(120_000);
});

test("retry-after come data HTTP", () => {
  const wait = rateLimitWait(limited(new Date(Date.now() + 60_000).toUTCString()));
  expect(wait).toBeGreaterThan(55_000);
  expect(wait).toBeLessThanOrEqual(60_000);
  expect(rateLimitWait(limited(new Date(Date.now() - 60_000).toUTCString()))).toBe(0);
});

test("retry-after illeggibile: nessuna attesa dettata dal server, vale il backoff", () => {
  expect(rateLimitWait(limited("presto"))).toBeNull();
});
