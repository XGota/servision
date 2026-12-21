import { describe, expect, it } from "vitest";
import { GENESIS_HASH, InMemoryJournalStore, Journal, computeEntryHash, verifyChain, type JournalEntry } from "./journal.ts";

function fixture(n: number) {
  let now = 1_000;
  const store = new InMemoryJournalStore();
  const journal = new Journal(store, () => (now += 10));
  for (let i = 0; i < n; i++) journal.append(JSON.stringify({ sale: i }));
  const entries: JournalEntry[] = [];
  for (let i = 0; i < store.count(); i++) entries.push(store.get(i)!);
  return { store, journal, entries };
}

describe("journal", () => {
  it("chains each entry to the SHA-256 of the previous one", () => {
    const { entries } = fixture(3);
    expect(entries[0]?.index).toBe(0);
    expect(entries[0]?.prevHash).toBe(GENESIS_HASH);
    expect(entries[1]?.prevHash).toBe(entries[0]?.hash);
    expect(entries[2]?.prevHash).toBe(entries[1]?.hash);
    expect(entries[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(entries[0]?.at).toBe(1_010);
  });

  it("an empty or untouched journal verifies (null)", () => {
    expect(verifyChain(new InMemoryJournalStore())).toBeNull();
    expect(verifyChain(fixture(5).store)).toBeNull();
  });

  it("headHash follows the last entry", () => {
    const { journal, entries } = fixture(2);
    expect(journal.headHash()).toBe(entries[1]?.hash);
    expect(new Journal(new InMemoryJournalStore(), () => 0).headHash()).toBe(GENESIS_HASH);
  });

  it("detects a tampered payload at its index", () => {
    const { entries } = fixture(5);
    const tampered = entries.map((e) => (e.index === 2 ? { ...e, payload: JSON.stringify({ sale: 999 }) } : e));
    expect(verifyChain(new InMemoryJournalStore(tampered))).toBe(2);
  });

  it("detects a tampered timestamp at its index", () => {
    const { entries } = fixture(4);
    const tampered = entries.map((e) => (e.index === 0 ? { ...e, at: e.at + 1 } : e));
    expect(verifyChain(new InMemoryJournalStore(tampered))).toBe(0);
  });

  it("when the attacker also recomputes the hash, the break shows at the next index", () => {
    const { entries } = fixture(5);
    const tampered = entries.map((e) => {
      if (e.index !== 2) return e;
      const forged = { ...e, payload: "forged" };
      return { ...forged, hash: computeEntryHash(forged) };
    });
    expect(verifyChain(new InMemoryJournalStore(tampered))).toBe(3);
  });

  it("reports the first break when several entries are tampered", () => {
    const { entries } = fixture(6);
    const tampered = entries.map((e) => (e.index === 1 || e.index === 4 ? { ...e, payload: "x" } : e));
    expect(verifyChain(new InMemoryJournalStore(tampered))).toBe(1);
  });

  it("detects a removed entry from the middle", () => {
    const { entries } = fixture(5);
    const tampered = entries.filter((e) => e.index !== 2);
    expect(verifyChain(new InMemoryJournalStore(tampered))).toBe(2);
  });

  it("the store rejects an out-of-order append", () => {
    const { store, entries } = fixture(2);
    expect(() => store.append({ ...entries[0]!, index: 5 })).toThrow(RangeError);
    expect(store.count()).toBe(2);
  });
});
