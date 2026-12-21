import { describe, expect, it } from "vitest";
import { ApiError, createClient, type FetchLike, type GuestView, type Task } from "./index.ts";

const TOKEN = "liria-t4";
const MAKIATO = "00000000-0000-4000-8000-000000000401";

const task: Task = {
  id: "00000000-0000-4000-8000-000000000601",
  venueId: "00000000-0000-4000-8000-000000000001",
  tableId: "00000000-0000-4000-8000-000000000204",
  tableName: "T4",
  type: "confirm_order",
  priority: "medium",
  status: "open",
  escalationLevel: 0,
  createdAt: "2026-10-31T09:14:15.805175Z",
  acceptedBy: null,
  acceptedAt: null,
  doneAt: null,
  doneBy: null,
};

const view: GuestView = {
  venue: { id: task.venueId, name: "Kafe Liria", currency: "EUR" },
  table: { id: task.tableId, name: "T4" },
  menu: [{ id: "c1", name: "Kafe", items: [{ id: MAKIATO, name: "Makiato", priceE4: 10000, vatLetter: "E" }] }],
};

interface Call {
  url: string;
  method: string | undefined;
  body: string | undefined;
  headers: Record<string, string> | undefined;
}

function stub(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body, headers: init?.headers });
    return {
      status,
      headers: { get: (name) => headers[name] ?? null },
      json: async () => {
        if (body === undefined) throw new SyntaxError("empty body");
        return body;
      },
    };
  };
  return { fetch, calls };
}

const failing: FetchLike = async () => {
  throw new TypeError("Failed to fetch");
};

describe("guestView", () => {
  it("GETs the token path, percent-encoded", async () => {
    const s = stub(200, view);
    const client = createClient({ baseUrl: "http://h/", fetch: s.fetch });
    expect(await client.guestView(TOKEN)).toEqual(view);
    expect(s.calls[0]?.url).toBe("http://h/api/guest/liria-t4");
    await client.guestView("a/b c");
    expect(s.calls[1]?.url).toBe("http://h/api/guest/a%2Fb%20c");
  });

  it("throws not_found for an unknown table", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: stub(404, { error: "table_not_found" }).fetch });
    await expect(client.guestView("nope")).rejects.toMatchObject({ kind: "not_found", status: 404 });
  });

  it("throws network when fetch rejects", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: failing });
    const err = await client.guestView(TOKEN).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ kind: "network" });
  });
});

describe("guestOrder", () => {
  const lines = [{ menuItemId: MAKIATO, quantity: 2 }];
  const receipt = { orderId: "o1", tabId: "t1", totalE4: 20000, task, tableState: "ordered" };

  it("POSTs the lines and returns the receipt on 201", async () => {
    const s = stub(201, receipt);
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch });
    expect(await client.guestOrder(TOKEN, lines)).toEqual({ ok: true, value: receipt });
    expect(s.calls[0]).toMatchObject({
      url: "http://h/api/guest/liria-t4/orders",
      method: "POST",
      body: JSON.stringify({ lines }),
    });
    expect(s.calls[0]?.headers?.["Idempotency-Key"]).toBeUndefined();
  });

  it("sends the Idempotency-Key header when given, and maps a reused key to idempotency_conflict", async () => {
    const key = "6f1c2a3e-8b0d-4e47-9a51-0c2b7d9e1f10";
    const s = stub(201, receipt);
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch });
    await client.guestOrder(TOKEN, lines, { idempotencyKey: key });
    await client.guestCall(TOKEN, { idempotencyKey: key });
    await client.guestBill(TOKEN, { idempotencyKey: key });
    expect(s.calls.map((c) => c.headers?.["Idempotency-Key"])).toEqual([key, key, key]);
    const clash = createClient({ baseUrl: "http://h", fetch: stub(409, { error: "idempotency_conflict" }).fetch });
    expect(await clash.guestOrder(TOKEN, lines, { idempotencyKey: key })).toEqual({ ok: false, reason: "idempotency_conflict" });
  });

  it.each([
    [404, { error: "table_not_found" }, "not_found"],
    [409, { error: "table_closed" }, "table_closed"],
    [422, { error: "unknown_menu_item" }, "unknown_menu_item"],
    [422, { error: "invalid_quantity" }, "invalid_order"],
    [422, { error: "invalid_lines" }, "invalid_order"],
    [400, { error: "invalid_body" }, "invalid_order"],
    [500, undefined, "server"],
  ] as const)("maps %i %j to %s", async (status, body, reason) => {
    const client = createClient({ baseUrl: "http://h", fetch: stub(status, body).fetch });
    expect(await client.guestOrder(TOKEN, lines)).toEqual({ ok: false, reason });
  });

  it("maps 429 to rate_limited with the Retry-After seconds", async () => {
    const client = createClient({
      baseUrl: "http://h",
      fetch: stub(429, { error: "rate_limited" }, { "Retry-After": "42" }).fetch,
    });
    expect(await client.guestOrder(TOKEN, lines)).toEqual({ ok: false, reason: "rate_limited", retryAfterSeconds: 42 });
  });

  it("maps 429 without a readable Retry-After to rate_limited alone", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: stub(429, { error: "rate_limited" }).fetch });
    expect(await client.guestOrder(TOKEN, lines)).toEqual({ ok: false, reason: "rate_limited" });
  });

  it("maps a rejected fetch to network and an unreadable 201 to server", async () => {
    expect(await createClient({ baseUrl: "http://h", fetch: failing }).guestOrder(TOKEN, lines)).toEqual({
      ok: false,
      reason: "network",
    });
    const client = createClient({ baseUrl: "http://h", fetch: stub(201, undefined).fetch });
    expect(await client.guestOrder(TOKEN, lines)).toEqual({ ok: false, reason: "server" });
  });
});

describe("guestCall and guestBill", () => {
  const receipt = { task: { ...task, type: "call" }, tableState: "seated" };

  it("POSTs /call and /bill with no fields", async () => {
    const s = stub(201, receipt);
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch });
    expect(await client.guestCall(TOKEN)).toEqual({ ok: true, value: receipt });
    expect(await client.guestBill(TOKEN)).toEqual({ ok: true, value: receipt });
    expect(s.calls.map((c) => [c.url, c.method])).toEqual([
      ["http://h/api/guest/liria-t4/call", "POST"],
      ["http://h/api/guest/liria-t4/bill", "POST"],
    ]);
  });

  it("maps 429, 409 and 404", async () => {
    const limited = createClient({ baseUrl: "http://h", fetch: stub(429, {}, { "Retry-After": "7.2" }).fetch });
    expect(await limited.guestCall(TOKEN)).toEqual({ ok: false, reason: "rate_limited", retryAfterSeconds: 8 });
    const visits = createClient({ baseUrl: "http://h", fetch: stub(429, { error: "too_many_visits" }).fetch });
    expect(await visits.guestCall(TOKEN)).toEqual({ ok: false, reason: "too_many_visits" });
    const closed = createClient({ baseUrl: "http://h", fetch: stub(409, { error: "table_closed" }).fetch });
    expect(await closed.guestBill(TOKEN)).toEqual({ ok: false, reason: "table_closed" });
    const gone = createClient({ baseUrl: "http://h", fetch: stub(404, { error: "table_not_found" }).fetch });
    expect(await gone.guestCall(TOKEN)).toEqual({ ok: false, reason: "not_found" });
  });
});
