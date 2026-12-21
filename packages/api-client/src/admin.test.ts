import { describe, expect, it, vi } from "vitest";
import { createClient, type MenuImportReport, type NewVenue } from "./index.ts";
import { scripted, type Reply } from "./test-support.ts";

const V = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000901";
const TOKEN = "admin-token";

function setup(...replies: Reply[]) {
  const s = scripted(...replies);
  const onUnauthorized = vi.fn();
  return {
    client: createClient({ baseUrl: "http://h", fetch: s.fetch, getToken: () => TOKEN, onUnauthorized }),
    sent: s.sent,
    onUnauthorized,
  };
}

const report: MenuImportReport = {
  ok: true,
  dryRun: true,
  applied: false,
  rows: 2,
  categoriesToCreate: 1,
  itemsToCreate: 2,
  skipped: [],
  errors: [],
  errorsTruncated: false,
};

describe("admin endpoints", () => {
  it("creates a venue with its owner and returns the one-time password", async () => {
    const input: NewVenue = {
      name: "Bar Diellit",
      staffCode: "DIELLI",
      owner: { displayName: "Besa Krasniqi", email: "besa@example.com" },
      tables: [{ name: "A1", area: "Terasa", seats: 2 }],
    };
    const created = {
      venue: { id: V, name: "Bar Diellit", timezone: "Europe/Belgrade", staffCode: "DIELLI" },
      owner: { userId: USER, displayName: "Besa Krasniqi", email: "besa@example.com", existingUser: false, temporaryPassword: "x7K" },
      tables: [],
    };
    const { client, sent } = setup({ status: 201, body: created });
    expect(await client.adminCreateVenue(input)).toEqual(created);
    expect(sent[0]).toMatchObject({ url: "http://h/api/admin/venues", method: "POST", body: JSON.stringify(input) });
  });

  it("lists venues, reads one, lists incidents", async () => {
    const { client, sent } = setup({ status: 200, body: [] });
    await client.adminListVenues();
    await client.adminGetVenue(V);
    await client.adminListIncidents();
    expect(sent.map((c) => [c.method, c.url])).toEqual([
      [undefined, "http://h/api/admin/venues"],
      [undefined, `http://h/api/admin/venues/${V}`],
      [undefined, "http://h/api/admin/incidents"],
    ]);
  });

  it("creates a pairing code and disables a user", async () => {
    const { client, sent } = setup({ status: 201, body: { code: "K7M2QXWA", expiresAt: "2026-10-31T12:15:00Z" } }, {
      status: 200,
      body: { userId: USER, sessionsRevoked: 2 },
    });
    expect(await client.adminCreatePairingCode(V)).toEqual({ code: "K7M2QXWA", expiresAt: "2026-10-31T12:15:00Z" });
    expect(await client.adminDisableUser(USER)).toEqual({ userId: USER, sessionsRevoked: 2 });
    expect(sent.map((c) => [c.method, c.url])).toEqual([
      ["POST", `http://h/api/admin/venues/${V}/pairing-codes`],
      ["POST", `http://h/api/admin/users/${USER}/disable`],
    ]);
  });

  it("maps 409 last_admin and 403 for a non-admin session", async () => {
    await expect(setup({ status: 409, body: { error: "last_admin" } }).client.adminDisableUser(USER)).rejects.toMatchObject({
      kind: "conflict",
      message: "last_admin",
    });
    await expect(setup({ status: 403, body: { error: "forbidden" } }).client.adminListVenues()).rejects.toMatchObject({
      kind: "forbidden",
    });
  });
});

describe("adminImportMenu", () => {
  const csv = "category;name_sq;price;vat\r\nKafe;Makiato;1,50;E\r\n";

  it("sends the CSV as text, as a dry run unless told otherwise", async () => {
    const { client, sent } = setup({ status: 200, body: report });
    expect(await client.adminImportMenu(V, csv)).toEqual(report);
    expect(sent[0]).toMatchObject({ url: `http://h/api/admin/venues/${V}/menu/import?dryRun=true`, method: "POST", body: csv });
    expect(sent[0]?.headers["Content-Type"]).toBe("text/csv; charset=utf-8");
  });

  it("applies with dryRun false", async () => {
    const applied = { ...report, dryRun: false, applied: true };
    const { client, sent } = setup({ status: 200, body: applied });
    expect(await client.adminImportMenu(V, csv, { dryRun: false })).toEqual(applied);
    expect(sent[0]?.url).toBe(`http://h/api/admin/venues/${V}/menu/import?dryRun=false`);
  });

  it("returns the report of a 422 apply with errors instead of throwing", async () => {
    const bad: MenuImportReport = {
      ...report,
      ok: false,
      dryRun: false,
      itemsToCreate: 0,
      categoriesToCreate: 0,
      errors: [{ line: 3, column: "price", message: "at most 4 decimals" }],
    };
    const { client } = setup({ status: 422, body: bad });
    expect(await client.adminImportMenu(V, csv, { dryRun: false })).toEqual(bad);
  });

  it("throws for 422 invalid_encoding, 413 and 404", async () => {
    await expect(setup({ status: 422, body: { error: "invalid_encoding" } }).client.adminImportMenu(V, csv)).rejects.toMatchObject({
      kind: "bad_request",
      message: "invalid_encoding",
    });
    await expect(setup({ status: 413, body: { error: "payload_too_large" } }).client.adminImportMenu(V, csv)).rejects.toMatchObject({
      kind: "bad_request",
      status: 413,
    });
    await expect(setup({ status: 404, body: { error: "venue_not_found" } }).client.adminImportMenu(V, csv)).rejects.toMatchObject({
      kind: "not_found",
    });
  });

  it("signs out on 401", async () => {
    const { client, onUnauthorized } = setup({ status: 401, body: { error: "unauthorized" } });
    await expect(client.adminImportMenu(V, csv)).rejects.toMatchObject({ kind: "unauthorized" });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
