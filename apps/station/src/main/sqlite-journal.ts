import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { JournalEntry, JournalStore } from "@servision/fiscal";

/**
 * The fiscal journal on SQLite (node:sqlite, built into Electron's Node, so nothing to rebuild
 * per platform). Implements `JournalStore`: synchronous, append-only.
 *
 * Append-only is enforced twice: `append` accepts only `index === count()`, and triggers make
 * the database itself refuse UPDATE and DELETE. The triggers do not stop someone who edits the
 * file with their own SQLite; `verifyChain` and an anchored head hash do (docs/adr/0005-fiscal-module-isolation.md).
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal (
  idx       INTEGER PRIMARY KEY,
  at        INTEGER NOT NULL,
  payload   TEXT    NOT NULL,
  prev_hash TEXT    NOT NULL,
  hash      TEXT    NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS journal_no_update BEFORE UPDATE ON journal
BEGIN SELECT RAISE(ABORT, 'the journal is append-only'); END;
CREATE TRIGGER IF NOT EXISTS journal_no_delete BEFORE DELETE ON journal
BEGIN SELECT RAISE(ABORT, 'the journal is append-only'); END;
`;

interface Row {
  idx: number;
  at: number;
  payload: string;
  prev_hash: string;
  hash: string;
}

export class SqliteJournalStore implements JournalStore {
  readonly #db: DatabaseSync;
  readonly #count: StatementSync;
  readonly #get: StatementSync;
  readonly #insert: StatementSync;

  /**
   * `path` is a file, or ":memory:". The file and its schema are created if missing. If anything
   * fails after the file was opened (a file that is not a database, a PRAGMA or schema error), the
   * handle is closed before the error propagates, so a failed start does not keep the file open.
   */
  constructor(path: string) {
    const db = new DatabaseSync(path);
    try {
      // WAL keeps readers off the writer; FULL syncs on every commit, which a fiscal journal wants.
      db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
      db.exec(SCHEMA);
      this.#count = db.prepare("SELECT COUNT(*) AS n FROM journal");
      this.#get = db.prepare("SELECT idx, at, payload, prev_hash, hash FROM journal WHERE idx = ?");
      this.#insert = db.prepare("INSERT INTO journal (idx, at, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?)");
    } catch (error) {
      db.close();
      throw error;
    }
    this.#db = db;
  }

  count(): number {
    return (this.#count.get() as { n: number }).n;
  }

  get(index: number): JournalEntry | undefined {
    if (!Number.isInteger(index) || index < 0) return undefined;
    const row = this.#get.get(index) as Row | undefined;
    return row === undefined
      ? undefined
      : Object.freeze({ index: row.idx, at: row.at, payload: row.payload, prevHash: row.prev_hash, hash: row.hash });
  }

  append(entry: JournalEntry): void {
    // BEGIN IMMEDIATE takes the write lock before counting, so the check and the insert are one step.
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const expected = this.count();
      if (entry.index !== expected) {
        throw new RangeError(`journal append out of order: expected index ${expected}, got ${entry.index}`);
      }
      this.#insert.run(entry.index, entry.at, entry.payload, entry.prevHash, entry.hash);
      this.#db.exec("COMMIT");
    } catch (error) {
      // SQLite may already have rolled back by itself (RAISE(ROLLBACK), a full disk); a second ROLLBACK would hide `error`.
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Safe to call twice. */
  close(): void {
    if (this.#db.isOpen) this.#db.close();
  }

  /** The handle, for tests that tamper with the file the way an attacker with SQLite would. */
  get database(): DatabaseSync {
    return this.#db;
  }
}
