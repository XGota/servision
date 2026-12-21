import type { Client, Table, Task, VenueEvent, VenueHandlers } from "@servision/api-client";
import { VenueStore, sortTasks } from "../live/VenueStore.ts";
import { table, task } from "./support.tsx";

jest.mock("../api.ts", () => ({ client: {}, openFeed: jest.fn() }));

const VENUE = "v";
const ME = "00000000-0000-4000-8000-000000000101";

type Api = Pick<Client, "listTasks" | "listTables" | "listAcceptedBy">;

/** A request whose response the test releases by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const started: VenueStore[] = [];

// A started store keeps timers alive (grace period, resync); stop them all so Jest can exit.
afterEach(() => {
  for (const store of started.splice(0)) store.stop();
});

function setup(api: Partial<Api> = {}) {
  let handlers!: VenueHandlers;
  const client: Api = {
    listTasks: jest.fn().mockResolvedValue([]),
    listTables: jest.fn().mockResolvedValue([]),
    listAcceptedBy: jest.fn().mockResolvedValue([]),
    ...api,
  };
  const store = new VenueStore({
    client,
    subscribe: (h) => {
      handlers = h;
      return () => {};
    },
    venueId: VENUE,
    staffId: ME,
  });
  started.push(store);
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    store,
    client,
    flush,
    event: (e: VenueEvent) => handlers.onEvent(e),
    status: (s: Parameters<NonNullable<VenueHandlers["onStatus"]>>[0]) => handlers.onStatus?.(s),
  };
}

const call = task({ id: "a" });
const bill = task({ id: "b", tableName: "T5", type: "bring_bill" });
const ids = (tasks: readonly Task[]) => tasks.map((x) => x.id).sort();

describe("sortTasks", () => {
  it("orders by priority, then escalation, then newest", () => {
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const list = [
      task({ id: "low", priority: "low", createdAt: at(1) }),
      task({ id: "med-old", priority: "medium", createdAt: at(9) }),
      task({ id: "high-new", createdAt: at(1) }),
      task({ id: "high-esc1", status: "escalated", escalationLevel: 1, createdAt: at(8) }),
      task({ id: "high-esc2", status: "escalated", escalationLevel: 2, createdAt: at(9) }),
      task({ id: "high-old", createdAt: at(5) }),
    ];
    expect(sortTasks(list).map((x) => x.id)).toEqual([
      "high-esc2",
      "high-esc1",
      "high-new",
      "high-old",
      "med-old",
      "low",
    ]);
  });
});

describe("VenueStore loads", () => {
  it("keeps a task that an event added while the load was in flight", async () => {
    const load = deferred<Task[]>();
    const s = setup({ listTasks: jest.fn().mockReturnValue(load.promise) });
    s.store.start();
    s.event({ type: "task.upserted", task: bill });
    load.resolve([call]); // the response predates the event
    await s.flush();
    expect(ids(s.store.getState().open)).toEqual(["a", "b"]);
    expect(s.store.getState().tasksStatus).toBe("ready");
  });

  it("drops a task that was removed locally while the load was in flight", async () => {
    const load = deferred<Task[]>();
    const s = setup({ listTasks: jest.fn().mockReturnValue(load.promise) });
    s.store.start();
    s.store.removeOpen("a");
    load.resolve([call, bill]);
    await s.flush();
    expect(ids(s.store.getState().open)).toEqual(["b"]);
  });

  it("takes back a task that a load started after the removal still lists as unclaimed, and then follows its upserts", async () => {
    const s = setup();
    s.store.start();
    await s.flush();
    s.store.removeOpen("a");
    s.event({ type: "task.upserted", task: call });
    expect(s.store.getState().open).toEqual([]);

    (s.client.listTasks as jest.Mock).mockResolvedValue([call]);
    await s.store.refreshTasks();
    expect(ids(s.store.getState().open)).toEqual(["a"]);

    s.event({ type: "task.upserted", task: { ...call, status: "escalated", escalationLevel: 1 } });
    expect(s.store.getState().open[0]?.escalationLevel).toBe(1);
  });

  it("does not let a load downgrade the escalation an event just delivered", async () => {
    const load = deferred<Task[]>();
    const s = setup({ listTasks: jest.fn().mockReturnValue(load.promise) });
    s.store.start();
    s.event({ type: "task.upserted", task: { ...call, status: "escalated", escalationLevel: 2 } });
    load.resolve([{ ...call, status: "escalated", escalationLevel: 1 }]);
    await s.flush();
    expect(s.store.getState().open[0]?.escalationLevel).toBe(2);
  });

  it("ignores an older response that arrives after a newer one", async () => {
    const first = deferred<Task[]>();
    const second = deferred<Task[]>();
    const s = setup({ listTasks: jest.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise) });
    s.store.start();
    void s.store.refreshTasks();
    second.resolve([bill]);
    await s.flush();
    first.resolve([call]);
    await s.flush();
    expect(ids(s.store.getState().open)).toEqual(["b"]);
  });

  it("keeps a task added to Mine while a load was in flight, and drops one finished meanwhile", async () => {
    const load = deferred<Task[]>();
    const mineA = { ...call, status: "accepted" as const, acceptedBy: ME };
    const mineB = { ...bill, status: "accepted" as const, acceptedBy: ME };
    const s = setup({ listAcceptedBy: jest.fn().mockReturnValue(load.promise) });
    s.store.start();
    s.store.addMine(mineA);
    load.resolve([mineB]);
    await s.flush();
    expect(ids(s.store.getState().mine)).toEqual(["a", "b"]);

    (s.client.listAcceptedBy as jest.Mock).mockReturnValue(Promise.resolve([mineA, mineB]));
    const refresh = s.store.refreshTasks();
    s.store.removeMine("a"); // done while that reload is out
    await refresh;
    expect(ids(s.store.getState().mine)).toEqual(["b"]);
  });

  it("removes a Mine task when a done event arrives, but not when an accepted event does", async () => {
    const mineA = { ...call, status: "accepted" as const, acceptedBy: ME };
    const s = setup({ listAcceptedBy: jest.fn().mockResolvedValue([mineA]) });
    s.store.start();
    await s.flush();
    s.event({ type: "task.removed", id: "a", reason: "accepted" });
    expect(ids(s.store.getState().mine)).toEqual(["a"]);
    s.event({ type: "task.removed", id: "a", reason: "done" });
    expect(s.store.getState().mine).toEqual([]);
  });

  it("puts a reopened task back on the board and out of Mine, but ignores stale upserts after done", async () => {
    const mineA = { ...call, status: "accepted" as const, acceptedBy: ME };
    const s = setup({ listAcceptedBy: jest.fn().mockResolvedValue([mineA]) });
    s.store.start();
    await s.flush();
    s.event({ type: "task.removed", id: "a", reason: "accepted" });
    expect(s.store.getState().open).toEqual([]);
    s.event({ type: "task.upserted", task: call });
    expect(ids(s.store.getState().open)).toEqual(["a"]);
    expect(s.store.getState().mine).toEqual([]);

    s.event({ type: "task.removed", id: "a", reason: "done" });
    s.event({ type: "task.upserted", task: { ...call, status: "done", acceptedBy: ME } });
    s.event({ type: "task.upserted", task: { ...call, status: "cancelled" } });
    expect(s.store.getState().open).toEqual([]);
  });

  it("still takes a reopening when the server's removal arrived before our own accept response", async () => {
    const s = setup();
    s.store.start();
    await s.flush();
    s.event({ type: "task.upserted", task: call });
    s.event({ type: "task.removed", id: "a", reason: "accepted" }); // the feed beats the accept response
    s.store.removeOpen("a"); // the accept response lands
    s.store.addMine({ ...call, status: "accepted", acceptedBy: ME });
    s.event({ type: "task.upserted", task: call }); // our account was disabled: back to open
    expect(ids(s.store.getState().open)).toEqual(["a"]);
    expect(s.store.getState().mine).toEqual([]);
  });

  it("moves a reopened task out of Mine when a load put it there and this phone never removed it", async () => {
    const mineA = { ...call, status: "accepted" as const, acceptedBy: ME };
    const s = setup({ listAcceptedBy: jest.fn().mockResolvedValue([mineA]) });
    s.store.start(); // e.g. after an app restart: the accept happened in an earlier run
    await s.flush();
    expect(ids(s.store.getState().mine)).toEqual(["a"]);
    s.event({ type: "task.upserted", task: call });
    expect(ids(s.store.getState().open)).toEqual(["a"]);
    expect(s.store.getState().mine).toEqual([]);
  });

  it("keeps a task we just accepted in Mine when an older upsert arrives before the server's removal", async () => {
    const s = setup();
    s.store.start();
    await s.flush();
    s.event({ type: "task.upserted", task: call });
    s.store.removeOpen("a"); // accept response
    s.store.addMine({ ...call, status: "accepted", acceptedBy: ME });
    s.event({ type: "task.upserted", task: { ...call, status: "escalated", escalationLevel: 1 } }); // delayed, pre-accept
    expect(s.store.getState().open).toEqual([]);
    expect(ids(s.store.getState().mine)).toEqual(["a"]);
  });

  it("forgets a confirmed removal once a load takes the task back, so a later delayed upsert stays out", async () => {
    const s = setup();
    s.store.start();
    await s.flush();
    s.event({ type: "task.removed", id: "a", reason: "accepted" });
    (s.client.listTasks as jest.Mock).mockResolvedValue([call]); // reopened, and the upsert was missed
    await s.store.refreshTasks();
    expect(ids(s.store.getState().open)).toEqual(["a"]);

    s.store.removeOpen("a"); // we accept it again; the server's task.removed has not arrived yet
    s.event({ type: "task.upserted", task: call }); // an older upsert, delayed behind the accept
    expect(s.store.getState().open).toEqual([]);
  });

  it("only flags a failed reload as stale once data is there, and reports an error before", async () => {
    const s = setup({ listTasks: jest.fn().mockRejectedValue(new Error("down")) });
    s.store.start();
    await s.flush();
    expect(s.store.getState().tasksStatus).toBe("error");

    (s.client.listTasks as jest.Mock).mockResolvedValue([call]);
    await s.store.retryTasks();
    expect(s.store.getState().tasksStatus).toBe("ready");

    (s.client.listTasks as jest.Mock).mockRejectedValue(new Error("down"));
    await s.store.refreshTasks();
    expect(s.store.getState()).toMatchObject({ tasksStatus: "ready", tasksStale: true, tasksRefreshing: false });
    expect(ids(s.store.getState().open)).toEqual(["a"]);
  });

  it("does not mark fresh data stale when an older, superseded load fails afterwards", async () => {
    const slow = deferred<Task[]>();
    const s = setup({
      listTasks: jest.fn().mockReturnValueOnce(slow.promise).mockResolvedValue([call]),
      listTables: jest.fn().mockReturnValueOnce(new Promise<Table[]>(() => {})).mockResolvedValue([]),
    });
    s.store.start();
    s.status("open"); // the reload answers while the first load is still out
    await s.flush();
    expect(s.store.getState()).toMatchObject({ tasksStatus: "ready", tasksStale: false });

    slow.reject(new Error("timeout"));
    await s.flush();
    expect(s.store.getState()).toMatchObject({ tasksStatus: "ready", tasksStale: false });
    expect(ids(s.store.getState().open)).toEqual(["a"]);
  });

  it("does not mark fresh tables stale when an older, superseded load fails afterwards", async () => {
    const slow = deferred<Table[]>();
    const s = setup({ listTables: jest.fn().mockReturnValueOnce(slow.promise).mockResolvedValue([]) });
    s.store.start();
    s.status("open");
    await s.flush();
    expect(s.store.getState().tablesStatus).toBe("ready");

    slow.reject(new Error("timeout"));
    await s.flush();
    expect(s.store.getState()).toMatchObject({ tablesStatus: "ready", tablesStale: false });
  });

  it("does not report an error when only a background reload fails during the first load", async () => {
    const first = deferred<Task[]>();
    const s = setup({ listTasks: jest.fn().mockReturnValueOnce(first.promise).mockRejectedValue(new Error("x")) });
    s.store.start();
    s.status("open"); // background reload fails at once
    await s.flush();
    expect(s.store.getState().tasksStatus).toBe("loading");
    first.resolve([call]);
    await s.flush();
    expect(s.store.getState().tasksStatus).toBe("ready");
  });
});

describe("VenueStore tables", () => {
  const SALLA = "00000000-0000-4000-8000-000000000011";
  const t1 = table(1, SALLA, "Salla", "free", 10);

  it("applies table.updated, inserts an unknown table and ignores an older update", async () => {
    const s = setup({ listTables: jest.fn().mockResolvedValue([t1]) });
    s.store.start();
    await s.flush();

    const seated: Table = { ...t1, state: "seated", since: new Date().toISOString() };
    s.event({ type: "table.updated", table: seated });
    expect(s.store.getState().tables[0]?.state).toBe("seated");

    s.event({ type: "table.updated", table: { ...t1, state: "free", since: new Date(Date.now() - 60_000).toISOString() } });
    expect(s.store.getState().tables[0]?.state).toBe("seated");

    s.event({ type: "table.updated", table: table(2, SALLA, "Salla", "ordered") });
    expect(s.store.getState().tables.map((x) => x.name)).toEqual(["T1", "T2"]);
  });

  it("keeps a newer table state from an event over an older load response", async () => {
    const load = deferred<Table[]>();
    const s = setup({ listTables: jest.fn().mockReturnValue(load.promise) });
    s.store.start();
    s.event({ type: "table.updated", table: { ...t1, state: "ordered", since: new Date().toISOString() } });
    load.resolve([t1]);
    await s.flush();
    expect(s.store.getState().tables[0]?.state).toBe("ordered");
  });
});

describe("VenueStore local table change and event subscribers", () => {
  const SALLA = "00000000-0000-4000-8000-000000000011";
  const t1 = table(1, SALLA, "Salla", "free", 10);

  it("takes an override answer at once, but not one older than what the store has", async () => {
    const s = setup({ listTables: jest.fn().mockResolvedValue([t1]) });
    s.store.start();
    await s.flush();

    s.store.setTable({ ...t1, state: "needs_clearing", since: new Date().toISOString() });
    expect(s.store.getState().tables[0]?.state).toBe("needs_clearing");
    s.store.setTable({ ...t1, state: "seated", since: new Date(Date.now() - 120_000).toISOString() });
    expect(s.store.getState().tables[0]?.state).toBe("needs_clearing");
  });

  it("tells subscribers about every feed event after applying it, until they unsubscribe", async () => {
    const s = setup({ listTables: jest.fn().mockResolvedValue([t1]) });
    s.store.start();
    await s.flush();
    const seen: string[] = [];
    const off = s.store.subscribeEvents((event) => {
      seen.push(`${event.type}:${s.store.getState().open.length}`);
    });

    s.event({ type: "task.upserted", task: call });
    s.event({ type: "table.updated", table: { ...t1, state: "seated", since: new Date().toISOString() } });
    off();
    s.event({ type: "task.removed", id: "a", reason: "accepted" });

    expect(seen).toEqual(["task.upserted:1", "table.updated:1"]);
  });
});

describe("VenueStore connection", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("raises the banner after an open connection drops, or after the 2 s grace", () => {
    const s = setup();
    s.store.start();
    expect(s.store.getState().offline).toBe(false);
    s.status("closed");
    expect(s.store.getState().offline).toBe(false);
    jest.advanceTimersByTime(2000);
    expect(s.store.getState().offline).toBe(true);
    s.status("open");
    expect(s.store.getState().offline).toBe(false);

    s.store.stop();
    s.store.start();
    s.status("open");
    s.status("closed");
    expect(s.store.getState().offline).toBe(true);
  });

  it("stops the resync timer and the feed on stop", () => {
    const s = setup();
    s.store.start();
    s.status("open");
    const calls = (s.client.listTasks as jest.Mock).mock.calls.length;
    s.store.stop();
    jest.advanceTimersByTime(120_000);
    expect((s.client.listTasks as jest.Mock).mock.calls.length).toBe(calls);
  });
});
