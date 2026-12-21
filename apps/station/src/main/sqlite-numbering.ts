import type { DatabaseSync } from "node:sqlite";
import { DailyReceiptCounter, type Clock, type DailyNumber } from "@servision/fiscal";

/**
 * The daily receipt number on SQLite, in the same database file as the journal. A number is written before `next()` returns
 * it, in a transaction that holds the write lock, so no number is handed out twice across restarts (or by two processes).
 * The rules are `DailyReceiptCounter`'s: 1 for the first receipt of a Kosovo calendar date (Europe/Belgrade), restarting
 * at midnight there, and a clock that steps back never returns to an earlier date.
 *
 * A number is burned when it is taken: if the receipt that was to carry it is never issued, the number is simply skipped.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS receipt_counter (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  date     TEXT    NOT NULL,
  daily_no INTEGER NOT NULL CHECK (daily_no >= 1)
) STRICT;
`;

export class SqliteReceiptNumbering {
  readonly #db: DatabaseSync;
  readonly #clock: Clock;

  constructor(db: DatabaseSync, clock: Clock) {
    this.#db = db;
    this.#clock = clock;
    db.exec(SCHEMA);
  }

  /** The next number: today's date (Kosovo) and its counter, stored before it is returned. */
  next(): DailyNumber {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const issued = new DailyReceiptCounter(this.#clock, this.state() ?? undefined).next();
      this.#db
        .prepare(
          "INSERT INTO receipt_counter (id, date, daily_no) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET date = excluded.date, daily_no = excluded.daily_no",
        )
        .run(issued.date, issued.dailyNo);
      this.#db.exec("COMMIT");
      return issued;
    } catch (error) {
      // SQLite may already have rolled back by itself (RAISE(ROLLBACK), a full disk); a second ROLLBACK would hide `error`.
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The last number issued, or null before the first. */
  state(): DailyNumber | null {
    const row = this.#db.prepare("SELECT date, daily_no FROM receipt_counter WHERE id = 1").get() as
      | { date: string; daily_no: number }
      | undefined;
    return row === undefined ? null : { date: row.date, dailyNo: row.daily_no };
  }
}
