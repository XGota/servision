import { describe, expect, it, vi } from "vitest";
import { ApiError, createClient, type LoginResponse } from "./index.ts";
import { scripted } from "./test-support.ts";

const VENUE = "00000000-0000-4000-8000-000000000001";
const TASK_ID = "00000000-0000-4000-8000-000000000501";
const TOKEN = "Zq1-token-of-43-characters-aaaaaaaaaaaaaaaaaaa";

const login: LoginResponse = {
  token: TOKEN,
  session: { kind: "user", admin: false, venueId: null, expiresAt: "2026-11-30T12:00:00Z" },
  user: { id: "u1", displayName: "Drita", email: "drita@kafeliria.test", isAdmin: false },
  memberships: [{ venueId: VENUE, venueName: "Kafe Liria", role: "owner" }],
  sections: [],
};

describe("logins", () => {
  it("POSTs the owner credentials without a token and returns the session", async () => {
    const s = scripted({ status: 200, body: login });
    const client = createClient({ baseUrl: "http://h/", fetch: s.fetch, getToken: () => "stale-token" });
    const result = await client.loginOwner({ email: "drita@kafeliria.test", password: "liria-owner-dev" });
    expect(result).toEqual({ ok: true, login });
    expect(s.sent[0]).toMatchObject({
      url: "http://h/api/auth/owner",
      method: "POST",
      body: JSON.stringify({ email: "drita@kafeliria.test", password: "liria-owner-dev" }),
    });
    expect(s.sent[0]?.headers.Authorization).toBeUndefined();
    expect(s.sent[0]?.headers["Content-Type"]).toBe("application/json");
  });

  it("POSTs the venue code and PIN, and the admin's TOTP", async () => {
    const s = scripted({ status: 200, body: login });
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch });
    await client.loginStaff({ venueCode: "LIRIA", pin: "1234" });
    await client.loginAdmin({ email: "ops@servision.test", password: "pw", totp: "123456" });
    expect(s.sent.map((c) => [c.url, c.body])).toEqual([
      ["http://h/api/auth/staff", JSON.stringify({ venueCode: "LIRIA", pin: "1234" })],
      ["http://h/api/auth/admin", JSON.stringify({ email: "ops@servision.test", password: "pw", totp: "123456" })],
    ]);
  });

  it("returns invalid_credentials for the uniform 401 and does not call onUnauthorized", async () => {
    const onUnauthorized = vi.fn();
    const client = createClient({
      baseUrl: "http://h",
      fetch: scripted({ status: 401, body: { error: "invalid_credentials" } }).fetch,
      getToken: () => TOKEN,
      onUnauthorized,
    });
    expect(await client.loginStaff({ venueCode: "LIRIA", pin: "0000" })).toEqual({
      ok: false,
      reason: "invalid_credentials",
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("maps 429 locked with the retryAfter of the body", async () => {
    const client = createClient({
      baseUrl: "http://h",
      fetch: scripted({ status: 429, body: { error: "locked", retryAfter: 287 }, headers: { "Retry-After": "290" } }).fetch,
    });
    expect(await client.loginOwner({ email: "a@b.c", password: "x" })).toEqual({
      ok: false,
      reason: "locked",
      retryAfterSeconds: 287,
    });
  });

  it("falls back to the Retry-After header, and maps rate_limited", async () => {
    const locked = createClient({
      baseUrl: "http://h",
      fetch: scripted({ status: 429, body: { error: "locked" }, headers: { "Retry-After": "300" } }).fetch,
    });
    expect(await locked.loginOwner({ email: "a@b.c", password: "x" })).toEqual({
      ok: false,
      reason: "locked",
      retryAfterSeconds: 300,
    });
    const limited = createClient({
      baseUrl: "http://h",
      fetch: scripted({ status: 429, body: { error: "rate_limited" }, headers: { "Retry-After": "4" } }).fetch,
    });
    expect(await limited.loginStaff({ venueCode: "LIRIA", pin: "1234" })).toEqual({
      ok: false,
      reason: "rate_limited",
      retryAfterSeconds: 4,
    });
    const bare = createClient({ baseUrl: "http://h", fetch: scripted({ status: 429, body: { error: "rate_limited" } }).fetch });
    expect(await bare.loginStaff({ venueCode: "LIRIA", pin: "1234" })).toEqual({ ok: false, reason: "rate_limited" });
  });

  it.each([
    [503, { error: "busy" }, "busy"],
    [400, { error: "invalid_body" }, "bad_request"],
    [500, undefined, "server"],
    [200, { nope: true }, "server"],
  ] as const)("maps %i to %s", async (status, body, reason) => {
    const client = createClient({ baseUrl: "http://h", fetch: scripted({ status, body }).fetch });
    expect(await client.loginOwner({ email: "a@b.c", password: "x" })).toEqual({ ok: false, reason });
  });

  it("maps a rejected fetch to network", async () => {
    const client = createClient({
      baseUrl: "http://h",
      fetch: async () => {
        throw new TypeError("Network request failed");
      },
    });
    expect(await client.loginStaff({ venueCode: "LIRIA", pin: "1234" })).toEqual({ ok: false, reason: "network" });
  });
});

describe("bearer token", () => {
  it("sends Authorization: Bearer on authenticated calls, reading the token each time", async () => {
    let token: string | null = "first";
    const s = scripted({ status: 200, body: [] });
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch, getToken: () => token });
    await client.listTables(VENUE);
    token = "second";
    await client.listTasks(VENUE, ["open"]);
    token = null;
    await client.listTables(VENUE);
    expect(s.sent.map((c) => c.headers.Authorization)).toEqual(["Bearer first", "Bearer second", undefined]);
  });

  it("never sends it to /health or the guest endpoints", async () => {
    const s = scripted({ status: 200, body: { status: "ok" } });
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch, getToken: () => TOKEN });
    await client.health();
    await client.guestView("liria-t1");
    await client.guestCall("liria-t1");
    expect(s.sent.map((c) => c.headers.Authorization)).toEqual([undefined, undefined, undefined]);
  });
});

describe("me and logout", () => {
  it("GETs /api/me", async () => {
    const { token: _token, ...me } = login;
    const s = scripted({ status: 200, body: me });
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch, getToken: () => TOKEN });
    expect(await client.me()).toEqual(me);
    expect(s.sent[0]).toMatchObject({ url: "http://h/api/me", method: undefined });
    expect(s.sent[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("POSTs logout and accepts the 204", async () => {
    const s = scripted({ status: 204 });
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch, getToken: () => TOKEN });
    expect(await client.logout()).toEqual({ ok: true });
    expect(s.sent[0]).toMatchObject({ url: "http://h/api/auth/logout", method: "POST", body: undefined });
  });

  it("counts an already ended session as signed out, without onUnauthorized", async () => {
    const onUnauthorized = vi.fn();
    const client = createClient({
      baseUrl: "http://h",
      fetch: scripted({ status: 401, body: { error: "unauthorized" } }).fetch,
      getToken: () => TOKEN,
      onUnauthorized,
    });
    expect(await client.logout()).toEqual({ ok: true });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("reports network and server failures of logout", async () => {
    const down = createClient({
      baseUrl: "http://h",
      fetch: async () => {
        throw new TypeError("offline");
      },
      getToken: () => TOKEN,
    });
    expect(await down.logout()).toEqual({ ok: false, reason: "network" });
    const broken = createClient({ baseUrl: "http://h", fetch: scripted({ status: 500 }).fetch, getToken: () => TOKEN });
    expect(await broken.logout()).toEqual({ ok: false, reason: "server" });
  });
});

describe("401, 403 and 429 on authenticated calls", () => {
  it("calls onUnauthorized on a 401 and throws unauthorized", async () => {
    const onUnauthorized = vi.fn();
    const client = createClient({
      baseUrl: "http://h",
      fetch: scripted({ status: 401, body: { error: "unauthorized" }, headers: { "WWW-Authenticate": "Bearer" } }).fetch,
      getToken: () => TOKEN,
      onUnauthorized,
    });
    const err = await client.listTables(VENUE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ kind: "unauthorized", status: 401, message: "unauthorized" });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("calls onUnauthorized for accept and done as well, and returns the reason", async () => {
    const onUnauthorized = vi.fn();
    const client = createClient({
      baseUrl: "http://h",
      fetch: scripted({ status: 401, body: { error: "unauthorized" } }).fetch,
      getToken: () => TOKEN,
      onUnauthorized,
    });
    expect(await client.acceptTask(TASK_ID)).toEqual({ ok: false, reason: "unauthorized" });
    expect(await client.doneTask(TASK_ID)).toEqual({ ok: false, reason: "unauthorized" });
    expect(await client.me().catch((e: unknown) => e)).toMatchObject({ kind: "unauthorized" });
    expect(onUnauthorized).toHaveBeenCalledTimes(3);
  });

  it("does not call onUnauthorized when no token was sent or the token changed meanwhile", async () => {
    const onUnauthorized = vi.fn();
    const anonymous = createClient({
      baseUrl: "http://h",
      fetch: scripted({ status: 401, body: { error: "unauthorized" } }).fetch,
      getToken: () => null,
      onUnauthorized,
    });
    await anonymous.listTables(VENUE).catch(() => {});
    let token = "old";
    const replaced = createClient({
      baseUrl: "http://h",
      fetch: async () => {
        token = "new"; // another sign-in finishes while the request is out
        return { status: 401, json: async () => ({ error: "unauthorized" }) };
      },
      getToken: () => token,
      onUnauthorized,
    });
    await replaced.listTables(VENUE).catch(() => {});
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("types a 403 as forbidden and does not sign out", async () => {
    const onUnauthorized = vi.fn();
    const client = createClient({
      baseUrl: "http://h",
      fetch: scripted({ status: 403, body: { error: "forbidden" } }).fetch,
      getToken: () => TOKEN,
      onUnauthorized,
    });
    await expect(client.getSettings(VENUE)).rejects.toMatchObject({ kind: "forbidden", status: 403 });
    expect(await client.acceptTask(TASK_ID)).toEqual({ ok: false, reason: "forbidden" });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("types a 429 with its Retry-After seconds", async () => {
    const client = createClient({
      baseUrl: "http://h",
      fetch: scripted({ status: 429, body: { error: "rate_limited" }, headers: { "Retry-After": "7" } }).fetch,
      getToken: () => TOKEN,
    });
    await expect(client.listStaff(VENUE)).rejects.toMatchObject({
      kind: "rate_limited",
      status: 429,
      retryAfterSeconds: 7,
    });
  });
});
