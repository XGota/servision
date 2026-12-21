import { fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import type { DataChangedEvent, Table, Task, VenueEvent } from "@servision/api-client";
import AlertsRoute from "../app/alerts.tsx";
import RootLayout from "../app/_layout.tsx";
import FloorRoute from "../app/floor.tsx";
import Index from "../app/index.tsx";
import MenuRoute from "../app/menu.tsx";
import SettingsRoute from "../app/settings.tsx";
import StaffRoute from "../app/staff.tsx";
import TasksRoute from "../app/tasks.tsx";
import TodayRoute from "../app/today.tsx";
import { createDemoBackend, SIMULATED_GUEST_MAX_MS, SIMULATED_GUEST_MIN_MS, type DemoOptions } from "../demo/backend.ts";
import {
  DEMO_COLLEAGUE_ID,
  DEMO_OWNER_ID,
  DEMO_OWNER_TOKEN,
  DEMO_STAFF_TOKEN,
  DEMO_VENUE_ID,
  DEMO_WAITER_ID,
  demoId,
} from "../demo/state.ts";

// The UI part runs the real api.ts, which only builds the in-memory venue when the demo flag is on.
jest.mock("../config.ts", () => ({ ...jest.requireActual("../config.ts"), DEMO: true }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

const mockSecure = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecure.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecure.delete(key);
  }),
}));

const V = DEMO_VENUE_ID;
const OPEN = ["open", "escalated"] as const;

/** A demo venue with no waiting and a fixed "random", signed in as nobody until a test says who. */
function setup(options: DemoOptions = {}) {
  const session = { token: null as string | null };
  const onUnauthorized = jest.fn();
  const backend = createDemoBackend({
    getToken: () => session.token,
    onUnauthorized,
    delayMs: () => 0,
    random: () => 0,
    ...options,
  });
  const { client } = backend;
  const asWaiter = () => {
    session.token = DEMO_STAFF_TOKEN;
  };
  const asOwner = () => {
    session.token = DEMO_OWNER_TOKEN;
  };
  const events: VenueEvent[] = [];
  const data: DataChangedEvent[] = [];
  const statuses: string[] = [];
  const unsubscribe = backend.openFeed(V, {
    onEvent: (e) => events.push(e),
    onDataChanged: (e) => data.push(e),
    onStatus: (s) => statuses.push(s),
  });
  const table = async (name: string): Promise<Table> => (await client.listTables(V)).find((t) => t.name === name)!;
  const openTask = async (type: Task["type"], tableName: string): Promise<Task> =>
    (await client.listTasks(V, OPEN)).find((t) => t.type === type && t.tableName === tableName)!;
  /** The feed events as short strings, and forget them. */
  const drain = () => events.splice(0).map((e) => {
    switch (e.type) {
      case "task.upserted":
        return `upsert ${e.task.type} ${e.task.tableName} ${e.task.priority}`;
      case "task.removed":
        return `removed ${e.reason}`;
      case "table.updated":
        return `table ${e.table.name} ${e.table.state}`;
    }
  });
  return { backend, client, session, onUnauthorized, asWaiter, asOwner, events, data, statuses, unsubscribe, table, openTask, drain };
}

describe("demo backend", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  describe("sign-in and session", () => {
    it("signs any venue code and PIN in as the waiter, and any email and password in as the owner", async () => {
      const { client } = setup();
      const staff = await client.loginStaff({ venueCode: "whatever", pin: "0000" });
      expect(staff.ok && staff.login).toMatchObject({
        token: DEMO_STAFF_TOKEN,
        session: { kind: "staff", admin: false, venueId: V },
        user: { id: DEMO_WAITER_ID, displayName: "Arta Krasniqi" },
        memberships: [{ venueId: V, role: "waiter" }],
      });
      expect(staff.ok && staff.login.sections.map((s) => s.name)).toEqual(["Salla"]);

      const owner = await client.loginOwner({ email: "anyone@example.com", password: "x" });
      expect(owner.ok && owner.login).toMatchObject({
        token: DEMO_OWNER_TOKEN,
        session: { kind: "user", venueId: null },
        user: { id: DEMO_OWNER_ID },
        memberships: [{ venueId: V, role: "owner" }],
      });
    });

    it("refuses empty fields like a bad request", async () => {
      const { client } = setup();
      expect(await client.loginStaff({ venueCode: " ", pin: "1234" })).toEqual({ ok: false, reason: "bad_request" });
      expect(await client.loginOwner({ email: "a@b.c", password: "" })).toEqual({ ok: false, reason: "bad_request" });
    });

    it("answers me() for the stored token, also after a restart (a fresh venue)", async () => {
      const first = setup();
      first.asWaiter();
      expect((await first.client.me()).user?.id).toBe(DEMO_WAITER_ID);

      const restarted = setup();
      restarted.session.token = DEMO_OWNER_TOKEN; // what secure storage still holds
      const me = await restarted.client.me();
      expect(me.user).toMatchObject({ id: DEMO_OWNER_ID, displayName: "Drita Morina" });
      expect(me.session.kind).toBe("user");
    });

    it("treats an unknown token as a 401 and tells the app, but not when there is no token", async () => {
      const { client, session, onUnauthorized } = setup();
      session.token = "somebody-elses-token";
      await expect(client.me()).rejects.toMatchObject({ name: "ApiError", kind: "unauthorized", status: 401 });
      expect(onUnauthorized).toHaveBeenCalledTimes(1);

      session.token = null;
      await expect(client.me()).rejects.toMatchObject({ kind: "unauthorized" });
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });

    it("logs out, changes an owner's password, and refuses it for staff", async () => {
      const { client, asOwner, asWaiter } = setup();
      expect(await client.logout()).toEqual({ ok: true });
      asOwner();
      expect(await client.changePassword({ currentPassword: "x", newPassword: "a-long-new-password" })).toEqual({ ok: true, sessionsRevoked: 0 });
      expect(await client.changePassword({ currentPassword: "x", newPassword: "short" })).toMatchObject({ ok: false, reason: "invalid_password" });
      asWaiter();
      expect(await client.changePassword({ currentPassword: "x", newPassword: "a-long-new-password" })).toMatchObject({ ok: false, reason: "forbidden" });
    });

    it("rejects the admin methods and pairing as not available in the demo", async () => {
      const { client } = setup();
      const unavailable = { name: "ApiError", message: "not_available_in_demo" };
      await expect(client.loginAdmin({ email: "a@b.c", password: "x", totp: "123456" })).rejects.toMatchObject(unavailable);
      await expect(client.adminListVenues()).rejects.toMatchObject(unavailable);
      await expect(client.adminImportMenu(V, "csv")).rejects.toMatchObject(unavailable);
      await expect(client.pairStation({ code: "ABCD2345", publicKeyPem: "pem", name: "Kasa" })).rejects.toMatchObject(unavailable);
    });

    it("waits 150 to 300 ms before answering unless told not to", async () => {
      const { client } = setup({ delayMs: undefined, random: Math.random });
      let answered = false;
      void client.health().then(() => {
        answered = true;
      });
      await jest.advanceTimersByTimeAsync(149);
      expect(answered).toBe(false);
      await jest.advanceTimersByTimeAsync(151);
      expect(answered).toBe(true);
    });
  });

  describe("the seeded venue", () => {
    it("has two areas, ten tables in mixed states and the open tasks of the brief", async () => {
      const { client, asWaiter } = setup();
      asWaiter();
      const tables = await client.listTables(V);
      expect(tables).toHaveLength(10);
      expect([...new Set(tables.map((t) => t.area))]).toEqual(["Salla", "Tarraca"]);
      expect(new Set(tables.map((t) => t.state))).toEqual(
        new Set(["free", "seated", "attended", "ordered", "bill_requested", "away", "needs_clearing"]),
      );

      const open = await client.listTasks(V, OPEN);
      expect(open.map((t) => `${t.type}@${t.tableName}`).sort()).toEqual(["bring_bill@T5", "call@T3", "clear@T6", "greet@T4"]);
      expect(open.find((t) => t.type === "call")).toMatchObject({ status: "escalated", priority: "high" });
      // listed in the REST order: priority first, then the most escalated
      expect(open.map((t) => t.priority)).toEqual(["high", "high", "medium", "low"]);

      const accepted = await client.listTasks(V, ["accepted"]);
      expect(accepted).toMatchObject([{ type: "confirm_order", acceptedBy: DEMO_COLLEAGUE_ID }]);
      expect(await client.listAcceptedBy(V, DEMO_WAITER_ID)).toEqual([]);
    });

    it("has a menu of four categories and sixteen items with e4 prices", async () => {
      const { client, asWaiter } = setup();
      asWaiter();
      const { categories } = await client.getMenu(V);
      expect(categories.map((c) => c.nameSq)).toEqual(["Kafe", "Pije", "Ushqim", "Ëmbëlsira"]);
      expect(categories.flatMap((c) => c.items)).toHaveLength(16);
      expect(categories[0]!.items[0]).toMatchObject({ nameSq: "Espresso", nameEn: "Espresso", priceE4: 8000, vatLetter: "E" });
    });

    it("has staff, sections, a station, QR codes, settings, Today and Alerts", async () => {
      const { client, asOwner } = setup();
      asOwner();
      const staff = await client.listStaff(V);
      expect(staff.map((m) => m.role)).toEqual(["owner", "manager", "waiter", "waiter", "waiter"]);
      expect(staff.find((m) => m.userId === DEMO_OWNER_ID)).toMatchObject({ hasPin: false });
      expect(staff.find((m) => m.userId === DEMO_WAITER_ID)).toMatchObject({ hasPin: true });
      expect(JSON.stringify(staff)).not.toContain("1234"); // PINs never leave

      const sections = await client.listSections(V);
      expect(sections.map((s) => [s.name, s.userName, s.tableIds.length])).toEqual([["Salla", "Arta Krasniqi", 6], ["Tarraca", "Blerim Hoxha", 4]]);

      expect(await client.getSettings(V)).toMatchObject({ name: "Kafe Liria", staffCode: "LIRIA", tableAlertMinutes: 10, escalationMs: { high: 60_000, medium: 120_000, low: 300_000 } });
      expect((await client.listQrCodes(V))[0]).toMatchObject({ tableName: "T1", area: "Salla", token: "liria-t1" });
      expect(await client.listStations(V)).toMatchObject([{ name: "Kasa 1", status: "online", revokedAt: null }]);

      const today = await client.getToday(V);
      expect(today).toMatchObject({ timezone: "Europe/Belgrade", orders: 38, items: 117, guestCalls: 14, billRequests: 19 });
      expect(today.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(today.timeToAccept.count).toBeGreaterThan(30);
      expect(today.timeToAccept.medianSeconds).toBeLessThan(today.timeToAccept.p90Seconds!);
      expect(await client.getToday(V, "2001-01-01")).toMatchObject({ date: "2001-01-01", orders: 0, timeToAccept: { count: 0, medianSeconds: null } });

      const alerts = await client.getAlerts(V);
      expect(alerts.escalatedTasks.map((t) => t.type).sort()).toEqual(["call", "clear"]);
      expect(alerts.tables).toMatchObject([{ tableName: "T6", state: "needs_clearing", minutes: 12 }]);
      expect(alerts.stations).toEqual([]);
    });

    it("answers 403 for another venue, and keeps managers' screens from waiters", async () => {
      const { client, asWaiter } = setup();
      asWaiter();
      await expect(client.listTables(demoId("a1", 2))).rejects.toMatchObject({ kind: "forbidden", status: 403 });
      await expect(client.listStaff(V)).rejects.toMatchObject({ kind: "forbidden" });
      await expect(client.getMenu(V)).resolves.toBeDefined(); // any member reads the menu
    });
  });

  describe("tasks", () => {
    it("accept then done on a greet: the seated table becomes attended", async () => {
      const { client, asWaiter, openTask, table, drain } = setup();
      asWaiter();
      const greet = await openTask("greet", "T4");
      expect((await table("T4")).state).toBe("seated");
      drain();

      const accepted = await client.acceptTask(greet.id);
      expect(accepted).toMatchObject({ ok: true, task: { status: "accepted", acceptedBy: DEMO_WAITER_ID } });
      expect(drain()).toEqual(["removed accepted"]);
      expect(await client.listAcceptedBy(V, DEMO_WAITER_ID)).toHaveLength(1);

      const done = await client.doneTask(greet.id);
      expect(done).toMatchObject({ ok: true, task: { status: "done", doneBy: DEMO_WAITER_ID } });
      expect(drain()).toEqual(["removed done", "table T4 attended"]);
      expect((await table("T4")).state).toBe("attended");
      expect(await client.listAcceptedBy(V, DEMO_WAITER_ID)).toEqual([]);
    });

    it("accept then done on a call: the table is untouched", async () => {
      const { client, asWaiter, openTask, table, drain } = setup();
      asWaiter();
      const call = await openTask("call", "T3");
      drain();
      expect(await client.acceptTask(call.id)).toMatchObject({ ok: true });
      expect(await client.doneTask(call.id)).toMatchObject({ ok: true });
      expect(drain()).toEqual(["removed accepted", "removed done"]);
      expect((await table("T3")).state).toBe("attended");
    });

    it("accept then done on a bill: the table needs clearing, other open tasks of it are cancelled, a clear task appears", async () => {
      const { client, asWaiter, openTask, table, drain } = setup();
      asWaiter();
      // a guest at the table calls the waiter while the bill is on its way
      expect(await client.guestCall("liria-t5")).toMatchObject({ ok: true, value: { tableState: "bill_requested" } });
      const call = await openTask("call", "T5");
      const bill = await openTask("bring_bill", "T5");
      drain();

      await client.acceptTask(bill.id);
      expect(await client.doneTask(bill.id)).toMatchObject({ ok: true, task: { status: "done" } });
      expect(drain()).toEqual(["removed accepted", "upsert clear T5 low", "removed done", "removed cancelled", "table T5 needs_clearing"]);

      expect((await table("T5")).state).toBe("needs_clearing");
      const open = await client.listTasks(V, OPEN);
      expect(open.find((t) => t.id === call.id)).toBeUndefined();
      expect(open.find((t) => t.type === "clear" && t.tableName === "T5")).toMatchObject({ priority: "low", status: "open" });
      expect(await client.listTasks(V, ["cancelled"])).toMatchObject([{ id: call.id }]);
      // the tab is closed: a photographed QR can no longer order or call
      expect(await client.guestCall("liria-t5")).toEqual({ ok: false, reason: "table_closed" });
    });

    it("accept then done on a clear: the table is free again and leaves the alerts", async () => {
      const { client, asWaiter, asOwner, openTask, table, drain } = setup();
      asWaiter();
      const clear = await openTask("clear", "T6");
      drain();
      await client.acceptTask(clear.id);
      await client.doneTask(clear.id);
      expect(drain()).toEqual(["removed accepted", "removed done", "table T6 free"]);
      expect((await table("T6")).state).toBe("free");
      asOwner();
      expect((await client.getAlerts(V)).tables).toEqual([]);
      expect((await client.getAlerts(V)).escalatedTasks.map((t) => t.type)).toEqual(["call"]);
    });

    it("accept then done on a confirm_order: the table stays ordered", async () => {
      const { client, asWaiter, table, drain } = setup();
      asWaiter();
      const menu = await client.getMenu(V);
      const espresso = menu.categories[0]!.items[0]!;
      const order = await client.guestOrder("liria-t1", [{ menuItemId: espresso.id, quantity: 2 }]);
      expect(order).toMatchObject({ ok: true, value: { totalE4: 16_000, tableState: "ordered" } });
      expect(drain()).toEqual(["upsert greet T1 medium", "upsert confirm_order T1 medium", "table T1 ordered"]);
      const confirm = (await client.listTasks(V, OPEN)).find((t) => t.type === "confirm_order")!;

      await client.acceptTask(confirm.id);
      await client.doneTask(confirm.id);
      expect(drain()).toEqual(["removed accepted", "removed done"]);
      expect((await table("T1")).state).toBe("ordered");

      expect(await client.guestOrder("liria-t1", [{ menuItemId: "nope", quantity: 1 }])).toEqual({ ok: false, reason: "unknown_menu_item" });
      expect(await client.guestOrder("liria-t1", [])).toEqual({ ok: false, reason: "invalid_order" });
      expect(await client.guestCall("no-such-table")).toEqual({ ok: false, reason: "not_found" });
    });

    it("refuses a second accept with who holds the task, like the 409 of the backend", async () => {
      const { client, asWaiter, asOwner, openTask } = setup();
      asWaiter();
      const greet = await openTask("greet", "T4");
      expect(await client.acceptTask(greet.id)).toMatchObject({ ok: true });
      asOwner();
      expect(await client.acceptTask(greet.id)).toEqual({ ok: false, reason: "already_accepted", acceptedBy: DEMO_WAITER_ID });
      expect(await client.doneTask(greet.id)).toEqual({ ok: false, reason: "accepted_by_other", status: "accepted", acceptedBy: DEMO_WAITER_ID });

      // the task a colleague already holds
      const held = (await client.listTasks(V, ["accepted"])).find((t) => t.acceptedBy === DEMO_COLLEAGUE_ID)!;
      asWaiter();
      expect(await client.acceptTask(held.id)).toEqual({ ok: false, reason: "already_accepted", acceptedBy: DEMO_COLLEAGUE_ID });
    });

    it("refuses done on a task that is not accepted, and answers not_found for an unknown task", async () => {
      const { client, asWaiter, openTask } = setup();
      asWaiter();
      const call = await openTask("call", "T3");
      expect(await client.doneTask(call.id)).toEqual({ ok: false, reason: "not_accepted", status: "escalated", acceptedBy: null });
      expect(await client.acceptTask("nope")).toEqual({ ok: false, reason: "not_found" });
      expect(await client.doneTask("nope")).toEqual({ ok: false, reason: "not_found" });
    });

    it("returns task failures instead of throwing when the session is gone", async () => {
      const { client, session, onUnauthorized } = setup();
      session.token = "stale";
      expect(await client.acceptTask("x")).toEqual({ ok: false, reason: "unauthorized" });
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });

    it("a bill asked at a seated table passes through ordered; a second ask returns the same task", async () => {
      const { client, drain } = setup();
      drain();
      const first = await client.guestBill("liria-t4");
      expect(first).toMatchObject({ ok: true, value: { tableState: "bill_requested" } });
      expect(drain()).toEqual(["upsert bring_bill T4 high", "table T4 bill_requested"]);
      const second = await client.guestBill("liria-t4");
      expect(second.ok && second.value.task.id).toBe(first.ok && first.value.task.id);
      expect(drain()).toEqual([]);
    });
  });

  describe("table override", () => {
    it("lets the owner force a state, emitting the table, and cancels the open tasks when the visit ends", async () => {
      const { client, asOwner, openTask, table, drain } = setup();
      asOwner();
      const bill = await openTask("bring_bill", "T5");
      drain();
      expect(await client.overrideTable((await table("T5")).id, "free")).toMatchObject({ name: "T5", state: "free" });
      expect(drain()).toEqual(["removed cancelled", "table T5 free"]);
      expect((await client.listTasks(V, OPEN)).find((t) => t.id === bill.id)).toBeUndefined();

      // the same state again changes nothing and says nothing
      await client.overrideTable((await table("T5")).id, "free");
      expect(drain()).toEqual([]);

      // a new visit begins when a free table is overridden to an occupied state
      expect(await client.overrideTable((await table("T1")).id, "seated")).toMatchObject({ state: "seated" });
      expect(drain()).toEqual(["table T1 seated"]);
    });

    it("keeps the time a table entered a state moving forward, so the store never drops the update", async () => {
      const { client, asOwner, table } = setup({ now: () => Date.now() });
      asOwner();
      jest.setSystemTime(new Date("2030-01-01T10:00:00Z"));
      const t1 = await client.overrideTable((await table("T1")).id, "seated");
      jest.setSystemTime(new Date("2030-01-01T10:05:00Z"));
      const t2 = await client.overrideTable(t1.id, "ordered");
      expect(Date.parse(t2.since)).toBeGreaterThan(Date.parse(t1.since));
    });

    it("is for owners and managers, and never to away", async () => {
      const { client, asWaiter, asOwner, table } = setup();
      asWaiter();
      const t1 = await table("T1");
      await expect(client.overrideTable(t1.id, "seated")).rejects.toMatchObject({ kind: "forbidden" });
      asOwner();
      await expect(client.overrideTable(t1.id, "away" as never)).rejects.toMatchObject({ message: "invalid_state" });
      await expect(client.overrideTable("nope", "free")).rejects.toMatchObject({ kind: "not_found", message: "table_not_found" });
    });
  });

  describe("owner changes", () => {
    it("edits the menu and tells the feed to reload it", async () => {
      const { client, asOwner, data } = setup();
      asOwner();
      const category = await client.createCategory(V, { nameSq: "Të ngrohta", nameEn: "Hot" });
      const item = await client.createItem(V, { categoryId: category.id, nameSq: "Supë", priceE4: 40_000, vatLetter: "D" });
      expect(item).toMatchObject({ available: true, nameEn: null, sortOrder: 0 });
      await client.updateItem(V, item.id, { priceE4: 45_000, available: false, nameEn: "Soup" });
      await client.updateCategory(V, category.id, { nameEn: null });
      expect((await client.getMenu(V)).categories.find((c) => c.id === category.id)).toMatchObject({
        nameEn: null,
        items: [{ nameSq: "Supë", nameEn: "Soup", priceE4: 45_000, available: false }],
      });
      await client.deleteItem(V, item.id);
      await client.deleteCategory(V, category.id);
      expect((await client.getMenu(V)).categories).toHaveLength(4);
      expect(data).toHaveLength(6);
      expect(new Set(data.map((e) => e.type))).toEqual(new Set(["menu.changed"]));
    });

    it("answers the backend's validation codes", async () => {
      const { client, asOwner } = setup();
      asOwner();
      const [kafe] = (await client.getMenu(V)).categories;
      await expect(client.createItem(V, { categoryId: kafe!.id, nameSq: "X", priceE4: -1, vatLetter: "E" })).rejects.toMatchObject({ kind: "bad_request", message: "invalid_priceE4" });
      await expect(client.createItem(V, { categoryId: kafe!.id, nameSq: " ", priceE4: 1, vatLetter: "E" })).rejects.toMatchObject({ message: "invalid_nameSq" });
      await expect(client.createItem(V, { categoryId: "nope", nameSq: "X", priceE4: 1, vatLetter: "E" })).rejects.toMatchObject({ message: "invalid_categoryId" });
      await expect(client.updateItem(V, "nope", { priceE4: 1 })).rejects.toMatchObject({ kind: "not_found", message: "item_not_found" });
      await expect(client.deleteCategory(V, "nope")).rejects.toMatchObject({ kind: "not_found" });
    });

    it("manages staff: PIN rules, the owner is untouchable, disabling frees the PIN and the section", async () => {
      const { client, asOwner, asWaiter } = setup();
      asOwner();
      await expect(client.addStaff(V, { displayName: "Dua", role: "waiter", pin: "1234" })).rejects.toMatchObject({ kind: "conflict", message: "pin_in_use" });
      await expect(client.addStaff(V, { displayName: "Dua", role: "waiter", pin: "12" })).rejects.toMatchObject({ message: "invalid_pin" });
      const dua = await client.addStaff(V, { displayName: "Dua Kelmendi", role: "waiter", pin: "9999", phone: "" });
      expect(dua).toMatchObject({ role: "waiter", hasPin: true, disabled: false, phone: null });
      await expect(client.setStaffPin(V, DEMO_OWNER_ID, "4321")).rejects.toMatchObject({ kind: "conflict", message: "cannot_modify_owner" });

      const sectionsBefore = await client.listSections(V);
      const salla = sectionsBefore.find((s) => s.name === "Salla")!;
      expect(await client.disableStaff(V, DEMO_WAITER_ID)).toMatchObject({ disabled: true });
      expect((await client.listSections(V)).find((s) => s.id === salla.id)).toMatchObject({ userId: null, userName: null });
      await expect(client.setStaffPin(V, DEMO_WAITER_ID, "7777")).rejects.toMatchObject({ message: "staff_disabled" });
      // Arta's old PIN is free for somebody else now
      await expect(client.addStaff(V, { displayName: "Flaka", role: "waiter", pin: "1234" })).resolves.toBeDefined();
      expect(await client.enableStaff(V, DEMO_WAITER_ID)).toMatchObject({ disabled: false, hasPin: false });

      asWaiter();
      await expect(client.addStaff(V, { displayName: "Y", role: "waiter", pin: "5555" })).rejects.toMatchObject({ kind: "forbidden" });
    });

    it("lets the owner add a manager and set the manager's PIN", async () => {
      const { client, asOwner } = setup();
      asOwner();
      const manager = await client.addStaff(V, { displayName: "Mimoza Rama", role: "manager", pin: "8080" });
      expect(manager).toMatchObject({ role: "manager", hasPin: true });
      expect(await client.setStaffPin(V, manager.userId, "8081")).toMatchObject({ role: "manager", hasPin: true });
      expect((await client.listStaff(V)).filter((m) => m.role === "manager")).toHaveLength(2);
    });

    it("manages sections", async () => {
      const { client, asOwner } = setup();
      asOwner();
      const [salla, tarraca] = await client.listSections(V);
      await expect(client.createSection(V, { name: "Salla" })).rejects.toMatchObject({ kind: "conflict", message: "section_exists" });
      await expect(client.createSection(V, { name: "Bar", userId: "nobody" })).rejects.toMatchObject({ message: "invalid_userId" });
      await expect(client.createSection(V, { name: "Bar", tableIds: ["nope"] })).rejects.toMatchObject({ message: "invalid_tableIds" });
      const bar = await client.createSection(V, { name: "Banaku", userId: DEMO_COLLEAGUE_ID, tableIds: tarraca!.tableIds.slice(0, 2) });
      expect(bar).toMatchObject({ userName: "Blerim Hoxha" });
      expect(bar.tableIds).toHaveLength(2);
      expect(await client.updateSection(V, bar.id, { userId: null, tableIds: [] })).toMatchObject({ userId: null, userName: null, tableIds: [] });
      await expect(client.updateSection(V, bar.id, { name: salla!.name })).rejects.toMatchObject({ message: "section_exists" });
      await client.deleteSection(V, bar.id);
      await expect(client.deleteSection(V, bar.id)).rejects.toMatchObject({ kind: "not_found", message: "section_not_found" });
    });

    it("changes the settings and tells the feed; a null threshold returns to the default", async () => {
      const { client, asOwner, data } = setup();
      asOwner();
      const updated = await client.updateSettings(V, { name: "Kafe Diella", languages: ["sq"], tableAlertMinutes: 5, escalationMs: { high: 30_000 } });
      expect(updated).toMatchObject({ name: "Kafe Diella", languages: ["sq"], tableAlertMinutes: 5, escalationMs: { high: 30_000, medium: 120_000, low: 300_000 } });
      expect((await client.me()).memberships[0]!.venueName).toBe("Kafe Diella");
      expect((await client.updateSettings(V, { escalationMs: { high: null } })).escalationMs.high).toBe(60_000);
      expect(data.map((e) => e.type)).toEqual(["config.changed", "config.changed"]);
      await expect(client.updateSettings(V, { tableAlertMinutes: 0 })).rejects.toMatchObject({ message: "invalid_tableAlertMinutes" });
      await expect(client.updateSettings(V, { languages: ["sq", "sq"] })).rejects.toMatchObject({ message: "invalid_languages" });
      await expect(client.updateSettings(V, { escalationMs: { low: 5 } })).rejects.toMatchObject({ message: "invalid_low" });
    });

    it("rotates the staff code and a table's QR code", async () => {
      const { client, asOwner } = setup({ random: () => 0.5 });
      asOwner();
      const { staffCode } = await client.rotateStaffCode(V);
      expect(staffCode).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
      expect(staffCode).not.toBe("LIRIA");
      expect((await client.getSettings(V)).staffCode).toBe(staffCode);

      const t1 = (await client.listTables(V))[0]!;
      const qr = await client.rotateQrCode(V, t1.id);
      expect(qr).toMatchObject({ tableId: t1.id, tableName: "T1" });
      expect(qr.token).toMatch(/^[0-9a-f]{32}$/);
      await expect(client.guestView("liria-t1")).rejects.toMatchObject({ kind: "not_found" });
      expect((await client.guestView(qr.token)).table).toEqual({ id: t1.id, name: "T1" });
    });

    it("issues a pairing code for 15 minutes and revokes the station, for the owner only", async () => {
      const { client, asOwner, asWaiter } = setup({ now: () => Date.now() });
      jest.setSystemTime(new Date("2030-01-01T10:00:00Z"));
      asOwner();
      const pairing = await client.createPairingCode(V);
      expect(pairing.code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
      expect(pairing.expiresAt).toBe("2030-01-01T10:15:00.000Z");

      const [station] = await client.listStations(V);
      const revoked = await client.revokeStation(V, station!.id);
      expect(revoked).toMatchObject({ status: "revoked", revokedAt: "2030-01-01T10:00:00.000Z" });
      expect(await client.revokeStation(V, station!.id)).toMatchObject({ status: "revoked" });
      await expect(client.revokeStation(V, "nope")).rejects.toMatchObject({ kind: "not_found" });
      expect((await client.getAlerts(V)).stations).toEqual([]);

      asWaiter();
      await expect(client.createPairingCode(V)).rejects.toMatchObject({ kind: "forbidden" });
    });

    it("counts what happens in Today", async () => {
      const { client, asOwner, openTask } = setup();
      asOwner();
      const before = await client.getToday(V);
      await client.guestCall("liria-t2");
      await client.guestBill("liria-t2");
      const bill = await openTask("bring_bill", "T2");
      await client.acceptTask(bill.id);
      await client.doneTask(bill.id);
      const after = await client.getToday(V);
      expect(after.guestCalls).toBe(before.guestCalls + 1);
      expect(after.billRequests).toBe(before.billRequests + 1);
      expect(after.tablesTurned).toBe(before.tablesTurned + 1);
      expect(after.timeToAccept.count).toBe(before.timeToAccept.count + 1);
    });
  });

  describe("the feed and the simulated guests", () => {
    it("reports connecting, then open straight away", async () => {
      const { statuses } = setup();
      expect(statuses).toEqual(["connecting"]);
      await Promise.resolve();
      expect(statuses).toEqual(["connecting", "open"]);
    });

    it("never reports open to a subscriber that left at once", async () => {
      const { backend } = setup();
      const statuses: string[] = [];
      backend.openFeed(V, { onEvent: () => {}, onStatus: (s) => statuses.push(s) })();
      await Promise.resolve();
      expect(statuses).toEqual(["connecting"]);
    });

    it("brings a new request to a suitable table every 40 to 70 seconds, as task.upserted and table.updated", async () => {
      // random 0: the first kind (a party sits down) at the first free table, after the shortest wait
      const { client, asWaiter, events } = setup();
      asWaiter();
      events.length = 0;
      await jest.advanceTimersByTimeAsync(SIMULATED_GUEST_MIN_MS - 1);
      expect(events).toEqual([]);
      await jest.advanceTimersByTimeAsync(1);
      expect(events.map((e) => e.type)).toEqual(["task.upserted", "table.updated"]);
      expect(events[0]).toMatchObject({ task: { type: "greet", tableName: "T1", status: "open" } });
      expect(events[1]).toMatchObject({ table: { name: "T1", state: "seated" } });
      expect((await client.listTasks(V, OPEN)).some((t) => t.tableName === "T1" && t.type === "greet")).toBe(true);
    });

    it("asks for the bill or calls the waiter at an occupied table, without duplicating an unfinished request", async () => {
      // random near 1: the last kind (a bill), at the last table that fits; then a call, then the next bill...
      const { client, asWaiter, events, drain } = setup({ random: () => 0.999 });
      asWaiter();
      events.length = 0;
      await jest.advanceTimersByTimeAsync(SIMULATED_GUEST_MAX_MS);
      expect(drain()).toEqual(["upsert bring_bill T10 high", "table T10 bill_requested"]);
      await jest.advanceTimersByTimeAsync(SIMULATED_GUEST_MAX_MS * 3);
      const bills = (await client.listTasks(V, OPEN)).filter((t) => t.type === "bring_bill");
      expect(new Set(bills.map((t) => t.tableId)).size).toBe(bills.length);
    });

    it("keeps arriving, and stops when the feed is unsubscribed", async () => {
      const { events, unsubscribe } = setup({ random: () => 0.5 });
      events.length = 0;
      await jest.advanceTimersByTimeAsync(SIMULATED_GUEST_MAX_MS);
      const afterOne = events.length;
      expect(afterOne).toBeGreaterThan(0);
      await jest.advanceTimersByTimeAsync(SIMULATED_GUEST_MAX_MS);
      expect(events.length).toBeGreaterThan(afterOne);

      unsubscribe();
      expect(jest.getTimerCount()).toBe(0);
      const stopped = events.length;
      await jest.advanceTimersByTimeAsync(SIMULATED_GUEST_MAX_MS * 5);
      expect(events.length).toBe(stopped);
    });

    it("does not bury the waiter: it waits while eight tasks are unclaimed", async () => {
      const { client, asWaiter, events } = setup({ random: () => 0.5 });
      asWaiter();
      for (let i = 0; i < 40; i++) await jest.advanceTimersByTimeAsync(SIMULATED_GUEST_MAX_MS);
      expect((await client.listTasks(V, OPEN)).length).toBeLessThanOrEqual(8);
      const settled = events.length;
      await jest.advanceTimersByTimeAsync(SIMULATED_GUEST_MAX_MS * 3);
      expect(events.length).toBe(settled);
    });

    it("starts the timer with the first feed and stops it with the last", async () => {
      const { backend, unsubscribe } = setup();
      expect(jest.getTimerCount()).toBe(1);
      const second = backend.openFeed(V, { onEvent: () => {} });
      expect(jest.getTimerCount()).toBe(1);
      unsubscribe();
      expect(jest.getTimerCount()).toBe(1);
      second();
      expect(jest.getTimerCount()).toBe(0);
    });

    it("does not let a failing subscriber break the change", async () => {
      const { backend, client, asWaiter, openTask } = setup();
      asWaiter();
      backend.openFeed(V, {
        onEvent: () => {
          throw new Error("boom");
        },
      });
      const greet = await openTask("greet", "T4");
      await expect(client.acceptTask(greet.id)).resolves.toMatchObject({ ok: true });
    });
  });
});

// ---- the app on top of it ----

const routes = {
  _layout: RootLayout,
  index: Index,
  floor: FloorRoute,
  tasks: TasksRoute,
  today: TodayRoute,
  alerts: AlertsRoute,
  menu: MenuRoute,
  staff: StaffRoute,
  settings: SettingsRoute,
};

const TOKEN_KEY = "servision.session.token";

describe("the demo build in the app", () => {
  beforeEach(() => mockSecure.clear());

  it("explains the demo on the sign-in screen and signs a waiter in with any code and PIN", async () => {
    await renderRouter(routes, { initialUrl: "/" });
    expect((await screen.findByTestId("sign-in-demo-note")).props.children).toMatch(/demo pa server/);

    await fireEvent.press(screen.getByTestId("mode-staff"));
    await fireEvent.changeText(screen.getByTestId("input-venue-code"), "ABC");
    for (const digit of "0000") await fireEvent.press(screen.getByTestId(`pin-key-${digit}`));
    await fireEvent.press(screen.getByTestId("sign-in-submit"));

    // the seeded tasks arrive through the in-memory client; Arta accepts the greet at T4
    const accept = await screen.findByLabelText("Prano T4", undefined, { timeout: 3000 });
    expect(mockSecure.get(TOKEN_KEY)).toBe(DEMO_STAFF_TOKEN);
    await fireEvent.press(accept);
    await waitFor(() => expect(screen.getByLabelText("Kryer T4")).toBeTruthy(), { timeout: 3000 });
    await fireEvent.press(screen.getByLabelText("Kryer T4"));
    await waitFor(() => expect(screen.queryByLabelText("Kryer T4")).toBeNull(), { timeout: 3000 });
  });

  it("restores a stored demo token on relaunch without a sign-in", async () => {
    mockSecure.set(TOKEN_KEY, DEMO_OWNER_TOKEN);
    await renderRouter(routes, { initialUrl: "/" });
    expect(await screen.findByTestId("area-Salla", undefined, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByTestId("sign-in")).toBeNull();
  });
});
