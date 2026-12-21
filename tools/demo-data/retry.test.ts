import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../packages/api-client/src/index.ts";
import { TokenWindow, waitSecondsOf, withRateLimitRetry } from "./retry.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("waitSecondsOf", () => {
  it("reads Retry-After from results and thrown errors, and ignores everything else", () => {
    expect(waitSecondsOf({ ok: false, reason: "rate_limited", retryAfterSeconds: 7 })).toBe(7);
    expect(waitSecondsOf({ ok: false, reason: "locked", retryAfterSeconds: 300 })).toBe(300);
    expect(waitSecondsOf({ ok: false, reason: "busy" })).toBe(5);
    expect(waitSecondsOf({ ok: false, reason: "rate_limited" }, 2)).toBe(2);
    expect(waitSecondsOf(new ApiError("rate_limited", 429, "rate_limited", 4))).toBe(4);
    expect(waitSecondsOf(new ApiError("conflict", 409, "pin_in_use"))).toBeNull();
    expect(waitSecondsOf({ ok: false, reason: "invalid_credentials" })).toBeNull();
    expect(waitSecondsOf({ ok: true, value: 1 })).toBeNull();
    expect(waitSecondsOf(null)).toBeNull();
  });
});

describe("withRateLimitRetry", () => {
  it("does not wait when the first attempt succeeds", async () => {
    const op = vi.fn().mockResolvedValue({ ok: true });
    await expect(withRateLimitRetry(op)).resolves.toEqual({ ok: true });
    expect(op).toHaveBeenCalledTimes(1);
  });

  it("waits the advertised Retry-After before it tries again", async () => {
    const op = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: "rate_limited", retryAfterSeconds: 3 })
      .mockResolvedValueOnce({ ok: true });
    const onWait = vi.fn();
    const result = withRateLimitRetry(op, { onWait });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(op).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(op).toHaveBeenCalledTimes(2);
    await expect(result).resolves.toEqual({ ok: true });
    expect(onWait).toHaveBeenCalledWith(3, 1);
  });

  it("also retries a thrown 429 and uses each answer's own Retry-After", async () => {
    const op = vi
      .fn()
      .mockRejectedValueOnce(new ApiError("rate_limited", 429, "rate_limited", 2))
      .mockRejectedValueOnce(new ApiError("rate_limited", 429, "rate_limited", 10))
      .mockResolvedValueOnce("done");
    const result = withRateLimitRetry(op, { paddingMs: 0 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(op).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(op).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe("done");
    expect(op).toHaveBeenCalledTimes(3);
  });

  it("gives back the last answer when the retries run out", async () => {
    const limited = { ok: false, reason: "rate_limited", retryAfterSeconds: 1 };
    const op = vi.fn().mockResolvedValue(limited);
    const result = withRateLimitRetry(op, { maxRetries: 2, paddingMs: 0 });
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(result).resolves.toBe(limited);
    expect(op).toHaveBeenCalledTimes(3);
  });

  it("does not retry other failures, and lets other errors through", async () => {
    const wrong = { ok: false, reason: "invalid_credentials" };
    const op = vi.fn().mockResolvedValue(wrong);
    await expect(withRateLimitRetry(op)).resolves.toBe(wrong);
    expect(op).toHaveBeenCalledTimes(1);
    const boom = vi.fn().mockRejectedValue(new ApiError("server", 500, "boom"));
    await expect(withRateLimitRetry(boom)).rejects.toThrow("boom");
    expect(boom).toHaveBeenCalledTimes(1);
  });

  it("caps a single wait", async () => {
    const op = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: "locked", retryAfterSeconds: 9999 })
      .mockResolvedValueOnce({ ok: true });
    const result = withRateLimitRetry(op, { maxWaitSeconds: 60, paddingMs: 0 });
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(result).resolves.toEqual({ ok: true });
  });
});

describe("TokenWindow", () => {
  it("allows 5 actions per token per minute and frees them as they age out", () => {
    const window = new TokenWindow();
    for (let i = 0; i < 5; i++) {
      expect(window.remaining("t1", i * 1000)).toBe(5 - i);
      window.record("t1", i * 1000);
    }
    expect(window.remaining("t1", 5_000)).toBe(0);
    expect(window.remaining("t2", 5_000)).toBe(5);
    expect(window.remaining("t1", 59_999)).toBe(0);
    expect(window.remaining("t1", 60_000)).toBe(1);
    expect(window.remaining("t1", 64_001)).toBe(5);
  });
});
