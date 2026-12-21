import { createHash } from "node:crypto";
import type { Clock } from "./clock.ts";

/** `prevHash` of the first entry: 64 hex zeros. */
export const GENESIS_HASH = "0".repeat(64);

export interface JournalEntry {
  /** Position in the journal, starting at 0 with no gaps. */
  readonly index: number;
  /** Append time, epoch ms. */
  readonly at: number;
  /** Opaque text, usually JSON. The journal never parses it. */
  readonly payload: string;
  /** `hash` of the entry at index - 1, or GENESIS_HASH for index 0. */
  readonly prevHash: string;
  /** SHA-256 (lowercase hex) of the entry's own fields, see `computeEntryHash`. */
  readonly hash: string;
}

/**
 * Storage behind the journal. Synchronous so the station can put SQLite behind it
 * (node:sqlite and better-sqlite3 are both synchronous). Append-only by design: there is
 * no update or delete.
 */
export interface JournalStore {
  count(): number;
  get(index: number): JournalEntry | undefined;
  /** Must reject (throw) unless `entry.index === count()`. */
  append(entry: JournalEntry): void;
}

export class InMemoryJournalStore implements JournalStore {
  readonly #entries: JournalEntry[];

  /**
   * `initial` loads existing entries as they are, without checking them. That is what a
   * store reopened from disk does, and `verifyChain` is the check. Tests use it to build
   * a tampered copy.
   */
  constructor(initial: readonly JournalEntry[] = []) {
    this.#entries = [...initial];
  }

  count(): number {
    return this.#entries.length;
  }

  get(index: number): JournalEntry | undefined {
    return this.#entries[index];
  }

  append(entry: JournalEntry): void {
    if (entry.index !== this.#entries.length) {
      throw new RangeError(`journal append out of order: expected index ${this.#entries.length}, got ${entry.index}`);
    }
    this.#entries.push(Object.freeze({ ...entry }));
  }
}

/**
 * SHA-256 over the JSON array [index, at, prevHash, payload]. JSON quoting makes the encoding
 * unambiguous: no field value can run into its neighbour.
 */
export function computeEntryHash(fields: Pick<JournalEntry, "index" | "at" | "payload" | "prevHash">): string {
  const canonical = JSON.stringify([fields.index, fields.at, fields.prevHash, fields.payload]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export class Journal {
  readonly #store: JournalStore;
  readonly #clock: Clock;

  constructor(store: JournalStore, clock: Clock) {
    this.#store = store;
    this.#clock = clock;
  }

  /** Appends `payload`, chained to the current last entry. */
  append(payload: string): JournalEntry {
    const index = this.#store.count();
    const prevHash = index === 0 ? GENESIS_HASH : this.#requireEntry(index - 1).hash;
    const at = this.#clock();
    const entry: JournalEntry = { index, at, payload, prevHash, hash: computeEntryHash({ index, at, payload, prevHash }) };
    this.#store.append(entry);
    return entry;
  }

  /** Hash of the last entry (GENESIS_HASH when empty). Record it elsewhere to detect truncation. */
  headHash(): string {
    const n = this.#store.count();
    return n === 0 ? GENESIS_HASH : this.#requireEntry(n - 1).hash;
  }

  count(): number {
    return this.#store.count();
  }

  #requireEntry(index: number): JournalEntry {
    const entry = this.#store.get(index);
    if (entry === undefined) throw new Error(`journal store has no entry at index ${index}`);
    return entry;
  }
}

/**
 * Walks the store from the start and returns the index of the first entry that is wrong, or
 * `null` if the whole chain is intact. An entry is wrong if it is missing, has the wrong
 * `index`, links to a `prevHash` other than its predecessor's `hash`, or its `hash` does not
 * match its own fields.
 *
 * Editing entry i changes its recomputed hash, so i is reported. An attacker who also fixes
 * `hash` at i is caught at i + 1, whose `prevHash` no longer matches. Dropping entries from
 * the end leaves a valid shorter chain: compare `headHash()` with a copy kept elsewhere.
 */
export function verifyChain(store: JournalStore): number | null {
  let expectedPrev = GENESIS_HASH;
  const n = store.count();
  for (let i = 0; i < n; i++) {
    const entry = store.get(i);
    if (entry === undefined) return i;
    if (entry.index !== i) return i;
    if (entry.prevHash !== expectedPrev) return i;
    if (entry.hash !== computeEntryHash(entry)) return i;
    expectedPrev = entry.hash;
  }
  return null;
}
