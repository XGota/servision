import { describe, expect, it } from "vitest";
import { DUE_SOON_WINDOW_MS, HOUR_MS, OFFLINE_DEADLINE_MS, OfflineQueue } from "./offline-queue.ts";

const T0 = Date.UTC(2026, 9, 28, 12, 0, 0);

describe("offline queue", () => {
  it("sets the deadline to issue time + 48 h", () => {
    expect(OFFLINE_DEADLINE_MS).toBe(48 * HOUR_MS);
    const entry = new OfflineQueue().enqueue("r1", T0);
    expect(entry.deadlineMs).toBe(T0 + 48 * HOUR_MS);
    expect(entry.issuedAtMs).toBe(T0);
  });

  it("dueSoon is empty while every entry is more than 6 h from its deadline", () => {
    const q = new OfflineQueue();
    q.enqueue("r1", T0);
    expect(DUE_SOON_WINDOW_MS).toBe(6 * HOUR_MS);
    expect(q.dueSoon(T0)).toEqual([]);
    expect(q.dueSoon(T0 + 42 * HOUR_MS - 1)).toEqual([]);
  });

  it("dueSoon starts at exactly 6 h before the deadline", () => {
    const q = new OfflineQueue();
    q.enqueue("r1", T0);
    const due = q.dueSoon(T0 + 42 * HOUR_MS);
    expect(due.map((d) => d.id)).toEqual(["r1"]);
    expect(due[0]?.msRemaining).toBe(6 * HOUR_MS);
    expect(due[0]?.overdue).toBe(false);
  });

  it("dueSoon includes overdue entries and flags them", () => {
    const q = new OfflineQueue();
    q.enqueue("r1", T0);
    expect(q.dueSoon(T0 + 48 * HOUR_MS - 1)[0]?.overdue).toBe(false);
    const at = q.dueSoon(T0 + 48 * HOUR_MS);
    expect(at[0]?.overdue).toBe(true);
    expect(at[0]?.msRemaining).toBe(0);
    const late = q.dueSoon(T0 + 50 * HOUR_MS);
    expect(late[0]?.overdue).toBe(true);
    expect(late[0]?.msRemaining).toBe(-2 * HOUR_MS);
  });

  it("lists only the entries that are due, earliest deadline first", () => {
    const q = new OfflineQueue();
    q.enqueue("late", T0 + 10 * HOUR_MS);
    q.enqueue("early", T0);
    q.enqueue("mid", T0 + 3 * HOUR_MS);
    expect(q.pending().map((e) => e.id)).toEqual(["early", "mid", "late"]);
    // now = T0 + 46 h: early has 2 h left, mid 5 h, late 12 h.
    expect(q.dueSoon(T0 + 46 * HOUR_MS).map((d) => d.id)).toEqual(["early", "mid"]);
  });

  it("markSent removes an entry from the queue and from dueSoon", () => {
    const q = new OfflineQueue();
    q.enqueue("r1", T0);
    expect(q.markSent("r1")).toBe(true);
    expect(q.markSent("r1")).toBe(false);
    expect(q.dueSoon(T0 + 100 * HOUR_MS)).toEqual([]);
    expect(q.pending()).toEqual([]);
  });

  it("rejects a duplicate or empty id and a non-integer time", () => {
    const q = new OfflineQueue();
    q.enqueue("r1", T0);
    expect(() => q.enqueue("r1", T0)).toThrow(RangeError);
    expect(() => q.enqueue("", T0)).toThrow(RangeError);
    expect(() => q.enqueue("r2", 1.5)).toThrow(RangeError);
  });
});
