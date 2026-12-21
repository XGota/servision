import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergeCredentials, renderCredentialsMarkdown, type CredentialsFile, type VenueCredentials } from "./credentials.ts";
import { readCredentialsFile, writeFileAtomic } from "./store.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "demo-data-test-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const mode = (path: string) => statSync(path).mode & 0o777;

const venue = (name: string, api = "http://127.0.0.1:18080", password: string | null = "pw-" + name): VenueCredentials => ({
  api,
  name,
  venueId: "id-" + name,
  staffCode: "CODE",
  owner: { displayName: "O", email: "o@demo.servision.test", temporaryPassword: password },
  manager: null,
  waiters: [{ displayName: "W", pin: "4821" }],
  pairingCode: null,
  tables: [],
});
const file = (venues: VenueCredentials[], api = "http://127.0.0.1:18080"): CredentialsFile => ({
  generatedAt: "2026-10-31T00:00:00Z",
  api,
  seed: 1,
  venues,
});

describe("writeFileAtomic", () => {
  it("writes the content with mode 0600 and leaves no temp file", () => {
    const path = join(dir, "out", "credentials.local.json");
    writeFileAtomic(path, "secret\n");
    expect(readFileSync(path, "utf8")).toBe("secret\n");
    expect(mode(path)).toBe(0o600);
    expect(readdirSync(join(dir, "out"))).toEqual(["credentials.local.json"]);
  });

  it("creates the directory private", () => {
    writeFileAtomic(join(dir, "a", "b", "f.json"), "x");
    expect(mode(join(dir, "a", "b"))).toBe(0o700);
  });

  it("tightens an existing, world-readable file to 0600", () => {
    const path = join(dir, "f.json");
    writeFileSync(path, "old", { mode: 0o644 });
    chmodSync(path, 0o644);
    writeFileAtomic(path, "new");
    expect(readFileSync(path, "utf8")).toBe("new");
    expect(mode(path)).toBe(0o600);
  });

  it("replaces by rename: when it fails the old file is untouched and no temp file stays", () => {
    // The target is a non-empty directory, so the rename cannot succeed.
    const target = join(dir, "f.json");
    mkdirSync(target);
    writeFileSync(join(target, "keep"), "keep");
    expect(() => writeFileAtomic(target, "new")).toThrow();
    expect(readFileSync(join(target, "keep"), "utf8")).toBe("keep");
    expect(readdirSync(dir)).toEqual(["f.json"]);
  });
});

describe("readCredentialsFile", () => {
  it("is null when there is no file", () => {
    expect(readCredentialsFile(join(dir, "none.json"))).toBeNull();
  });

  it("reads a good file", () => {
    const path = join(dir, "c.json");
    writeFileSync(path, JSON.stringify(file([venue("A")])));
    expect(readCredentialsFile(path)?.venues.map((v) => v.name)).toEqual(["A"]);
  });

  it("refuses a file that does not parse, and says to move it aside", () => {
    const path = join(dir, "c.json");
    writeFileSync(path, '{"venues": [ {"name": "A", "owner": {"temporaryPassword": "pw');
    expect(() => readCredentialsFile(path)).toThrow(/not valid JSON.*Move .*aside/s);
    expect(readFileSync(path, "utf8")).toContain("temporaryPassword");
  });

  it("refuses valid JSON that is not a credentials file", () => {
    const path = join(dir, "c.json");
    for (const text of ["[]", "null", '"x"', '{"venues": 3}', "{}"]) {
      writeFileSync(path, text);
      expect(() => readCredentialsFile(path)).toThrow(/does not look like a credentials file.*Move .*aside/s);
    }
  });

  it("refuses an empty file", () => {
    const path = join(dir, "c.json");
    writeFileSync(path, "");
    expect(() => readCredentialsFile(path)).toThrow(/not valid JSON/);
  });
});

describe("mergeCredentials", () => {
  it("keeps earlier venues and replaces one created again", () => {
    const merged = mergeCredentials(file([venue("A", undefined, "old"), venue("B")]), file([venue("A", undefined, "new"), venue("C")]));
    expect(merged.venues.map((v) => [v.name, v.owner.temporaryPassword])).toEqual([
      ["A", "new"],
      ["B", "pw-B"],
      ["C", "pw-C"],
    ]);
  });

  it("keeps the same name on two backends apart, and files entries without api under the file's api", () => {
    const old = file([venue("A")], "http://127.0.0.1:18080");
    delete (old.venues[0] as Partial<VenueCredentials>).api;
    const merged = mergeCredentials(old, file([venue("A", "http://localhost:9000")], "http://localhost:9000"));
    expect(merged.venues.map((v) => [v.api, v.name])).toEqual([
      ["http://127.0.0.1:18080", "A"],
      ["http://localhost:9000", "A"],
    ]);
  });

  it("the readable file names each venue's backend", () => {
    expect(renderCredentialsMarkdown(file([venue("A")]))).toContain("- Backend: http://127.0.0.1:18080");
  });
});
