import { describe, expect, it, vi } from "vitest";
import { createClient } from "./index.ts";
import { scripted, type Reply } from "./test-support.ts";

const USER = "00000000-0000-4000-8000-000000000103";
const input = { currentPassword: "old-password", newPassword: "new-password-1" };

function setup(...replies: Reply[]) {
  const s = scripted(...replies);
  const onForbidden = vi.fn();
  const onUnauthorized = vi.fn();
  return {
    client: createClient({ baseUrl: "http://h", fetch: s.fetch, getToken: () => "tok", onForbidden, onUnauthorized }),
    sent: s.sent,
    onForbidden,
    onUnauthorized,
  };
}

describe("changePassword", () => {
  it("POSTs both passwords with the session and returns how many sessions ended", async () => {
    const { client, sent } = setup({ status: 200, body: { sessionsRevoked: 2 } });
    expect(await client.changePassword(input)).toEqual({ ok: true, sessionsRevoked: 2 });
    expect(sent[0]).toMatchObject({ url: "http://h/api/me/password", method: "POST", body: JSON.stringify(input) });
    expect(sent[0]?.headers.Authorization).toBe("Bearer tok");
  });

  it("returns a wrong current password without telling the app its role is gone", async () => {
    const { client, onForbidden } = setup({ status: 403, body: { error: "wrong_password" } });
    expect(await client.changePassword(input)).toEqual({ ok: false, reason: "wrong_password" });
    expect(onForbidden).not.toHaveBeenCalled();
  });

  it.each([
    [403, { error: "forbidden" }, {}, { ok: false, reason: "forbidden" }],
    [422, { error: "invalid_newPassword" }, {}, { ok: false, reason: "invalid_password" }],
    [429, { error: "locked", retryAfter: 120 }, {}, { ok: false, reason: "locked", retryAfterSeconds: 120 }],
    [429, { error: "locked" }, { "Retry-After": "30" }, { ok: false, reason: "locked", retryAfterSeconds: 30 }],
    [401, { error: "unauthorized" }, {}, { ok: false, reason: "unauthorized" }],
    [500, undefined, {}, { ok: false, reason: "server" }],
  ] as const)("maps %i %j", async (status, body, headers, expected) => {
    const { client } = setup({ status, body, headers });
    expect(await client.changePassword(input)).toEqual(expected);
  });

  it("maps a rejected fetch to network", async () => {
    const client = createClient({
      baseUrl: "http://h",
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    expect(await client.changePassword(input)).toEqual({ ok: false, reason: "network" });
  });
});

describe("admin account actions", () => {
  it("resets an owner's password and re-enables a user", async () => {
    const reset = { userId: USER, email: "drita@kafeliria.test", temporaryPassword: "Abc234Def567Ghj89Kmn", sessionsRevoked: 1 };
    const { client, sent } = setup({ status: 200, body: reset }, { status: 200, body: { userId: USER, wasDisabled: true } });
    expect(await client.adminResetOwnerPassword(USER)).toEqual(reset);
    expect(await client.adminEnableUser(USER)).toEqual({ userId: USER, wasDisabled: true });
    expect(sent.map((c) => [c.method, c.url])).toEqual([
      ["POST", `http://h/api/admin/users/${USER}/reset-password`],
      ["POST", `http://h/api/admin/users/${USER}/enable`],
    ]);
  });

  it("throws the backend's code for a refused reset", async () => {
    const { client } = setup({ status: 409, body: { error: "not_an_owner" } });
    await expect(client.adminResetOwnerPassword(USER)).rejects.toMatchObject({ kind: "conflict", message: "not_an_owner" });
  });
});
