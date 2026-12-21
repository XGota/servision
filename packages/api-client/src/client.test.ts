import { describe, expect, it } from "vitest";
import { ApiError, createClient, type FetchLike, type Task } from "./index.ts";

const VENUE = "00000000-0000-4000-8000-000000000001";
const ARTA = "00000000-0000-4000-8000-000000000101";
const TASK_ID = "00000000-0000-4000-8000-000000000501";

const task: Task = {
  id: TASK_ID,
  venueId: VENUE,
  tableId: "00000000-0000-4000-8000-000000000203",
  tableName: "T3",
  type: "call",
  priority: "high",
  status: "open",
  escalationLevel: 0,
  createdAt: "2026-10-31T09:14:15.805175Z",
  acceptedBy: null,
  acceptedAt: null,
  doneAt: null,
  doneBy: null,
};

interface Call {
  url: string;
  method: string | undefined;
  body: string | undefined;
}

function stub(status: number, body: unknown): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body });
    return {
      status,
      json: async () => {
        if (body === undefined) throw new SyntaxError("empty body");
        return body;
      },
    };
  };
  return { fetch, calls };
}

function failing(): FetchLike {
  return async () => {
    throw new TypeError("Network request failed");
  };
}

describe("health", () => {
  it("GETs /health and strips a trailing slash from baseUrl", async () => {
    const s = stub(200, { status: "ok" });
    const client = createClient({ baseUrl: "http://127.0.0.1:8080/", fetch: s.fetch });
    expect(await client.health()).toEqual({ status: "ok" });
    expect(s.calls).toEqual([{ url: "http://127.0.0.1:8080/health", method: undefined, body: undefined }]);
  });
});

describe("listTables", () => {
  it("returns the tables array", async () => {
    const tables = [
      { id: "t", name: "T3", areaId: "a", area: "Salla", seats: 4, state: "attended", since: "2026-10-31T09:14:15Z" },
    ];
    const s = stub(200, tables);
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch });
    expect(await client.listTables(VENUE)).toEqual(tables);
    expect(s.calls[0]?.url).toBe(`http://h/api/venues/${VENUE}/tables`);
  });

  it("throws not_found for an unknown venue", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: stub(404, { error: "venue_not_found" }).fetch });
    await expect(client.listTables(VENUE)).rejects.toMatchObject({ kind: "not_found", status: 404 });
  });

  it("throws network when fetch rejects", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: failing() });
    const err = await client.listTables(VENUE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ kind: "network", status: null });
  });

  it("throws server on a 500", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: stub(500, undefined).fetch });
    await expect(client.listTables(VENUE)).rejects.toMatchObject({ kind: "server", status: 500 });
  });
});

describe("listTasks", () => {
  it("sends the statuses as a comma-separated list", async () => {
    const s = stub(200, [task]);
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch });
    expect(await client.listTasks(VENUE, ["open", "escalated"])).toEqual([task]);
    expect(s.calls[0]?.url).toBe(`http://h/api/venues/${VENUE}/tasks?status=open,escalated`);
  });

  it("sends limit, since and before only when given", async () => {
    const s = stub(200, [task]);
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch });
    await client.listTasks(VENUE, ["done", "cancelled"], { limit: 50, before: "2026-01-01T10:00:00Z", beforeId: "t1" });
    expect(s.calls[0]?.url).toBe(
      `http://h/api/venues/${VENUE}/tasks?status=done,cancelled&limit=50&before=2026-01-01T10%3A00%3A00Z&beforeId=t1`,
    );
    await client.listTasks(VENUE, ["done"], { since: "2026-01-01T00:00:00Z" });
    expect(s.calls[1]?.url).toBe(`http://h/api/venues/${VENUE}/tasks?status=done&since=2026-01-01T00%3A00%3A00Z`);
  });

  it("throws bad_request for invalid_status", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: stub(400, { error: "invalid_status" }).fetch });
    await expect(client.listTasks(VENUE, ["open"])).rejects.toMatchObject({
      kind: "bad_request",
      message: "invalid_status",
    });
  });
});

describe("acceptTask", () => {
  it("POSTs without a body (the session names the user) and returns the updated task on 200", async () => {
    const accepted: Task = { ...task, status: "accepted", acceptedBy: ARTA, acceptedAt: "2026-10-31T09:20:00Z" };
    const s = stub(200, accepted);
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch });
    expect(await client.acceptTask(TASK_ID)).toEqual({ ok: true, task: accepted });
    expect(s.calls[0]).toEqual({
      url: `http://h/api/tasks/${TASK_ID}/accept`,
      method: "POST",
      body: undefined,
    });
  });

  it("maps 409 to already_accepted with the colleague's id", async () => {
    const colleague = "00000000-0000-4000-8000-000000000102";
    const client = createClient({
      baseUrl: "http://h",
      fetch: stub(409, { error: "already_accepted", acceptedBy: colleague }).fetch,
    });
    expect(await client.acceptTask(TASK_ID)).toEqual({
      ok: false,
      reason: "already_accepted",
      acceptedBy: colleague,
    });
  });

  it("maps 409 without a usable body to acceptedBy null", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: stub(409, undefined).fetch });
    expect(await client.acceptTask(TASK_ID)).toEqual({
      ok: false,
      reason: "already_accepted",
      acceptedBy: null,
    });
  });

  it.each([
    [404, { error: "task_not_found" }, "not_found"],
    [401, { error: "unauthorized" }, "unauthorized"],
    [403, { error: "forbidden" }, "forbidden"],
    [400, { error: "invalid_body" }, "bad_request"],
    [500, undefined, "server"],
    [503, { error: "x" }, "server"],
  ] as const)("maps %i to %s", async (status, body, reason) => {
    const client = createClient({ baseUrl: "http://h", fetch: stub(status, body).fetch });
    expect(await client.acceptTask(TASK_ID)).toEqual({ ok: false, reason });
  });

  it("maps a rejected fetch to network", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: failing() });
    expect(await client.acceptTask(TASK_ID)).toEqual({ ok: false, reason: "network" });
  });

  it("treats a 200 with an unreadable body as server", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: stub(200, undefined).fetch });
    expect(await client.acceptTask(TASK_ID)).toEqual({ ok: false, reason: "server" });
  });

  it("reports a timeout as network", async () => {
    const hang: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const client = createClient({ baseUrl: "http://h", fetch: hang, timeoutMs: 10 });
    expect(await client.acceptTask(TASK_ID)).toEqual({ ok: false, reason: "network" });
  });
});

describe("listAcceptedBy", () => {
  it("asks for accepted tasks and keeps only the staff member's", async () => {
    const colleague = "00000000-0000-4000-8000-000000000102";
    const mine: Task = { ...task, status: "accepted", acceptedBy: ARTA };
    const theirs: Task = { ...task, id: "other", status: "accepted", acceptedBy: colleague };
    const s = stub(200, [theirs, mine]);
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch });
    expect(await client.listAcceptedBy(VENUE, ARTA)).toEqual([mine]);
    expect(s.calls[0]?.url).toBe(`http://h/api/venues/${VENUE}/tasks?status=accepted`);
  });
});

describe("doneTask", () => {
  it("POSTs without a body (the session names the user) and returns the finished task on 200", async () => {
    const done: Task = { ...task, status: "done", acceptedBy: ARTA, doneAt: "2026-10-31T09:30:00Z", doneBy: ARTA };
    const s = stub(200, done);
    const client = createClient({ baseUrl: "http://h", fetch: s.fetch });
    expect(await client.doneTask(TASK_ID)).toEqual({ ok: true, task: done });
    expect(s.calls[0]).toEqual({
      url: `http://h/api/tasks/${TASK_ID}/done`,
      method: "POST",
      body: undefined,
    });
  });

  it("maps 409 accepted_by_other with the holder", async () => {
    const colleague = "00000000-0000-4000-8000-000000000102";
    const client = createClient({
      baseUrl: "http://h",
      fetch: stub(409, { error: "accepted_by_other", status: "accepted", acceptedBy: colleague }).fetch,
    });
    expect(await client.doneTask(TASK_ID)).toEqual({
      ok: false,
      reason: "accepted_by_other",
      status: "accepted",
      acceptedBy: colleague,
    });
  });

  it("maps 409 not_accepted with the task's status", async () => {
    const client = createClient({
      baseUrl: "http://h",
      fetch: stub(409, { error: "not_accepted", status: "open", acceptedBy: null }).fetch,
    });
    expect(await client.doneTask(TASK_ID)).toEqual({
      ok: false,
      reason: "not_accepted",
      status: "open",
      acceptedBy: null,
    });
  });

  it("maps a 409 without a usable body to not_accepted with nothing known", async () => {
    const client = createClient({ baseUrl: "http://h", fetch: stub(409, undefined).fetch });
    expect(await client.doneTask(TASK_ID)).toEqual({
      ok: false,
      reason: "not_accepted",
      status: null,
      acceptedBy: null,
    });
  });

  it.each([
    [404, { error: "task_not_found" }, "not_found"],
    [401, { error: "unauthorized" }, "unauthorized"],
    [403, { error: "forbidden" }, "forbidden"],
    [400, { error: "invalid_body" }, "bad_request"],
    [500, undefined, "server"],
  ] as const)("maps %i to %s", async (status, body, reason) => {
    const client = createClient({ baseUrl: "http://h", fetch: stub(status, body).fetch });
    expect(await client.doneTask(TASK_ID)).toEqual({ ok: false, reason });
  });

  it("maps a rejected fetch to network and an unreadable 200 to server", async () => {
    expect(await createClient({ baseUrl: "http://h", fetch: failing() }).doneTask(TASK_ID)).toEqual({
      ok: false,
      reason: "network",
    });
    const client = createClient({ baseUrl: "http://h", fetch: stub(200, undefined).fetch });
    expect(await client.doneTask(TASK_ID)).toEqual({ ok: false, reason: "server" });
  });
});
