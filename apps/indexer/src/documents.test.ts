import { describe, expect, test } from "bun:test";
import type { SoftwareDto } from "@sw-catalog/shared";
import { absoluteUrl, softwareDoc } from "./documents.ts";

describe("absoluteUrl (porting da get-software.js)", () => {
  test.each([
    ["logo.svg", "https://github.com/Ente/Repo.git", "https://raw.githubusercontent.com/ente/repo/HEAD/logo.svg"],
    ["img/s.png", "https://bitbucket.org/ente/repo.git", "https://bitbucket.org/ente/repo/raw/HEAD/img/s.png"],
    ["logo.png", "https://gitlab.example.it/g/sub/repo.git", "https://gitlab.example.it/g/sub/repo/-/raw/HEAD/logo.png"],
    ["https://cdn.example.it/logo.png", "https://github.com/ente/repo", "https://cdn.example.it/logo.png"],
  ])("%s in %s", (url, repo, expected) => {
    expect(absoluteUrl(url, repo)).toBe(expected);
  });

  test("valore assente", () => {
    expect(absoluteUrl(undefined, "https://github.com/ente/repo")).toBeUndefined();
  });
});

describe("softwareDoc", () => {
  const software: SoftwareDto = {
    id: "1",
    publisherId: null,
    publisher: null,
    url: "https://github.com/ente/repo",
    aliases: [],
    name: "Prova",
    publiccodeYml: "",
    active: true,
    vitality: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  test("numeri senza virgolette come sono scritti nel publiccode.yml", () => {
    const publiccodeYml = "name: Prova\nsoftwareVersion: 1.10\nmaintenance:\n  contacts:\n    - name: Mario Rossi\n      phone: 0612345678\n";
    expect(softwareDoc({ ...software, publiccodeYml })?.publiccode).toEqual({
      name: "Prova",
      softwareVersion: "1.10",
      maintenance: { contacts: [{ name: "Mario Rossi", phone: "0612345678" }] },
    });
  });

  test("YAML illeggibile", () => {
    expect(softwareDoc({ ...software, publiccodeYml: "name: [aperta" })).toBeNull();
  });
});
