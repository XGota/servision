import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DailyReceiptCounter } from "@servision/fiscal";
import { SqliteJournalStore } from "./sqlite-journal.ts";
import { SqliteReceiptNumbering } from "./sqlite-numbering.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

// 31 Oct 2026: Europe/Belgrade is on CET (UTC+1) from 25 Oct, so local midnight is 23:00 UTC.
const at = (h: number, m = 0) => Date.UTC(2026, 9, 31, h, m);

function open(file: string, clock: () => number) {
  const store = new SqliteJournalStore(file);
  cleanups.push(() => store.close());
  return { store, numbering: new SqliteReceiptNumbering(store.database, clock) };
}

describe("SqliteReceiptNumbering", () => {
  it("counts 1, 2, 3 within a Kosovo day and persists each number", () => {
    let now = at(10);
    const { numbering } = open(":memory:", () => now);
    expect(numbering.state()).toBeNull();
    expect(numbering.next()).toEqual({ date: "2026-10-31", dailyNo: 1 });
    now += 1000;
    expect(numbering.next()).toEqual({ date: "2026-10-31", dailyNo: 2 });
    expect(numbering.state()).toEqual({ date: "2026-10-31", dailyNo: 2 });
  });

  it("does not repeat a number after a restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "servision-numbering-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "journal.sqlite");

    const first = open(file, () => at(10));
    const issued = [first.numbering.next(), first.numbering.next(), first.numbering.next()];
    first.store.close();

    const second = open(file, () => at(11));
    issued.push(second.numbering.next(), second.numbering.next());
    expect(issued.map((n) => n.dailyNo)).toEqual([1, 2, 3, 4, 5]);
    expect(new Set(issued.map((n) => `${n.date}#${n.dailyNo}`)).size).toBe(5);
  });

  it("restarts at 1 at the Belgrade midnight, not the UTC one, and across a restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "servision-numbering-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "journal.sqlite");

    let now = at(22, 59); // 23:59 in Belgrade, 31 Oct
    const first = open(file, () => now);
    expect(first.numbering.next()).toEqual({ date: "2026-10-31", dailyNo: 1 });
    expect(first.numbering.next()).toEqual({ date: "2026-10-31", dailyNo: 2 });
    first.store.close();

    now = at(23, 0); // 00:00 in Belgrade, 1 Nov (still 31 Oct in UTC)
    const second = open(file, () => now);
    expect(second.numbering.next()).toEqual({ date: "2026-11-01", dailyNo: 1 });
    expect(second.numbering.next()).toEqual({ date: "2026-11-01", dailyNo: 2 });
  });

  it("a clock that steps back across midnight keeps counting on the later date", () => {
    let now = at(23, 30); // 1 Nov in Belgrade
    const { numbering } = open(":memory:", () => now);
    expect(numbering.next()).toEqual({ date: "2026-11-01", dailyNo: 1 });
    now = at(21); // back on 31 Oct
    expect(numbering.next()).toEqual({ date: "2026-11-01", dailyNo: 2 });
  });

  it("agrees with the fiscal DailyReceiptCounter step for step", () => {
    const times = [at(8), at(9), at(22, 59), at(23, 0), at(23, 1), at(21), at(30), at(47)];
    let now = 0;
    const { numbering } = open(":memory:", () => now);
    const reference = new DailyReceiptCounter(() => now);
    for (const t of times) {
      now = t;
      expect(numbering.next()).toEqual(reference.next());
    }
  });

  it("two handles on one file never hand out the same number", () => {
    const dir = mkdtempSync(join(tmpdir(), "servision-numbering-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "journal.sqlite");
    const a = open(file, () => at(10));
    const b = open(file, () => at(10));
    const numbers = [a.numbering.next(), b.numbering.next(), a.numbering.next(), b.numbering.next()].map((n) => n.dailyNo);
    expect(numbers).toEqual([1, 2, 3, 4]);
  });

  it("when SQLite rolled the transaction back itself, the original error propagates", () => {
    const { store, numbering } = open(":memory:", () => at(10));
    store.database.exec(
      "CREATE TRIGGER receipt_counter_fail BEFORE INSERT ON receipt_counter BEGIN SELECT RAISE(ROLLBACK, 'disk is full'); END;",
    );
    expect(() => numbering.next()).toThrow(/disk is full/);
    expect(store.database.isTransaction).toBe(false);
    store.database.exec("DROP TRIGGER receipt_counter_fail");
    expect(numbering.next()).toEqual({ date: "2026-10-31", dailyNo: 1 });
  });
});
