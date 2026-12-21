import type { AtkResult, AtkTransport } from "./atk-transport.ts";
import type { QueuedReceipt } from "./sqlite-offline-queue.ts";

/** What the worker needs from the queue; `SqliteOfflineQueue` provides it. */
export interface RetryQueue {
  /** Pending entries, oldest first. */
  pending(): QueuedReceipt[];
  markSent(id: string): boolean;
  markRejected(id: string, reason: string): boolean;
}

export interface RetryWorkerOptions {
  queue: RetryQueue;
  transport: AtkTransport;
  /** First wait after the transport was unavailable. Default 1 s. */
  initialBackoffMs?: number;
  /** The wait doubles after each further unavailable answer, up to this. Default 5 min. */
  maxBackoffMs?: number;
  /** With nothing pending the worker looks again this often, besides `kick()`. Default 30 s. */
  idleMs?: number;
  /** How long one submission may take before the worker counts it as unavailable and moves on. Default 15 s. */
  attemptTimeoutMs?: number;
  onSent?: (entry: QueuedReceipt) => void;
  onRejected?: (entry: QueuedReceipt, reason: string) => void;
  /** Progress lines (never the coupon). */
  log?: (line: string) => void;
}

/**
 * Sends queued receipts to ATK when the transport answers. It works through one loop, oldest first, one submission at a
 * time, so the same entry is never in flight twice, and a `stop()` followed by `start()` waits for the old loop to finish.
 *
 * - `accepted`: the entry is marked sent and the next one goes at once.
 * - `rejected`: ATK refuses it for good, so it is marked rejected (kept, with the reason; `onRejected` hears of it) and the next one goes.
 * - `unavailable` (or a throw, or no answer within the attempt timeout): the pass ends and the worker waits, doubling the wait up to the maximum, then starts again from the oldest.
 *
 * Nothing that goes wrong in a pass ends the loop: a queue or callback that throws is logged and treated as `unavailable`.
 * A submission that times out may still reach ATK; its late answer is ignored and the entry is sent again (at-least-once).
 *
 * It is not started by anything yet: the station has no real transport until ATK TEST is available.
 */
export class RetryWorker {
  readonly #queue: RetryQueue;
  readonly #transport: AtkTransport;
  readonly #initialBackoffMs: number;
  readonly #maxBackoffMs: number;
  readonly #idleMs: number;
  readonly #attemptTimeoutMs: number;
  readonly #onSent: RetryWorkerOptions["onSent"];
  readonly #onRejected: RetryWorkerOptions["onRejected"];
  readonly #log: (line: string) => void;
  #stopped = true;
  /** Bumped by `start()` and `stop()`: a loop that outlives its own generation ends, so stop() then start() never leaves two. */
  #generation = 0;
  #loop: Promise<void> = Promise.resolve();
  #wake: (() => void) | undefined;
  #waitingForWork = false;
  #kicked = false;

  constructor(options: RetryWorkerOptions) {
    this.#queue = options.queue;
    this.#transport = options.transport;
    this.#initialBackoffMs = options.initialBackoffMs ?? 1_000;
    this.#maxBackoffMs = options.maxBackoffMs ?? 5 * 60_000;
    this.#idleMs = options.idleMs ?? 30_000;
    this.#attemptTimeoutMs = options.attemptTimeoutMs ?? 15_000;
    if (
      !(this.#initialBackoffMs > 0) ||
      this.#maxBackoffMs < this.#initialBackoffMs ||
      !(this.#idleMs > 0) ||
      !(this.#attemptTimeoutMs > 0)
    ) {
      throw new RangeError("backoff, idle and attempt times must be positive, and the maximum at least the initial wait");
    }
    this.#onSent = options.onSent;
    this.#onRejected = options.onRejected;
    this.#log = options.log ?? (() => undefined);
  }

  get running(): boolean {
    return !this.#stopped;
  }

  /** Starts the loop. Does nothing if it is running. */
  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    const generation = ++this.#generation;
    this.#loop = this.#loop.then(() => this.#run(generation));
  }

  /** Stops the loop and resolves once it has ended, including a submission that was in flight (its answer is still recorded), but never longer than the attempt timeout for a hung one. */
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#generation += 1;
    this.#wake?.();
    await this.#loop;
  }

  /** Something was queued: look now instead of at the next idle check. Does not cut a backoff wait short. */
  kick(): void {
    this.#kicked = true;
    if (this.#waitingForWork) this.#wake?.();
  }

  async #run(generation: number): Promise<void> {
    const alive = (): boolean => !this.#stopped && generation === this.#generation;
    let backoff = this.#initialBackoffMs;
    while (alive()) {
      this.#kicked = false;
      let outcome: "drained" | "unavailable";
      try {
        outcome = await this.#pass(alive);
      } catch (error) {
        // A throwing queue or callback must not end the loop: a rejected `#loop` would block start() and make stop() throw.
        this.#log(`retry pass failed (${error instanceof Error ? error.message : String(error)}); queued receipts wait`);
        outcome = "unavailable";
      }
      if (!alive()) return;
      if (outcome === "unavailable") {
        await this.#sleep(backoff, false);
        backoff = Math.min(backoff * 2, this.#maxBackoffMs);
      } else {
        backoff = this.#initialBackoffMs;
        if (!this.#kicked) await this.#sleep(this.#idleMs, true);
      }
    }
  }

  /** One walk through the pending entries, oldest first. */
  async #pass(alive: () => boolean): Promise<"drained" | "unavailable"> {
    for (const entry of this.#queue.pending()) {
      if (!alive()) return "drained";
      let result: AtkResult;
      try {
        result = await this.#submit(entry);
      } catch (error) {
        result = { status: "unavailable", reason: error instanceof Error ? error.message : String(error) };
      }
      switch (result.status) {
        case "accepted":
          this.#queue.markSent(entry.id);
          this.#onSent?.(entry);
          break;
        case "rejected":
          this.#queue.markRejected(entry.id, result.reason);
          this.#log(`ATK rejected queued receipt ${entry.id}: ${result.reason}`);
          this.#onRejected?.(entry, result.reason);
          break;
        case "unavailable":
          this.#log(`ATK unavailable (${result.reason}); queued receipts wait`);
          return "unavailable";
      }
    }
    return "drained";
  }

  /** One submission, abandoned as `unavailable` if the transport does not settle within the attempt timeout. */
  async #submit(entry: QueuedReceipt): Promise<AtkResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<AtkResult>((resolve) => {
      timer = setTimeout(
        () => resolve({ status: "unavailable", reason: `no answer within ${this.#attemptTimeoutMs} ms` }),
        this.#attemptTimeoutMs,
      );
    });
    try {
      return await Promise.race([this.#transport.submit(entry.coupon), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  #sleep(ms: number, forWork: boolean): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.#wake = undefined;
        this.#waitingForWork = false;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.#wake = done;
      this.#waitingForWork = forWork;
    });
  }
}
