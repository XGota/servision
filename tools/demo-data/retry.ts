import { ApiError } from "../../packages/api-client/src/index.ts";

export type Sleep = (ms: number) => Promise<void>;

export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export interface RetryOptions {
  /** Retries after the first attempt. Default 8. */
  maxRetries?: number;
  /** Added to every wait, so the retry lands after the server's window. Default 250 ms. */
  paddingMs?: number;
  /** Used when the server gave no `Retry-After`. Default 5 s. */
  fallbackSeconds?: number;
  /** No single wait is longer than this (a 5-minute lockout is 300 s). Default 330 s. */
  maxWaitSeconds?: number;
  sleep?: Sleep;
  /** Called before each wait, for progress output. */
  onWait?: (seconds: number, attempt: number) => void;
}

/**
 * The seconds to wait before trying again, or null when the outcome is not a rate limit. Understands what the
 * client throws (`ApiError` of kind `rate_limited`) and what its login and guest functions return
 * (`{ ok: false, reason: "rate_limited" | "locked" | "busy", retryAfterSeconds? }`).
 */
export function waitSecondsOf(outcome: unknown, fallbackSeconds = 5): number | null {
  if (outcome instanceof ApiError) {
    return outcome.kind === "rate_limited" ? (outcome.retryAfterSeconds ?? fallbackSeconds) : null;
  }
  if (typeof outcome === "object" && outcome !== null && "ok" in outcome && outcome.ok === false) {
    const { reason, retryAfterSeconds } = outcome as { reason?: unknown; retryAfterSeconds?: unknown };
    if (reason === "rate_limited" || reason === "locked" || reason === "busy") {
      return typeof retryAfterSeconds === "number" ? retryAfterSeconds : fallbackSeconds;
    }
  }
  return null;
}

/**
 * Runs `op` and, while it is rate limited (429, or 503 busy), waits the advertised `Retry-After` and runs it again.
 * Returns the last outcome once the retries are used up; a thrown error that is not a rate limit propagates.
 */
export async function withRateLimitRetry<T>(op: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const maxRetries = options.maxRetries ?? 8;
  const paddingMs = options.paddingMs ?? 250;
  const sleep = options.sleep ?? realSleep;
  for (let attempt = 0; ; attempt++) {
    let outcome: T;
    try {
      outcome = await op();
    } catch (error) {
      if (attempt >= maxRetries || waitSecondsOf(error, options.fallbackSeconds) === null) throw error;
      const seconds = Math.min(waitSecondsOf(error, options.fallbackSeconds)!, options.maxWaitSeconds ?? 330);
      options.onWait?.(seconds, attempt + 1);
      await sleep(seconds * 1000 + paddingMs);
      continue;
    }
    const wait = waitSecondsOf(outcome, options.fallbackSeconds);
    if (wait === null || attempt >= maxRetries) return outcome;
    const seconds = Math.min(wait, options.maxWaitSeconds ?? 330);
    options.onWait?.(seconds, attempt + 1);
    await sleep(seconds * 1000 + paddingMs);
  }
}

/**
 * The guest API allows 5 actions per QR token per minute (backend/README.md "Guest API"). This keeps our own
 * count, so the generator skips an action instead of spending a request on a 429.
 */
export class TokenWindow {
  private readonly hits = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit = 5, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  private recent(token: string, nowMs: number): number[] {
    const kept = (this.hits.get(token) ?? []).filter((at) => nowMs - at < this.windowMs);
    this.hits.set(token, kept);
    return kept;
  }

  /** How many more actions the token takes right now. */
  remaining(token: string, nowMs: number): number {
    return Math.max(0, this.limit - this.recent(token, nowMs).length);
  }

  /** Counts an attempt (the server counts failed ones too). */
  record(token: string, nowMs: number): void {
    this.recent(token, nowMs).push(nowMs);
  }
}
