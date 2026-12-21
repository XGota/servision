import { describe, expect, it, vi } from "vitest";
import { createClient, type FetchLike } from "./index.ts";
import { scripted } from "./test-support.ts";

const INPUT = { code: "K7M2QXWA", publicKeyPem: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n", name: "Banaku" };
const PAIRED = {
  token: "station-token-43-characters-aaaaaaaaaaaaaaaaaaaa",
  stationId: "s1",
  venueId: "00000000-0000-4000-8000-000000000001",
  name: "Banaku",
  publicKeyFingerprint: "ab".repeat(32),
};

describe("pairStation", () => {
  it("POSTs the code, key and name without any token and returns the station", async () => {
    const s = scripted({ status: 201, body: PAIRED });
    const client = createClient({ baseUrl: "http://h/", fetch: s.fetch, getToken: () => "stale-token" });
    expect(await client.pairStation(INPUT)).toEqual({ ok: true, station: PAIRED });
    expect(s.sent[0]).toMatchObject({ url: "http://h/api/stations/pair", method: "POST", body: JSON.stringify(INPUT) });
    expect(s.sent[0]?.headers.Authorization).toBeUndefined();
  });

  it.each([
    [404, { error: "invalid_code" }, "invalid_code"],
    [422, { error: "invalid_public_key" }, "invalid_public_key"],
    [422, { error: "invalid_name" }, "invalid_name"],
    [422, { error: "something_else" }, "bad_request"],
    [400, { error: "invalid_body" }, "bad_request"],
    [500, null, "server"],
  ] as const)("maps %i %j to %s", async (status, body, reason) => {
    const client = createClient({ baseUrl: "http://h", fetch: scripted({ status, ...(body === null ? {} : { body }) }).fetch });
    expect(await client.pairStation(INPUT)).toEqual({ ok: false, reason });
  });

  it("reports 429 with Retry-After", async () => {
    const client = createClient({
      baseUrl: "http://h",
      fetch: scripted({ status: 429, body: { error: "rate_limited" }, headers: { "Retry-After": "42" } }).fetch,
    });
    expect(await client.pairStation(INPUT)).toEqual({ ok: false, reason: "rate_limited", retryAfterSeconds: 42 });
  });

  it("treats an unusable 201 body as a server failure, and a thrown fetch as a network failure", async () => {
    const odd = createClient({ baseUrl: "http://h", fetch: scripted({ status: 201, body: { token: "" } }).fetch });
    expect(await odd.pairStation(INPUT)).toEqual({ ok: false, reason: "server" });
    const down = createClient({
      baseUrl: "http://h",
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    });
    expect(await down.pairStation(INPUT)).toEqual({ ok: false, reason: "network" });
  });

  it("waits up to 30 s for the reply, longer than the client's own timeout, because the code is spent once", async () => {
    vi.useFakeTimers();
    try {
      let aborted = false;
      const slow: FetchLike = (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        });
      const client = createClient({ baseUrl: "http://h", fetch: slow, timeoutMs: 10_000 });
      const result = client.pairStation(INPUT);
      await vi.advanceTimersByTimeAsync(29_000);
      expect(aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(aborted).toBe(true);
      expect(await result).toEqual({ ok: false, reason: "network" });
    } finally {
      vi.useRealTimers();
    }
  });
});
