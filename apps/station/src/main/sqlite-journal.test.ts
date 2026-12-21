import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GENESIS_HASH,
  InMemoryJournalStore,
  Journal,
  computeEntryHash,
  verifyChain,
  type JournalEntry,
  type JournalStore,
} from "@servision/fiscal";
import { SqliteJournalStore } from "./sqlite-journal.ts";

/**
 * The contract tests of packages/fiscal/src/journal.test.ts (the in-memory store's), replayed
 * against any JournalStore. `load` builds a store holding exactly `entries`, unchecked, as a
 * store reopened from disk would; for SQLite that means opening the database with the append-only
 * triggers dropped, which is how someone with their own SQLite tool edits the file.
 */
interface Subject {
  readonly name: string;
  empty(): JournalStore;
  load(entries: readonly JournalEntry[]): JournalStore;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function sqliteSubject(): Subject {
  return {
    name: "SqliteJournalStore",
    empty: () => {
      const store = new SqliteJournalStore(":memory:");
      cleanups.push(() => store.close());
      return store;
    },
    load: (entries) => {
      const store = new SqliteJournalStore(":memory:");
      cleanups.push(() => store.close());
      store.database.exec("DROP TRIGGER journal_no_update; DROP TRIGGER journal_no_delete;");
      const insert = store.database.prepare("INSERT INTO journal (idx, at, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?)");
      for (const e of entries) insert.run(e.index, e.at, e.payload, e.prevHash, e.hash);
      return store;
    },
  };
}

const inMemorySubject: Subject = {
  name: "InMemoryJournalStore (reference)",
  empty: () => new InMemoryJournalStore(),
  load: (entries) => new InMemoryJournalStore(entries),
};

function fixture(subject: Subject, n: number) {
  let now = 1_000;
  const store = subject.empty();
  const journal = new Journal(store, () => (now += 10));
  for (let i = 0; i < n; i++) journal.append(JSON.stringify({ sale: i }));
  const entries: JournalEntry[] = [];
  for (let i = 0; i < store.count(); i++) entries.push(store.get(i)!);
  return { store, journal, entries };
}

describe.each([sqliteSubject(), inMemorySubject])("journal contract: $name", (subject) => {
  it("chains each entry to the SHA-256 of the previous one", () => {
    const { entries } = fixture(subject, 3);
    expect(entries[0]?.index).toBe(0);
    expect(entries[0]?.prevHash).toBe(GENESIS_HASH);
    expect(entries[1]?.prevHash).toBe(entries[0]?.hash);
    expect(entries[2]?.prevHash).toBe(entries[1]?.hash);
    expect(entries[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(entries[0]?.at).toBe(1_010);
  });

  it("an empty or untouched journal verifies (null)", () => {
    expect(verifyChain(subject.empty())).toBeNull();
    expect(verifyChain(fixture(subject, 5).store)).toBeNull();
  });

  it("headHash follows the last entry", () => {
    const { journal, entries } = fixture(subject, 2);
    expect(journal.headHash()).toBe(entries[1]?.hash);
    expect(new Journal(subject.empty(), () => 0).headHash()).toBe(GENESIS_HASH);
  });

  it("detects a tampered payload at its index", () => {
    const { entries } = fixture(subject, 5);
    const tampered = entries.map((e) => (e.index === 2 ? { ...e, payload: JSON.stringify({ sale: 999 }) } : e));
    expect(verifyChain(subject.load(tampered))).toBe(2);
  });

  it("detects a tampered timestamp at its index", () => {
    const { entries } = fixture(subject, 4);
    const tampered = entries.map((e) => (e.index === 0 ? { ...e, at: e.at + 1 } : e));
    expect(verifyChain(subject.load(tampered))).toBe(0);
  });

  it("when the attacker also recomputes the hash, the break shows at the next index", () => {
    const { entries } = fixture(subject, 5);
    const tampered = entries.map((e) => {
      if (e.index !== 2) return e;
      const forged = { ...e, payload: "forged" };
      return { ...forged, hash: computeEntryHash(forged) };
    });
    expect(verifyChain(subject.load(tampered))).toBe(3);
  });

  it("reports the first break when several entries are tampered", () => {
    const { entries } = fixture(subject, 6);
    const tampered = entries.map((e) => (e.index === 1 || e.index === 4 ? { ...e, payload: "x" } : e));
    expect(verifyChain(subject.load(tampered))).toBe(1);
  });

  it("detects a removed entry from the middle", () => {
    const { entries } = fixture(subject, 5);
    const tampered = entries.filter((e) => e.index !== 2);
    expect(verifyChain(subject.load(tampered))).toBe(2);
  });

  it("the store rejects an out-of-order append", () => {
    const { store, entries } = fixture(subject, 2);
    expect(() => store.append({ ...entries[0]!, index: 5 })).toThrow(RangeError);
    expect(() => store.append({ ...entries[0]! })).toThrow(RangeError); // a repeat of index 0
    expect(store.count()).toBe(2);
  });

  it("get returns undefined outside the journal", () => {
    const { store } = fixture(subject, 2);
    expect(store.get(2)).toBeUndefined();
    expect(store.get(-1)).toBeUndefined();
  });
});

describe("SqliteJournalStore specifics", () => {
  it("keeps the chain across a close and reopen of the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "servision-journal-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "journal.sqlite");

    let now = 5_000;
    const first = new SqliteJournalStore(file);
    const j1 = new Journal(first, () => (now += 1));
    j1.append('{"a":1}');
    j1.append('{"b":"ë ç"}');
    const head = j1.headHash();
    first.close();

    const second = new SqliteJournalStore(file);
    cleanups.push(() => second.close());
    expect(second.count()).toBe(2);
    expect(second.get(1)?.payload).toBe('{"b":"ë ç"}');
    expect(verifyChain(second)).toBeNull();
    const j2 = new Journal(second, () => (now += 1));
    expect(j2.headHash()).toBe(head);
    j2.append('{"c":3}');
    expect(second.count()).toBe(3);
    expect(verifyChain(second)).toBeNull();
  });

  it("when SQLite rolled the transaction back itself, append rethrows the original error", () => {
    const store = new SqliteJournalStore(":memory:");
    cleanups.push(() => store.close());
    store.database.exec(
      "CREATE TRIGGER journal_fail BEFORE INSERT ON journal BEGIN SELECT RAISE(ROLLBACK, 'disk is full'); END;",
    );
    const entry = new Journal(new InMemoryJournalStore(), () => 1).append("{}");
    expect(() => store.append(entry)).toThrow(/disk is full/);
    expect(store.database.isTransaction).toBe(false);
    store.database.exec("DROP TRIGGER journal_fail");
    store.append(entry);
    expect(store.count()).toBe(1);
  });

  it("closes its handle when construction fails after the file was opened", () => {
    const dir = mkdtempSync(join(tmpdir(), "servision-journal-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "journal.sqlite");
    writeFileSync(file, "this is not a SQLite database, ".repeat(40));

    const close = vi.spyOn(DatabaseSync.prototype, "close");
    cleanups.push(() => close.mockRestore());
    const fds = () => readdirSync("/dev/fd").length;
    const before = fds();
    expect(() => new SqliteJournalStore(file)).toThrow(/not a database/i);
    expect(close).toHaveBeenCalledTimes(1);
    expect(fds()).toBe(before);

    // And a clean database still opens, with no extra close.
    const ok = new SqliteJournalStore(":memory:");
    expect(close).toHaveBeenCalledTimes(1);
    ok.close();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("the database itself refuses UPDATE and DELETE", () => {
    const { store } = fixture(sqliteSubject(), 2);
    const db = (store as SqliteJournalStore).database;
    expect(() => db.exec("UPDATE journal SET payload = 'x' WHERE idx = 0")).toThrow(/append-only/);
    expect(() => db.exec("DELETE FROM journal WHERE idx = 1")).toThrow(/append-only/);
    expect(store.count()).toBe(2);
    expect(verifyChain(store)).toBeNull();
  });

  it("a rejected append leaves no trace and the next valid append works", () => {
    const { store, journal, entries } = fixture(sqliteSubject(), 2);
    expect(() => store.append({ ...entries[1]!, index: 7 })).toThrow(RangeError);
    journal.append("{}");
    expect(store.count()).toBe(3);
    expect(verifyChain(store)).toBeNull();
  });

  it("round-trips non-ASCII payloads and large timestamps exactly", () => {
    const store = new SqliteJournalStore(":memory:");
    cleanups.push(() => store.close());
    const journal = new Journal(store, () => 1_793_000_000_123);
    const entry = journal.append(JSON.stringify({ name: "Ëmbëlsirë çokollatë" }));
    expect(store.get(0)).toEqual(entry);
  });
});
