import { afterEach, describe, expect, it } from "vitest";
import { FakeAtkTransport } from "./atk-transport.ts";
import { RetryWorker, type RetryWorkerOptions } from "./retry-worker.ts";
import { SqliteJournalStore } from "./sqlite-journal.ts";
import { SqliteOfflineQueue } from "./sqlite-offline-queue.ts";

const T0 = Date.UTC(2026, 9, 31, 12, 0, 0);
const coupon = (n: number) => ({ base64Proto: `proto-${n}`, signatureB64: `sig-${n}` });

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function until(condition: () => boolean, what: string, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(transport: FakeAtkTransport, options: Partial<RetryWorkerOptions> = {}, entries = 3) {
  const store = new SqliteJournalStore(":memory:");
  const queue = new SqliteOfflineQueue(store.database, () => T0);
  // Enqueued out of order on purpose: the worker must go by issue time, not insertion.
  for (const n of [2, 1, 3, 4, 5].filter((n) => n <= entries + 2).slice(0, entries)) queue.enqueue(`r${n}`, T0 + n * 1000, coupon(n));
  const worker = new RetryWorker({ queue, transport, initialBackoffMs: 5, maxBackoffMs: 20, idleMs: 10, ...options });
  cleanups.push(async () => {
    await worker.stop();
    store.close();
  });
  return { store, queue, worker };
}

describe("RetryWorker", () => {
  it("sends queued entries oldest first and marks them sent", async () => {
    const atk = new FakeAtkTransport();
    const sent: string[] = [];
    const { queue, worker } = setup(atk, { onSent: (e) => sent.push(e.id) });
    worker.start();
    await until(() => queue.size() === 0, "the queue to drain");
    expect(atk.received.map((c) => c.base64Proto)).toEqual(["proto-1", "proto-2", "proto-3"]);
    expect(sent).toEqual(["r1", "r2", "r3"]);
  });

  it("while the transport is unavailable it keeps entries and backs off; when it returns, everything goes in order", async () => {
    const atk = new FakeAtkTransport({ mode: "offline" });
    const { queue, worker } = setup(atk, { initialBackoffMs: 20, maxBackoffMs: 80 });
    const stamps: number[] = [];
    const original = atk.submit.bind(atk);
    atk.submit = (c) => {
      stamps.push(Date.now());
      return original(c);
    };
    worker.start();
    await until(() => stamps.length >= 4, "four attempts");
    expect(queue.size()).toBe(3);
    // One entry per pass while unavailable (the pass ends at the first unavailable answer), with growing gaps.
    const gaps = stamps.slice(1).map((t, i) => t - stamps[i]!);
    expect(gaps[1]!).toBeGreaterThan(gaps[0]! - 5);
    expect(gaps[2]!).toBeGreaterThan(gaps[0]!);
    expect(atk.received.every((c) => c.base64Proto === "proto-1")).toBe(true);

    atk.submit = original;
    atk.mode = "accept";
    await until(() => queue.size() === 0, "the queue to drain after recovery", 3_000);
    expect(atk.accepted.map((c) => c.base64Proto)).toEqual(["proto-1", "proto-2", "proto-3"]);
  });

  it("a timeout counts as unavailable: nothing is marked sent", async () => {
    const atk = new FakeAtkTransport({ mode: "timeout" });
    const { queue, worker } = setup(atk);
    worker.start();
    await until(() => atk.received.length >= 2, "two attempts");
    await worker.stop();
    expect(queue.size()).toBe(3);
  });

  it("a transport that throws is treated as unavailable and the worker survives", async () => {
    let calls = 0;
    const atk = new FakeAtkTransport();
    atk.submit = async (c) => {
      calls += 1;
      if (calls <= 2) throw new Error("socket hang up");
      return { status: "accepted" };
    };
    const { queue, worker } = setup(atk, {}, 1);
    worker.start();
    await until(() => queue.size() === 0, "the queue to drain");
    expect(calls).toBe(3);
  });

  it("a rejected entry is parked with its reason and the next entry still goes", async () => {
    const atk = new FakeAtkTransport();
    const real = atk.submit.bind(atk);
    atk.submit = async (c) => (c.base64Proto === "proto-2" ? { status: "rejected", reason: "bad total" } : real(c));
    const rejected: Array<[string, string]> = [];
    const { store, queue, worker } = setup(atk, { onRejected: (e, reason) => rejected.push([e.id, reason]) });
    worker.start();
    await until(() => queue.size() === 0, "the queue to drain");
    expect(rejected).toEqual([["r2", "bad total"]]);
    expect(atk.accepted.map((c) => c.base64Proto)).toEqual(["proto-1", "proto-3"]);
    expect(store.database.prepare("SELECT id FROM offline_queue WHERE rejected_at IS NOT NULL").all()).toEqual([{ id: "r2" }]);
  });

  it("never has two submissions in flight, and never sends an entry twice, even with kicks while one is open", async () => {
    let release!: () => void;
    let gate = new Promise<void>((r) => (release = r));
    const atk = new FakeAtkTransport({ beforeAnswer: () => gate });
    const { queue, worker } = setup(atk);
    worker.start();
    worker.start(); // a second start is a no-op
    await until(() => atk.received.length === 1, "the first submission");
    worker.kick();
    worker.kick();
    await pause(30);
    expect(atk.received).toHaveLength(1);
    expect(atk.maxInFlight).toBe(1);
    gate = Promise.resolve();
    release();
    await until(() => queue.size() === 0, "the queue to drain");
    expect(atk.received.map((c) => c.base64Proto)).toEqual(["proto-1", "proto-2", "proto-3"]);
    expect(atk.maxInFlight).toBe(1);
  });

  it("stop() then start() while a submission is open waits for it instead of resending the entry", async () => {
    let release!: () => void;
    let gate = new Promise<void>((r) => (release = r));
    const atk = new FakeAtkTransport({ beforeAnswer: () => gate });
    const { queue, worker } = setup(atk, {}, 2);
    worker.start();
    await until(() => atk.received.length === 1, "the first submission");
    const stopping = worker.stop();
    worker.start();
    await pause(30);
    expect(atk.received).toHaveLength(1); // still the one open request
    gate = Promise.resolve();
    release();
    await stopping;
    await until(() => queue.size() === 0, "the queue to drain");
    expect(atk.received.map((c) => c.base64Proto)).toEqual(["proto-1", "proto-2"]);
    expect(atk.maxInFlight).toBe(1);
  });

  it("stop() ends the loop: nothing is submitted afterwards, and the answer in flight is still recorded", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const atk = new FakeAtkTransport({ beforeAnswer: () => gate });
    const { queue, worker } = setup(atk);
    worker.start();
    await until(() => atk.received.length === 1, "the first submission");
    const stopping = worker.stop();
    expect(worker.running).toBe(false);
    release();
    await stopping;
    expect(queue.size()).toBe(2); // the first was accepted and marked sent, the rest left alone
    await pause(40);
    expect(atk.received).toHaveLength(1);
  });

  it("stop() during a backoff wait returns promptly and nothing more is sent", async () => {
    const atk = new FakeAtkTransport({ mode: "offline" });
    const { worker } = setup(atk, { initialBackoffMs: 10_000, maxBackoffMs: 10_000 });
    worker.start();
    await until(() => atk.received.length === 1, "the first attempt");
    const began = Date.now();
    await worker.stop();
    expect(Date.now() - began).toBeLessThan(500);
    expect(atk.received).toHaveLength(1);
  });

  it("an entry queued while idle is picked up by kick(), and without one at the next idle check", async () => {
    const atk = new FakeAtkTransport();
    const { queue, worker } = setup(atk, { idleMs: 10_000 }, 0);
    worker.start();
    await pause(20);
    queue.enqueue("late", T0 + 9_000, coupon(9));
    worker.kick();
    await until(() => queue.size() === 0, "kick to wake the worker");
    expect(atk.received.map((c) => c.base64Proto)).toEqual(["proto-9"]);
  });

  it("picks up entries by polling when nobody kicks", async () => {
    const atk = new FakeAtkTransport();
    const { queue, worker } = setup(atk, { idleMs: 10 }, 0);
    worker.start();
    queue.enqueue("late", T0 + 9_000, coupon(9));
    await until(() => queue.size() === 0, "the idle poll");
  });

  it("recovers when onSent throws once: the loop keeps running and the entry is not sent again", async () => {
    const atk = new FakeAtkTransport();
    const sent: string[] = [];
    const lines: string[] = [];
    let thrown = false;
    const { queue, worker } = setup(atk, {
      log: (l) => lines.push(l),
      onSent: (e) => {
        if (!thrown) {
          thrown = true;
          throw new Error("callback broke");
        }
        sent.push(e.id);
      },
    });
    worker.start();
    await until(() => queue.size() === 0, "the queue to drain");
    expect(sent).toEqual(["r2", "r3"]); // r1's callback threw, but markSent had already run
    expect(atk.received.map((c) => c.base64Proto)).toEqual(["proto-1", "proto-2", "proto-3"]);
    expect(lines.some((l) => l.includes("callback broke"))).toBe(true);
    expect(worker.running).toBe(true);
    await worker.stop();
  });

  it("recovers when markSent throws once: the worker keeps running and start() still works after stop()", async () => {
    const atk = new FakeAtkTransport();
    const { queue, worker } = setup(atk, {}, 2);
    const real = queue.markSent.bind(queue);
    let thrown = false;
    queue.markSent = (id) => {
      if (!thrown) {
        thrown = true;
        throw new Error("database is locked");
      }
      return real(id);
    };
    worker.start();
    await until(() => queue.size() === 0, "the queue to drain");
    // The entry whose mark failed was sent again (at-least-once) and then marked.
    expect(atk.received.map((c) => c.base64Proto)).toEqual(["proto-1", "proto-1", "proto-2"]);
    await worker.stop();
    queue.enqueue("late", T0 + 9_000, coupon(9));
    worker.start();
    await until(() => queue.size() === 0, "the restarted worker to drain");
  });

  it("recovers when pending() throws once", async () => {
    const atk = new FakeAtkTransport();
    const { queue, worker } = setup(atk, {}, 1);
    const real = queue.pending.bind(queue);
    let thrown = false;
    queue.pending = () => {
      if (!thrown) {
        thrown = true;
        throw new Error("disk I/O error");
      }
      return real();
    };
    worker.start();
    await until(() => queue.size() === 0, "the queue to drain");
  });

  it("stop() resolves after a failed pass, and a later start() runs again", async () => {
    const atk = new FakeAtkTransport();
    const { queue, worker } = setup(atk, { initialBackoffMs: 5_000, maxBackoffMs: 5_000 }, 1);
    let failures = 0;
    const real = queue.markSent.bind(queue);
    queue.markSent = (id) => {
      failures += 1;
      if (failures === 1) throw new Error("database is locked");
      return real(id);
    };
    worker.start();
    await until(() => failures === 1, "the failing pass");
    await expect(worker.stop()).resolves.toBeUndefined();
    worker.start();
    await until(() => queue.size() === 0, "the restarted worker to drain");
  });

  it("a transport that never settles counts as unavailable after the attempt timeout, and the worker tries again", async () => {
    const atk = new FakeAtkTransport();
    let calls = 0;
    atk.submit = (c) => {
      calls += 1;
      if (calls <= 2) return new Promise(() => undefined);
      return Promise.resolve({ status: "accepted" });
    };
    const { queue, worker } = setup(atk, { attemptTimeoutMs: 20 }, 1);
    worker.start();
    await until(() => queue.size() === 0, "the queue to drain after the hangs");
    expect(calls).toBe(3);
  });

  it("stop() does not wait for a hung send beyond the attempt timeout", async () => {
    const atk = new FakeAtkTransport();
    let calls = 0;
    atk.submit = () => {
      calls += 1;
      return new Promise(() => undefined);
    };
    const { queue, worker } = setup(atk, { attemptTimeoutMs: 50 });
    worker.start();
    await until(() => calls === 1, "the hung submission");
    const began = Date.now();
    await worker.stop();
    expect(Date.now() - began).toBeLessThan(1_000);
    expect(queue.size()).toBe(3);
    await pause(40);
    expect(calls).toBe(1);
  });

  it("refuses nonsensical timings", () => {
    const store = new SqliteJournalStore(":memory:");
    cleanups.push(() => store.close());
    const queue = new SqliteOfflineQueue(store.database, () => T0);
    const transport = new FakeAtkTransport();
    expect(() => new RetryWorker({ queue, transport, initialBackoffMs: 0 })).toThrow(RangeError);
    expect(() => new RetryWorker({ queue, transport, initialBackoffMs: 100, maxBackoffMs: 10 })).toThrow(RangeError);
    expect(() => new RetryWorker({ queue, transport, attemptTimeoutMs: 0 })).toThrow(RangeError);
  });
});
