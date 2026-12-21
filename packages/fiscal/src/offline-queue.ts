import { assertSafeInt } from "@servision/domain";

export const HOUR_MS = 3_600_000;

/** Receipts issued offline must reach ATK within 48 h (AI 44.2-44.3). */
export const OFFLINE_DEADLINE_MS = 48 * HOUR_MS;

/** `dueSoon` starts reporting an entry this long before its deadline. */
export const DUE_SOON_WINDOW_MS = 6 * HOUR_MS;

export interface OfflineEntry {
  /** Unique id of the queued receipt (for example the journal index or coupon id). */
  readonly id: string;
  /** When the receipt was issued, epoch ms. */
  readonly issuedAtMs: number;
  /** issuedAtMs + 48 h. */
  readonly deadlineMs: number;
}

export interface DueEntry extends OfflineEntry {
  /** deadlineMs - now. Zero or negative once overdue. */
  readonly msRemaining: number;
  /** True when now >= deadlineMs. */
  readonly overdue: boolean;
}

/**
 * Receipts issued offline and not yet accepted by ATK. In memory only; the station persists
 * them in its journal/SQLite later.
 *
 * Deadline = issue time + 48 h, as specified for this task. The rule itself counts from the
 * start of the outage (AI 44.2), which is never later than the issue time, so for a receipt
 * issued mid-outage this deadline is later than ATK's. If that matters, enqueue with the
 * outage start as `issuedAtMs`.
 */
export class OfflineQueue {
  readonly #entries = new Map<string, OfflineEntry>();

  enqueue(id: string, issuedAtMs: number): OfflineEntry {
    assertSafeInt(issuedAtMs, "issuedAtMs");
    if (id === "") throw new RangeError("id must not be empty");
    if (this.#entries.has(id)) throw new RangeError(`offline entry ${id} is already queued`);
    const entry: OfflineEntry = { id, issuedAtMs, deadlineMs: issuedAtMs + OFFLINE_DEADLINE_MS };
    this.#entries.set(id, entry);
    return entry;
  }

  /** Removes an entry once ATK has accepted it. Returns false if it was not queued. */
  markSent(id: string): boolean {
    return this.#entries.delete(id);
  }

  /** All queued entries, earliest deadline first. */
  pending(): OfflineEntry[] {
    return [...this.#entries.values()].sort((a, b) => a.deadlineMs - b.deadlineMs || a.issuedAtMs - b.issuedAtMs);
  }

  /**
   * Entries whose deadline is within 6 h of `now`, plus overdue ones, earliest deadline
   * first. An entry exactly 6 h from its deadline is included.
   */
  dueSoon(now: number): DueEntry[] {
    assertSafeInt(now, "now");
    return this.pending()
      .map((e): DueEntry => ({ ...e, msRemaining: e.deadlineMs - now, overdue: now >= e.deadlineMs }))
      .filter((e) => e.msRemaining <= DUE_SOON_WINDOW_MS);
  }
}
