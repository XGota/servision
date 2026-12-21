import { mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Journal, importPublicKeySpkiPem, parseQrPayload, verifyCoupon } from "@servision/fiscal";
import { DEFAULT_API_BASE } from "../shared/ipc.ts";
import { splitQr } from "./qr-test-util.ts";
import { SqliteJournalStore } from "./sqlite-journal.ts";
import { Station } from "./station.ts";
import type { SecretBox } from "./till-key.ts";

const box = (available: boolean): SecretBox => ({
  isAsyncEncryptionAvailable: async () => available,
  encryptStringAsync: async (s) => Buffer.from(s, "utf8").reverse(),
  decryptStringAsync: async (b) => ({ shouldReEncrypt: false, result: Buffer.from(b).reverse().toString("utf8") }),
});

const dirs: string[] = [];
const stations: Station[] = [];
afterEach(() => {
  while (stations.length > 0) stations.pop()!.close();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});
async function open(secretBox: SecretBox | boolean = true, dir?: string): Promise<{ station: Station; dir: string }> {
  const userDataPath = dir ?? mkdtempSync(join(tmpdir(), "servision-station-"));
  if (dir === undefined) dirs.push(userDataPath);
  const station = await Station.open({
    userDataPath,
    config: { apiBase: DEFAULT_API_BASE },
    box: typeof secretBox === "boolean" ? box(secretBox) : secretBox,
    clock: () => Date.UTC(2026, 9, 31, 13, 5, 0, 123),
  });
  stations.push(station);
  return { station, dir: userDataPath };
}

describe("Station", () => {
  it("reports a ready key (public part only) and an empty, intact journal", async () => {
    const status = (await open()).station.status();
    expect(status.key.state).toBe("ready");
    expect(JSON.stringify(status)).not.toContain("PRIVATE");
    expect(status.journal).toEqual({ state: "ready", count: 0, headHash: "0".repeat(64), brokenAt: null });
    expect(status.config.apiBase).toBe(DEFAULT_API_BASE);
    expect(status.pairing).toEqual({ state: "unpaired", notice: null });
    expect(status.feed).toBe("off");
  });

  it("shows the offline queue as a size and the oldest deadline, kept across a restart, with no coupon in the status", async () => {
    const first = await open();
    expect(first.station.status().queue).toEqual({ state: "ready", size: 0, oldestDeadlineMs: null });
    const queue = first.station.offlineQueue!;
    const t = Date.UTC(2026, 9, 30, 9, 0, 0);
    queue.enqueue("b", t + 2 * 3_600_000, { base64Proto: "SECRET-PROTO-B", signatureB64: "SIG-B" });
    queue.enqueue("a", t, { base64Proto: "SECRET-PROTO-A", signatureB64: "SIG-A" });
    const expected = { state: "ready", size: 2, oldestDeadlineMs: t + 48 * 3_600_000 };
    expect(first.station.status().queue).toEqual(expected);
    expect(JSON.stringify(first.station.status())).not.toMatch(/SECRET-PROTO|SIG-/);
    first.station.close();

    const again = await open(true, first.dir);
    expect(again.station.status().queue).toEqual(expected);
    expect(again.station.offlineQueue!.dueSoon(t + 43 * 3_600_000).map((e) => e.id)).toEqual(["a"]);
  });

  it("numbers receipts daily from the same database, without repeating after a restart", async () => {
    const first = await open();
    const numbers = [first.station.receiptNumbering!.next(), first.station.receiptNumbering!.next()];
    first.station.close();
    numbers.push((await open(true, first.dir)).station.receiptNumbering!.next());
    expect(numbers).toEqual([
      { date: "2026-10-31", dailyNo: 1 },
      { date: "2026-10-31", dailyNo: 2 },
      { date: "2026-10-31", dailyNo: 3 },
    ]);
  });

  it("keeps the same key across restarts", async () => {
    const first = await open();
    const before = first.station.status().key;
    first.station.close();
    const after = (await open(true, first.dir)).station.status().key;
    expect(before).toMatchObject({ state: "ready", created: true });
    expect(after).toMatchObject({ state: "ready", created: false });
    if (before.state === "ready" && after.state === "ready") {
      expect(after.publicKeyPem).toBe(before.publicKeyPem);
      expect(after.fingerprint).toBe(before.fingerprint);
    }
  });

  it("with no safeStorage, makes no key and writes no key file, but the journal and the printer still work", async () => {
    const { station, dir } = await open(false);
    const status = station.status();
    expect(status.key.state).toBe("unavailable");
    expect(readdirSync(dir).filter((f) => f.startsWith("till-key"))).toEqual([]);
    expect(status.journal.state).toBe("ready");
    expect(station.printTestReceipt(false)).toMatchObject({ ok: true }); // a test receipt needs no till key
  });

  it("does not throw when the key cannot be stored (encryption rejects); the status says why", async () => {
    const failing: SecretBox = { ...box(true), encryptStringAsync: () => Promise.reject(new Error("Keychain access denied")) };
    const { station, dir } = await open(failing);
    expect(station.status().key).toMatchObject({ state: "unwritable" });
    expect(readdirSync(dir).filter((f) => f.startsWith("till-key"))).toEqual([]);
  });

  it("does not throw on an unexpected error from the key code either", async () => {
    const odd: SecretBox = { ...box(true), isAsyncEncryptionAvailable: () => { throw new TypeError("boom"); } };
    expect((await open(odd)).station.status().key).toMatchObject({ state: "unavailable" });
  });

  it("reports a re-encrypt failure as a warning on a ready key", async () => {
    const { dir, station } = await open();
    station.close();
    const rotating: SecretBox = {
      ...box(true),
      decryptStringAsync: async (b) => ({ shouldReEncrypt: true, result: Buffer.from(b).reverse().toString("utf8") }),
      encryptStringAsync: () => Promise.reject(new Error("Keychain locked")),
    };
    const key = (await open(rotating, dir)).station.status().key;
    expect(key).toMatchObject({ state: "ready", created: false });
    expect(key.state === "ready" && key.warning).toContain("Keychain locked");
  });

  it("will not make a new key when the key file is gone but the journal has entries", async () => {
    const { station, dir } = await open();
    station.close();
    const store = new SqliteJournalStore(join(dir, "journal.sqlite"));
    const journal = new Journal(store, () => 1_000);
    journal.append("{}");
    journal.append("{}");
    store.close();
    unlinkSync(join(dir, "till-key.enc"));

    const status = (await open(true, dir)).station.status();
    expect(status.key).toMatchObject({ state: "missing" });
    expect(status.key.state === "missing" && status.key.message).toContain("2 entries");
    expect(readdirSync(dir).filter((f) => f.startsWith("till-key"))).toEqual([]);
    expect(status.journal).toMatchObject({ state: "ready", count: 2 });
  });

  it("writes the test receipt to the virtual printer and returns the path", async () => {
    const { station, dir } = await open();
    const result = station.printTestReceipt(false);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.path).toBe(join(dir, "printer", "test-receipt-2026-10-31T13-05-00-123Z.escpos"));
    const file = readFileSync(result.path);
    expect(file.length).toBe(result.bytes);
    expect(file.subarray(0, 2).toString("hex")).toBe("1b40");
    expect(file.toString("latin1")).not.toContain("KOPJE");
  });

  it("signs the test receipt with a throwaway key: the till key does not verify it", async () => {
    const { station } = await open();
    const key = station.status().key;
    const result = station.printTestReceipt(false);
    expect(key.state === "ready" && result.ok).toBe(true);
    if (key.state !== "ready" || !result.ok) return;
    const parsed = parseQrPayload(splitQr(readFileSync(result.path)).data);
    expect(verifyCoupon(parsed, importPublicKeySpkiPem(key.publicKeyPem))).toBe(false);
  });

  it("a copy goes to its own file and says KOPJE E KUPONIT", async () => {
    const { station } = await open();
    const result = station.printTestReceipt(true);
    expect(result.ok && result.path.includes("test-receipt-copy-")).toBe(true);
    if (result.ok) expect(readFileSync(result.path).toString("latin1")).toContain("KOPJE E KUPONIT");
  });
});

describe("Station with a tampered or corrupt journal", () => {
  /** A station directory with a key and a 5-entry journal, closed again. */
  async function usedStation(): Promise<string> {
    const { station, dir } = await open();
    station.close();
    const store = new SqliteJournalStore(join(dir, "journal.sqlite"));
    let now = 1_000;
    const journal = new Journal(store, () => (now += 1));
    for (let i = 0; i < 5; i++) journal.append(JSON.stringify({ sale: i }));
    store.close();
    return dir;
  }

  /** Edits the file the way someone with their own SQLite would: a second connection, triggers dropped. */
  function tamper(dir: string, sql: string): void {
    const db = new DatabaseSync(join(dir, "journal.sqlite"));
    db.exec("DROP TRIGGER journal_no_update;");
    db.exec(sql);
    db.close();
  }

  // 2^53 + 1 does not fit a JavaScript number, so node:sqlite throws when it reads that row.
  const UNREADABLE = "UPDATE journal SET at = 9007199254740993 WHERE idx = ";

  it("a middle entry that cannot be read is reported as the first break, not as an intact chain", async () => {
    const dir = await usedStation();
    tamper(dir, `${UNREADABLE}2`);
    const { station } = await open(true, dir);
    expect(station.status().journal).toMatchObject({ state: "ready", count: 5, brokenAt: 2 });
  });

  it("an unreadable last entry does not make status() throw, and the break is reported", async () => {
    const dir = await usedStation();
    tamper(dir, `${UNREADABLE}4`);
    const { station } = await open(true, dir);
    expect(() => station.status()).not.toThrow();
    expect(station.status().journal).toMatchObject({ state: "ready", count: 5, brokenAt: 4 });
  });

  it("an edited payload is still found at its index", async () => {
    const dir = await usedStation();
    tamper(dir, "UPDATE journal SET payload = 'forged' WHERE idx = 1");
    expect((await open(true, dir)).station.status().journal).toMatchObject({ state: "ready", brokenAt: 1 });
  });

  it("a journal file that is not a database is an error state, and a missing key is then not replaced", async () => {
    const dir = mkdtempSync(join(tmpdir(), "servision-station-"));
    dirs.push(dir);
    writeFileSync(join(dir, "journal.sqlite"), Buffer.from("this is not a sqlite database, it is long enough to look like a page".repeat(100)));
    const status = (await open(true, dir)).station.status();
    expect(status.journal.state).toBe("error");
    expect(status.queue).toEqual({ state: "unavailable" });
    expect(status.key).toMatchObject({ state: "missing" });
    expect(readdirSync(dir).filter((f) => f.startsWith("till-key"))).toEqual([]);
  });
});
