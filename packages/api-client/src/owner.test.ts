import { describe, expect, it, vi } from "vitest";
import { createClient, type Client } from "./index.ts";
import { scripted, type Reply, type Sent } from "./test-support.ts";

const V = "00000000-0000-4000-8000-000000000001";
const ID = "00000000-0000-4000-8000-0000000000aa";
const TOKEN = "owner-token";

function setup(...replies: Reply[]): { client: Client; sent: Sent[] } {
  const s = scripted(...replies);
  return { client: createClient({ baseUrl: "http://h", fetch: s.fetch, getToken: () => TOKEN }), sent: s.sent };
}

const base = `/api/venues/${V}`;

describe("owner endpoints: method, path and body", () => {
  type Case = [name: string, call: (c: Client) => Promise<unknown>, method: string | undefined, path: string, body?: unknown];
  const cases: Case[] = [
    ["getMenu", (c) => c.getMenu(V), undefined, `${base}/menu`],
    ["createCategory", (c) => c.createCategory(V, { nameSq: "Kafe", nameEn: "Coffee" }), "POST", `${base}/menu/categories`, { nameSq: "Kafe", nameEn: "Coffee" }],
    ["updateCategory", (c) => c.updateCategory(V, ID, { sortOrder: 3 }), "PUT", `${base}/menu/categories/${ID}`, { sortOrder: 3 }],
    ["deleteCategory", (c) => c.deleteCategory(V, ID), "DELETE", `${base}/menu/categories/${ID}`],
    [
      "createItem",
      (c) => c.createItem(V, { categoryId: ID, nameSq: "Makiato", priceE4: 10000, vatLetter: "E" }),
      "POST",
      `${base}/menu/items`,
      { categoryId: ID, nameSq: "Makiato", priceE4: 10000, vatLetter: "E" },
    ],
    ["updateItem", (c) => c.updateItem(V, ID, { available: false }), "PUT", `${base}/menu/items/${ID}`, { available: false }],
    ["deleteItem", (c) => c.deleteItem(V, ID), "DELETE", `${base}/menu/items/${ID}`],
    ["listStaff", (c) => c.listStaff(V), undefined, `${base}/staff`],
    [
      "addStaff",
      (c) => c.addStaff(V, { displayName: "Besa", role: "waiter", pin: "2468" }),
      "POST",
      `${base}/staff`,
      { displayName: "Besa", role: "waiter", pin: "2468" },
    ],
    ["setStaffPin", (c) => c.setStaffPin(V, ID, "1357"), "PUT", `${base}/staff/${ID}/pin`, { pin: "1357" }],
    ["disableStaff", (c) => c.disableStaff(V, ID), "POST", `${base}/staff/${ID}/disable`],
    ["enableStaff", (c) => c.enableStaff(V, ID), "POST", `${base}/staff/${ID}/enable`],
    ["listSections", (c) => c.listSections(V), undefined, `${base}/sections`],
    ["createSection", (c) => c.createSection(V, { name: "Salla", userId: ID, tableIds: [] }), "POST", `${base}/sections`, { name: "Salla", userId: ID, tableIds: [] }],
    ["updateSection", (c) => c.updateSection(V, ID, { userId: null }), "PUT", `${base}/sections/${ID}`, { userId: null }],
    ["deleteSection", (c) => c.deleteSection(V, ID), "DELETE", `${base}/sections/${ID}`],
    ["getSettings", (c) => c.getSettings(V), undefined, `${base}/settings`],
    [
      "updateSettings",
      (c) => c.updateSettings(V, { tableAlertMinutes: 15, escalationMs: { high: null } }),
      "PUT",
      `${base}/settings`,
      { tableAlertMinutes: 15, escalationMs: { high: null } },
    ],
    ["rotateStaffCode", (c) => c.rotateStaffCode(V), "POST", `${base}/settings/staff-code/rotate`],
    ["getToday", (c) => c.getToday(V), undefined, `${base}/today`],
    ["getToday with a date", (c) => c.getToday(V, "2026-06-15"), undefined, `${base}/today?date=2026-06-15`],
    ["getAlerts", (c) => c.getAlerts(V), undefined, `${base}/alerts`],
    ["listQrCodes", (c) => c.listQrCodes(V), undefined, `${base}/qr`],
    ["rotateQrCode", (c) => c.rotateQrCode(V, ID), "POST", `${base}/tables/${ID}/qr/rotate`],
    ["createPairingCode", (c) => c.createPairingCode(V), "POST", `${base}/stations/pairing-codes`],
    ["listStations", (c) => c.listStations(V), undefined, `${base}/stations`],
    ["revokeStation", (c) => c.revokeStation(V, ID), "POST", `${base}/stations/${ID}/revoke`],
    ["overrideTable", (c) => c.overrideTable(ID, "free"), "POST", `/api/tables/${ID}/state`, { state: "free" }],
  ];

  it.each(cases)("%s", async (_name, call, method, path, body) => {
    // 200 with an object body serves every endpoint; the deletes are exercised separately.
    const { client, sent } = setup({ status: 200, body: {} });
    await call(client);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: `http://h${path}`, method, body: body === undefined ? undefined : JSON.stringify(body) });
    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("sends a JSON content type only when there is a body", async () => {
    const { client, sent } = setup({ status: 200, body: [] });
    await client.listStaff(V);
    await client.disableStaff(V, ID);
    expect(sent.map((c) => c.headers["Content-Type"])).toEqual([undefined, undefined]);
    await client.setStaffPin(V, ID, "1234");
    expect(sent[2]?.headers["Content-Type"]).toBe("application/json");
  });
});

describe("owner endpoints: answers", () => {
  it("returns the parsed body on 200 and 201", async () => {
    const menu = { categories: [{ id: ID, nameSq: "Kafe", nameEn: null, sortOrder: 1, items: [] }] };
    expect(await setup({ status: 200, body: menu }).client.getMenu(V)).toEqual(menu);
    const category = { id: ID, nameSq: "Kafe", nameEn: null, sortOrder: 1 };
    expect(await setup({ status: 201, body: category }).client.createCategory(V, { nameSq: "Kafe" })).toEqual(category);
  });

  it("resolves a 204 delete with nothing", async () => {
    const { client } = setup({ status: 204 });
    expect(await client.deleteItem(V, ID)).toBeUndefined();
    expect(await client.deleteSection(V, ID)).toBeUndefined();
    expect(await client.deleteCategory(V, ID)).toBeUndefined();
  });

  it("throws the backend's code for a 422 field error", async () => {
    const { client } = setup({ status: 422, body: { error: "invalid_priceE4" } });
    await expect(
      client.createItem(V, { categoryId: ID, nameSq: "x", priceE4: -1, vatLetter: "E" }),
    ).rejects.toMatchObject({ kind: "bad_request", status: 422, message: "invalid_priceE4" });
  });

  it("types 409 as conflict (pin_in_use) and 404 as not_found", async () => {
    await expect(
      setup({ status: 409, body: { error: "pin_in_use" } }).client.setStaffPin(V, ID, "1234"),
    ).rejects.toMatchObject({ kind: "conflict", message: "pin_in_use" });
    await expect(
      setup({ status: 404, body: { error: "staff_not_found" } }).client.disableStaff(V, ID),
    ).rejects.toMatchObject({ kind: "not_found", message: "staff_not_found" });
  });

  it("types 403 for a waiter and 401 for a gone session", async () => {
    await expect(setup({ status: 403, body: { error: "forbidden" } }).client.getAlerts(V)).rejects.toMatchObject({
      kind: "forbidden",
    });
    await expect(setup({ status: 401, body: { error: "unauthorized" } }).client.getAlerts(V)).rejects.toMatchObject({
      kind: "unauthorized",
    });
  });

  it("calls onForbidden on a 403 that carried the token, and not on a 401, a 404 or a replaced token", async () => {
    const run = async (reply: Reply, token: () => string | null = () => TOKEN) => {
      const onForbidden = vi.fn();
      const client = createClient({ baseUrl: "http://h", fetch: scripted(reply).fetch, getToken: token, onForbidden });
      await client.getAlerts(V).catch(() => {});
      return onForbidden;
    };
    expect(await run({ status: 403, body: { error: "forbidden" } })).toHaveBeenCalledTimes(1);
    expect(await run({ status: 401, body: { error: "unauthorized" } })).not.toHaveBeenCalled();
    expect(await run({ status: 404, body: { error: "not_found" } })).not.toHaveBeenCalled();
    // The token changed while the request was out: the answer is about an old session.
    let current: string | null = TOKEN;
    const onForbidden = vi.fn();
    const client = createClient({
      baseUrl: "http://h",
      fetch: async () => {
        current = "other-token";
        return { status: 403, json: async () => ({ error: "forbidden" }) };
      },
      getToken: () => current,
      onForbidden,
    });
    await client.getAlerts(V).catch(() => {});
    expect(onForbidden).not.toHaveBeenCalled();
  });

  it("reports an empty 200 as a server error, a 500 as server and a dead network as network", async () => {
    await expect(setup({ status: 200 }).client.getSettings(V)).rejects.toMatchObject({ kind: "server" });
    await expect(setup({ status: 500 }).client.getSettings(V)).rejects.toMatchObject({ kind: "server", status: 500 });
    const down = createClient({
      baseUrl: "http://h",
      fetch: async () => {
        throw new TypeError("offline");
      },
      getToken: () => TOKEN,
    });
    await expect(down.getSettings(V)).rejects.toMatchObject({ kind: "network", status: null });
  });

  it("encodes path segments", async () => {
    const { client, sent } = setup({ status: 200, body: {} });
    await client.updateItem(V, "a/b c", {});
    expect(sent[0]?.url).toBe(`http://h${base}/menu/items/a%2Fb%20c`);
  });
});
