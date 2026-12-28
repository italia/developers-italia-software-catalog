import { expect, test } from "bun:test";
import { summarizePubliccode } from "./publiccode.ts";

test("softwareVersion senza virgolette come è scritta nel publiccode.yml", () => {
  expect(summarizePubliccode("name: Prova\nsoftwareVersion: 1.10\n")?.softwareVersion).toBe("1.10");
});
