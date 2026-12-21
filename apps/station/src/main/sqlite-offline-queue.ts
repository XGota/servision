import type { DatabaseSync, StatementSync } from "node:sqlite";
import { assertSafeInt } from "@servision/domain";
import { DUE_SOON_WINDOW_MS, OFFLINE_DEADLINE_MS, type Clock, type DueEntry, type OfflineEntry, type SignedCoupon } from "@servision/fiscal";

/**
 * The fiscal offline queue on SQLite: receipts issued while ATK was unreachable, which must reach ATK within 48 h
 * (ATK's rule). It lives in the same database file as the journal (pass `SqliteJournalStore.database`),
 * so a restart loses nothing and `dueSoon` still knows each entry's deadline.
 *
 * An entry is the signed coupon plus the shape of `@servision/fiscal`'s `OfflineEntry` (id, issuedAtMs, deadlineMs;
 * the deadline is issue time + 48 h, as `OfflineQueue` computes it). Rows are never deleted: `markSent` and `markRejected`
 * stamp them, and only unresolved rows are pending. The queue does not own the handle; whoever opened it closes it.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS offline_queue (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  id              TEXT    NOT NULL UNIQUE,
  issued_at       INTEGER NOT NULL,
  deadline_at     INTEGER NOT NULL,
  base64_proto    TEXT    NOT NULL,
  signature_b64   TEXT    NOT NULL,
  sent_at         INTEGER,
  rejected_at     INTEGER,
  rejected_reason TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS offline_queue_pending ON offline_queue (issued_at, seq) WHERE sent_at IS NULL AND rejected_at IS NULL;
CREATE TRIGGER IF NOT EXISTS offline_queue_no_delete BEFORE DELETE ON offline_queue
BEGIN SELECT RAISE(ABORT, 'the offline queue keeps its rows'); END;
`;

/** A queued receipt: the `OfflineEntry` fields and the signed coupon to send. */
export interface QueuedReceipt extends OfflineEntry {
  readonly coupon: SignedCoupon;
}

interface Row {
  id: string;
  issued_at: number;
  deadline_at: number;
  base64_proto: string;
  signature_b64: string;
}

const COLUMNS = "id, issued_at, deadline_at, base64_proto, signature_b64";
const PENDING = "sent_at IS NULL AND rejected_at IS NULL";

export class SqliteOfflineQueue {
  readonly #db: DatabaseSync;
  readonly #clock: Clock;
  readonly #insert: StatementSync;
  readonly #pending: StatementSync;
  readonly #size: StatementSync;
  readonly #oldest: StatementSync;
  readonly #sent: StatementSync;
  readonly #rejected: StatementSync;

  /** `clock` stamps `sent_at` and `rejected_at`; the issue time comes from the caller. */
  constructor(db: DatabaseSync, clock: Clock) {
    this.#db = db;
    this.#clock = clock;
    db.exec(SCHEMA);
    this.#insert = db.prepare(
      "INSERT INTO offline_queue (id, issued_at, deadline_at, base64_proto, signature_b64) VALUES (?, ?, ?, ?, ?)",
    );
    this.#pending = db.prepare(`SELECT ${COLUMNS} FROM offline_queue WHERE ${PENDING} ORDER BY issued_at, seq`);
    this.#size = db.prepare(`SELECT COUNT(*) AS n FROM offline_queue WHERE ${PENDING}`);
    this.#oldest = db.prepare(`SELECT ${COLUMNS} FROM offline_queue WHERE ${PENDING} ORDER BY issued_at, seq LIMIT 1`);
    this.#sent = db.prepare(`UPDATE offline_queue SET sent_at = ? WHERE id = ? AND ${PENDING}`);
    this.#rejected = db.prepare(`UPDATE offline_queue SET rejected_at = ?, rejected_reason = ? WHERE id = ? AND ${PENDING}`);
  }

  /** Appends a receipt. Throws `RangeError` for an empty or already used id (sent entries keep theirs). */
  enqueue(id: string, issuedAtMs: number, coupon: SignedCoupon): QueuedReceipt {
    assertSafeInt(issuedAtMs, "issuedAtMs");
    if (id === "") throw new RangeError("id must not be empty");
    const deadlineMs = issuedAtMs + OFFLINE_DEADLINE_MS;
    try {
      this.#insert.run(id, issuedAtMs, deadlineMs, coupon.base64Proto, coupon.signatureB64);
    } catch (error) {
      if (error instanceof Error && /UNIQUE/i.test(error.message)) throw new RangeError(`offline entry ${id} is already queued`);
      throw error;
    }
    return { id, issuedAtMs, deadlineMs, coupon: { base64Proto: coupon.base64Proto, signatureB64: coupon.signatureB64 } };
  }

  /** ATK accepted the entry. Returns false if it was not pending. */
  markSent(id: string): boolean {
    return Number(this.#sent.run(this.#clock(), id).changes) === 1;
  }

  /** ATK refused the entry for good: it leaves the queue, with the reason kept in the row. Returns false if it was not pending. */
  markRejected(id: string, reason: string): boolean {
    return Number(this.#rejected.run(this.#clock(), reason, id).changes) === 1;
  }

  /** Pending entries, oldest issued first (the order to send them in). */
  pending(): QueuedReceipt[] {
    return (this.#pending.all() as unknown as Row[]).map(toReceipt);
  }

  size(): number {
    return (this.#size.get() as { n: number }).n;
  }

  /** The oldest pending entry (the one whose deadline comes first), or undefined when nothing is pending. */
  oldest(): QueuedReceipt | undefined {
    const row = this.#oldest.get() as Row | undefined;
    return row === undefined ? undefined : toReceipt(row);
  }

  /** Pending entries within 6 h of their deadline, and overdue ones, earliest first. Same rule as `OfflineQueue.dueSoon`. */
  dueSoon(now: number): DueEntry[] {
    assertSafeInt(now, "now");
    return this.pending()
      .map((e): DueEntry => ({ id: e.id, issuedAtMs: e.issuedAtMs, deadlineMs: e.deadlineMs, msRemaining: e.deadlineMs - now, overdue: now >= e.deadlineMs }))
      .filter((e) => e.msRemaining <= DUE_SOON_WINDOW_MS);
  }
}

function toReceipt(row: Row): QueuedReceipt {
  return {
    id: row.id,
    issuedAtMs: row.issued_at,
    deadlineMs: row.deadline_at,
    coupon: { base64Proto: row.base64_proto, signatureB64: row.signature_b64 },
  };
}
