import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DUE_SOON_WINDOW_MS, HOUR_MS, OFFLINE_DEADLINE_MS, OfflineQueue } from "@servision/fiscal";
import { SqliteJournalStore } from "./sqlite-journal.ts";
import { SqliteOfflineQueue } from "./sqlite-offline-queue.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const coupon = (n: number) => ({ base64Proto: `proto-${n}`, signatureB64: `sig-${n}` });
const T0 = Date.UTC(2026, 9, 31, 12, 0, 0);

function memory(clock = () => T0) {
  const store = new SqliteJournalStore(":memory:");
  cleanups.push(() => store.close());
  return { store, queue: new SqliteOfflineQueue(store.database, clock) };
}

describe("SqliteOfflineQueue", () => {
  it("enqueues with a 48 h deadline and lists pending entries oldest first", () => {
    const { queue } = memory();
    queue.enqueue("b", T0 + 10, coupon(2));
    const a = queue.enqueue("a", T0, coupon(1));
    queue.enqueue("c", T0 + 10, coupon(3));
    expect(a).toEqual({ id: "a", issuedAtMs: T0, deadlineMs: T0 + OFFLINE_DEADLINE_MS, coupon: coupon(1) });
    expect(queue.pending().map((e) => e.id)).toEqual(["a", "b", "c"]); // ties keep insertion order
    expect(queue.size()).toBe(3);
    expect(queue.oldest()?.id).toBe("a");
  });

  it("markSent removes an entry from the queue once, and keeps the id used", () => {
    const { queue } = memory();
    queue.enqueue("a", T0, coupon(1));
    queue.enqueue("b", T0 + 1, coupon(2));
    expect(queue.markSent("a")).toBe(true);
    expect(queue.markSent("a")).toBe(false);
    expect(queue.markSent("nope")).toBe(false);
    expect(queue.pending().map((e) => e.id)).toEqual(["b"]);
    expect(queue.oldest()?.id).toBe("b");
    expect(() => queue.enqueue("a", T0, coupon(1))).toThrow(RangeError);
  });

  it("markRejected takes an entry out of the pending list but keeps the row and the reason", () => {
    const { store, queue } = memory(() => T0 + 5);
    queue.enqueue("a", T0, coupon(1));
    expect(queue.markRejected("a", "bad coupon")).toBe(true);
    expect(queue.markRejected("a", "again")).toBe(false);
    expect(queue.markSent("a")).toBe(false);
    expect(queue.size()).toBe(0);
    expect(store.database.prepare("SELECT rejected_at, rejected_reason FROM offline_queue").get()).toEqual({ rejected_at: T0 + 5, rejected_reason: "bad coupon" });
  });

  it("rejects an empty id, a duplicate id and an unsafe time", () => {
    const { queue } = memory();
    expect(() => queue.enqueue("", T0, coupon(1))).toThrow(RangeError);
    queue.enqueue("a", T0, coupon(1));
    expect(() => queue.enqueue("a", T0, coupon(1))).toThrow(/already queued/);
    expect(() => queue.enqueue("b", 1.5, coupon(1))).toThrow();
    expect(queue.size()).toBe(1);
  });

  it("the database refuses to delete rows", () => {
    const { store, queue } = memory();
    queue.enqueue("a", T0, coupon(1));
    expect(() => store.database.exec("DELETE FROM offline_queue")).toThrow(/keeps its rows/);
  });

  it("dueSoon follows the fiscal OfflineQueue's rule: inside 6 h of the deadline, overdue included", () => {
    const { queue } = memory();
    const reference = new OfflineQueue();
    const issued = [0, 10 * HOUR_MS, 41 * HOUR_MS, 42 * HOUR_MS, 47 * HOUR_MS];
    issued.forEach((offset, i) => {
      queue.enqueue(`e${i}`, T0 + offset, coupon(i));
      reference.enqueue(`e${i}`, T0 + offset);
    });
    for (const now of [T0 + 5 * HOUR_MS, T0 + OFFLINE_DEADLINE_MS - DUE_SOON_WINDOW_MS, T0 + OFFLINE_DEADLINE_MS, T0 + 53 * HOUR_MS, T0 + 60 * HOUR_MS]) {
      expect(queue.dueSoon(now)).toEqual(reference.dueSoon(now));
    }
    expect(queue.dueSoon(T0 + 5 * HOUR_MS)).toEqual([]);
    // At 53 h: e0 is 5 h overdue, e1 (deadline 58 h) has 5 h left, e2 (89 h) is far off.
    expect(queue.dueSoon(T0 + 53 * HOUR_MS).map((e) => [e.id, e.overdue])).toEqual([["e0", true], ["e1", false]]);
  });

  it("sent entries are no longer due", () => {
    const { queue } = memory();
    queue.enqueue("a", T0, coupon(1));
    queue.markSent("a");
    expect(queue.dueSoon(T0 + 100 * HOUR_MS)).toEqual([]);
  });

  it("survives a restart: same coupon, issue time, deadline and dueSoon; sent stays sent", () => {
    const dir = mkdtempSync(join(tmpdir(), "servision-queue-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "journal.sqlite");

    const first = new SqliteJournalStore(file);
    const q1 = new SqliteOfflineQueue(first.database, () => T0);
    q1.enqueue("a", T0, coupon(1));
    q1.enqueue("b", T0 + HOUR_MS, coupon(2));
    q1.markSent("a");
    first.close();

    const second = new SqliteJournalStore(file);
    cleanups.push(() => second.close());
    const q2 = new SqliteOfflineQueue(second.database, () => T0);
    expect(q2.pending()).toEqual([{ id: "b", issuedAtMs: T0 + HOUR_MS, deadlineMs: T0 + HOUR_MS + OFFLINE_DEADLINE_MS, coupon: coupon(2) }]);
    expect(q2.size()).toBe(1);
    const now = T0 + HOUR_MS + OFFLINE_DEADLINE_MS - 2 * HOUR_MS;
    expect(q2.dueSoon(now).map((e) => [e.id, e.msRemaining, e.overdue])).toEqual([["b", 2 * HOUR_MS, false]]);
    expect(() => q2.enqueue("a", T0, coupon(1))).toThrow(RangeError);
    expect(second.count()).toBe(0); // the journal tables are untouched
  });
});
