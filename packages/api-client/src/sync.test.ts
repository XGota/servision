import { describe, expect, it } from "vitest";
import {
  createClient,
  parseDataChangedEvent,
  subscribeVenue,
  type Client,
  type DataChangedEvent,
  type SocketLike,
  type StationEvent,
} from "./index.ts";
import { scripted, type Reply, type Sent } from "./test-support.ts";

const V = "00000000-0000-4000-8000-000000000001";
const TOKEN = "station-token";
const base = `/api/venues/${V}`;

function setup(...replies: Reply[]): { client: Client; sent: Sent[] } {
  const s = scripted(...replies);
  return { client: createClient({ baseUrl: "http://h", fetch: s.fetch, getToken: () => TOKEN }), sent: s.sent };
}

const EVENTS: StationEvent[] = [
  { id: "e1", seq: 1, type: "bill.opened", occurredAt: "2026-10-31T10:00:00Z", data: { billId: "b1", kind: "table", tableId: "t1" } },
  {
    id: "e2",
    seq: 2,
    type: "fiscal.receipt_signed",
    occurredAt: "2026-10-31T10:05:00Z",
    data: { receiptId: "r1", type: "sale", receiptNo: "N1", totalMinor: 1000, payloadB64: "AQID", signature: "c2ln", issuedOffline: true },
  },
];

describe("syncEvents", () => {
  it("POSTs the ordered batch to the venue's sync path with the session token", async () => {
    const applied = {
      applied: 1,
      skipped: 1,
      refused: 1,
      lastSeq: 3,
      results: [
        { id: "e1", seq: 1, status: "skipped" },
        { id: "e2", seq: 2, status: "applied" },
        { id: "e3", seq: 3, status: "refused", code: "part_has_payment", field: "parts" },
      ],
    };
    const { client, sent } = setup({ status: 200, body: applied });
    expect(await client.syncEvents(V, EVENTS)).toEqual({ ok: true, ...applied });
    expect(sent[0]).toMatchObject({ url: `http://h${base}/sync/events`, method: "POST", body: JSON.stringify({ events: EVENTS }) });
    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("returns a gap with the sequence number to send next", async () => {
    const { client } = setup({ status: 409, body: { error: "sequence_gap", expectedSeq: 3, receivedSeq: 5, index: 1, eventId: "e2" } });
    expect(await client.syncEvents(V, EVENTS)).toEqual({
      ok: false,
      reason: "sequence_gap",
      expectedSeq: 3,
      receivedSeq: 5,
      index: 1,
      eventId: "e2",
    });
  });

  it("tells a reused sequence number from a gap", async () => {
    const { client } = setup({ status: 409, body: { error: "sequence_conflict", expectedSeq: 4, receivedSeq: 1, index: 0 } });
    expect(await client.syncEvents(V, EVENTS)).toMatchObject({ ok: false, reason: "sequence_conflict", expectedSeq: 4 });
  });

  it("returns an event id reused for another event", async () => {
    const { client } = setup({ status: 409, body: { error: "event_id_conflict", index: 0, eventId: "e1", appliedSeq: 1, receivedSeq: 4 } });
    expect(await client.syncEvents(V, EVENTS)).toEqual({
      ok: false,
      reason: "event_id_conflict",
      appliedSeq: 1,
      receivedSeq: 4,
      index: 0,
      eventId: "e1",
    });
  });

  it("carries the refusal reason of a 422", async () => {
    const { client } = setup({ status: 422, body: { error: "invalid_event", index: 3, eventId: "e4", type: "bill.split", field: "parts", reason: "part_has_payment" } });
    expect(await client.syncEvents(V, EVENTS)).toMatchObject({ ok: false, reason: "invalid_event", field: "parts", detail: "part_has_payment" });
  });

  it("names the invalid event and field of a 422", async () => {
    const { client } = setup({ status: 422, body: { error: "invalid_event", index: 1, eventId: "e2", type: "bill.line_added", field: "qtyMilli" } });
    expect(await client.syncEvents(V, EVENTS)).toEqual({
      ok: false,
      reason: "invalid_event",
      index: 1,
      eventId: "e2",
      eventType: "bill.line_added",
      field: "qtyMilli",
    });
  });

  it.each([
    [401, { error: "unauthorized" }, "unauthorized"],
    [403, { error: "forbidden" }, "forbidden"],
    [400, { error: "invalid_body" }, "bad_request"],
    [500, null, "server"],
    [200, { nonsense: true }, "server"],
  ] as const)("maps %i %j to %s", async (status, body, reason) => {
    const { client } = setup({ status, ...(body === null ? {} : { body }) });
    expect(await client.syncEvents(V, EVENTS)).toEqual({ ok: false, reason });
  });

  it("reports a thrown fetch as a network failure", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: () => Promise.reject(new TypeError("fetch failed")), getToken: () => TOKEN });
    expect(await client.syncEvents(V, EVENTS)).toEqual({ ok: false, reason: "network" });
  });
});

describe("config, bills and push tokens", () => {
  it("getVenueConfig and listBills use the venue paths", async () => {
    const config = { id: V, name: "Kafe Liria", timezone: "Europe/Belgrade", currency: "EUR", languages: ["sq", "en"], tableAlertMinutes: 10 };
    const a = setup({ status: 200, body: config });
    expect(await a.client.getVenueConfig(V)).toEqual(config);
    expect(a.sent[0]).toMatchObject({ url: `http://h${base}/config`, method: undefined });

    const b = setup({ status: 200, body: [] });
    expect(await b.client.listBills(V)).toEqual([]);
    await b.client.listBills(V, { status: "paid", limit: 20 });
    await b.client.listBills(V, { limit: 5 });
    expect(b.sent.map((s) => s.url)).toEqual([`http://h${base}/bills`, `http://h${base}/bills?status=paid&limit=20`, `http://h${base}/bills?limit=5`]);
  });

  it("registerPushToken POSTs the token and device; removePushToken DELETEs by device id", async () => {
    const input = { token: "ExponentPushToken[abcdefgh12]", deviceId: "pixel 1", platform: "android" } as const;
    const a = setup({ status: 200, body: { deviceId: "pixel 1", platform: "android" } });
    expect(await a.client.registerPushToken(input)).toEqual({ deviceId: "pixel 1", platform: "android" });
    expect(a.sent[0]).toMatchObject({ url: "http://h/api/me/push-tokens", method: "POST", body: JSON.stringify(input) });

    const b = setup({ status: 204 });
    expect(await b.client.removePushToken("pixel 1")).toBeUndefined();
    expect(b.sent[0]).toMatchObject({ url: "http://h/api/me/push-tokens/pixel%201", method: "DELETE" });
  });

  it("a rejected token is an ApiError carrying the backend's code", async () => {
    const { client } = setup({ status: 422, body: { error: "invalid_token" } });
    await expect(client.registerPushToken({ token: "x", deviceId: "d" })).rejects.toMatchObject({ kind: "bad_request", message: "invalid_token" });
  });
});

describe("menu.changed and config.changed frames", () => {
  it("parseDataChangedEvent accepts the two signals and nothing else", () => {
    expect(parseDataChangedEvent(JSON.stringify({ type: "menu.changed" }))).toEqual({ type: "menu.changed" });
    expect(parseDataChangedEvent(JSON.stringify({ type: "config.changed" }))).toEqual({ type: "config.changed" });
    expect(parseDataChangedEvent(JSON.stringify({ type: "task.upserted" }))).toBeNull();
    expect(parseDataChangedEvent("not json")).toBeNull();
    expect(parseDataChangedEvent(3)).toBeNull();
  });

  it("subscribeVenue hands them to onDataChanged, and ignores them without it", () => {
    let socket: { onopen: SocketLike["onopen"]; onmessage: SocketLike["onmessage"] } | null = null;
    const fake = (): SocketLike => {
      const s: SocketLike = { onopen: null, onmessage: null, onclose: null, onerror: null, send: () => {}, close: () => {} };
      socket = s;
      return s;
    };
    const changed: DataChangedEvent[] = [];
    const events: unknown[] = [];
    const stop = subscribeVenue(V, { onEvent: (e) => events.push(e), onDataChanged: (e) => changed.push(e) }, {
      baseUrl: "http://h",
      getToken: () => TOKEN,
      webSocket: fake,
    });
    socket!.onopen?.();
    socket!.onmessage?.({ data: JSON.stringify({ type: "auth.ok" }) });
    socket!.onmessage?.({ data: JSON.stringify({ type: "menu.changed" }) });
    socket!.onmessage?.({ data: JSON.stringify({ type: "config.changed" }) });
    expect(changed).toEqual([{ type: "menu.changed" }, { type: "config.changed" }]);
    expect(events).toEqual([]);
    stop();

    const plain = subscribeVenue(V, { onEvent: (e) => events.push(e) }, { baseUrl: "http://h", getToken: () => TOKEN, webSocket: fake });
    socket!.onopen?.();
    socket!.onmessage?.({ data: JSON.stringify({ type: "auth.ok" }) });
    socket!.onmessage?.({ data: JSON.stringify({ type: "menu.changed" }) });
    expect(events).toEqual([]);
    plain();
  });
});
