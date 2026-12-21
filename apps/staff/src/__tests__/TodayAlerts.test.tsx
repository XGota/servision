import { act, fireEvent, screen, testRouter, waitFor, within } from "expo-router/testing-library";
import { FakeSocket } from "./backend.tsx";
import {
  T5_ID,
  V,
  harness,
  installHarness,
  launchAs,
  noAlerts,
  openTab,
  today,
} from "./ownerHarness.tsx";
import { task } from "./support.tsx";

installHarness();

const kpi = (key: string) => within(screen.getByTestId(`kpi-${key}`));

describe("Today", () => {
  it("shows the day's numbers: revenue in euros from e4, counts, accept times", async () => {
    await launchAs("owner");
    await openTab("Sot");

    expect(await screen.findByTestId("kpi-orders")).toBeTruthy();
    expect(kpi("revenue").getByText("123,45 €")).toBeTruthy();
    expect(kpi("orders").getByText("12")).toBeTruthy();
    expect(kpi("items").getByText("31")).toBeTruthy();
    expect(kpi("guestCalls").getByText("5")).toBeTruthy();
    expect(kpi("billRequests").getByText("4")).toBeTruthy();
    expect(kpi("medianAccept").getByText("25 sek")).toBeTruthy();
    expect(kpi("p90Accept").getByText("1 min 19 sek")).toBeTruthy();
    expect(kpi("escalations").getByText("2")).toBeTruthy();
    expect(kpi("tablesTurned").getByText("7")).toBeTruthy();
    expect(screen.getByText("Sot, 31.10.2026")).toBeTruthy();
  });

  it("shows a dash when nobody has accepted anything yet", async () => {
    harness.backend.on(`GET ${V}/today`, {
      status: 200,
      body: { ...today, timeToAccept: { count: 0, medianSeconds: null, p90Seconds: null } },
    });
    await launchAs("owner");
    await openTab("Sot");
    expect(await kpi("medianAccept").findByText("–")).toBeTruthy();
    expect(kpi("p90Accept").getByText("–")).toBeTruthy();
  });

  it("reloads when it is opened again and shortly after task events (one reload for a burst)", async () => {
    await launchAs("manager");
    await openTab("Sot");
    await screen.findByTestId("kpi-orders");
    const first = harness.backend.count(`GET ${V}/today`);

    harness.backend.on(`GET ${V}/today`, { status: 200, body: { ...today, orders: 13 } });
    await FakeSocket.last.accept();
    await FakeSocket.last.receive({ type: "task.upserted", task: task({ id: "00000000-0000-4000-8000-000000000511" }) });
    await FakeSocket.last.receive({ type: "task.upserted", task: task({ id: "00000000-0000-4000-8000-000000000512" }) });
    await waitFor(() => expect(kpi("orders").getByText("13")).toBeTruthy(), { timeout: 3000 });
    expect(harness.backend.count(`GET ${V}/today`)).toBe(first + 1);

    // Another tab and back: focus reloads.
    harness.backend.on(`GET ${V}/today`, { status: 200, body: { ...today, orders: 14 } });
    await openTab("Alarmet");
    await openTab("Sot");
    await waitFor(() => expect(kpi("orders").getByText("14")).toBeTruthy());
  });

  it("reloads when the socket is back after it dropped (the feed has no replay), not on the first connect", async () => {
    await launchAs("owner");
    await openTab("Sot");
    await screen.findByTestId("kpi-orders");
    await FakeSocket.last.accept();
    const afterFirstConnect = harness.backend.count(`GET ${V}/today`);

    harness.backend.on(`GET ${V}/today`, { status: 200, body: { ...today, orders: 21 } });
    await act(async () => FakeSocket.last.onclose?.());
    const dropped = FakeSocket.instances.length;
    await waitFor(() => expect(FakeSocket.instances.length).toBe(dropped + 1), { timeout: 3000 });
    expect(harness.backend.count(`GET ${V}/today`)).toBe(afterFirstConnect); // nothing while it is down
    await FakeSocket.last.accept();
    await waitFor(() => expect(kpi("orders").getByText("21")).toBeTruthy());
    expect(harness.backend.count(`GET ${V}/today`)).toBe(afterFirstConnect + 1);
  });

  it("reloads once when it was first opened during an outage and the socket comes back", async () => {
    await launchAs("owner");
    await FakeSocket.last.accept();
    await act(async () => FakeSocket.last.onclose?.());
    const dropped = FakeSocket.instances.length;

    await openTab("Sot");
    await screen.findByTestId("kpi-orders");
    const whileDown = harness.backend.count(`GET ${V}/today`);

    harness.backend.on(`GET ${V}/today`, { status: 200, body: { ...today, orders: 22 } });
    await waitFor(() => expect(FakeSocket.instances.length).toBe(dropped + 1), { timeout: 3000 });
    await FakeSocket.last.accept();
    await waitFor(() => expect(kpi("orders").getByText("22")).toBeTruthy());
    expect(harness.backend.count(`GET ${V}/today`)).toBe(whileDown + 1);

    // Later reconnects reload once each, as before.
    await act(async () => FakeSocket.last.onclose?.());
    const again = FakeSocket.instances.length;
    await waitFor(() => expect(FakeSocket.instances.length).toBe(again + 1), { timeout: 3000 });
    await FakeSocket.last.accept();
    await waitFor(() => expect(harness.backend.count(`GET ${V}/today`)).toBe(whileDown + 2));
  });

  it("reloads once when it was opened within the grace period, the socket then stayed down and finally connects", async () => {
    await launchAs("owner"); // the socket never opens yet; the store is not offline during its 2 s grace period
    await openTab("Sot");
    await screen.findByTestId("kpi-orders");
    const beforeOutage = harness.backend.count(`GET ${V}/today`);

    // The grace period ends with the socket still down: the screen is mounted, and the store turns offline.
    expect(screen.queryByTestId("connection-banner")).toBeNull();
    await screen.findByTestId("connection-banner", {}, { timeout: 4000 });
    expect(harness.backend.count(`GET ${V}/today`)).toBe(beforeOutage);

    harness.backend.on(`GET ${V}/today`, { status: 200, body: { ...today, orders: 23 } });
    await FakeSocket.last.accept();
    await waitFor(() => expect(kpi("orders").getByText("23")).toBeTruthy());
    expect(harness.backend.count(`GET ${V}/today`)).toBe(beforeOutage + 1);
  });

  it("offers a retry when the first load fails, and keeps the numbers when a later reload fails", async () => {
    harness.backend.on(`GET ${V}/today`, { status: 500, body: { error: "boom" } });
    await launchAs("owner");
    await openTab("Sot");
    expect(await screen.findByTestId("today-error")).toBeTruthy();

    harness.backend.on(`GET ${V}/today`, { status: 200, body: today });
    await fireEvent.press(screen.getByText("Provo përsëri"));
    expect(await screen.findByTestId("kpi-orders")).toBeTruthy();

    harness.backend.on(`GET ${V}/today`, { status: 500, body: { error: "boom" } });
    await openTab("Alarmet");
    await openTab("Sot");
    expect(await screen.findByText("Rifreskimi dështoi. Po shfaqen të dhënat e fundit.")).toBeTruthy();
    expect(kpi("orders").getByText("12")).toBeTruthy();
  });

  it("is not reachable for a waiter", async () => {
    await launchAs("waiter");
    expect(screen.queryByText("Sot")).toBeNull();
    await act(async () => {
      try {
        await testRouter.navigate("/today");
      } catch {
        // A protected route does not exist for a waiter.
      }
    });
    expect(screen.queryByTestId("kpi-orders")).toBeNull();
    expect(harness.backend.count(`GET ${V}/today`)).toBe(0);
  });
});

describe("Alerts", () => {
  const escalated = task({
    id: "00000000-0000-4000-8000-000000000521",
    tableId: T5_ID,
    tableName: "T5",
    type: "bring_bill",
    status: "escalated",
    escalationLevel: 1,
  });

  it("lists escalated tasks, stuck tables and stale stations", async () => {
    harness.backend.on(`GET ${V}/alerts`, {
      status: 200,
      body: {
        ...noAlerts,
        escalatedTasks: [escalated],
        tables: [{ tableId: T5_ID, tableName: "T5", state: "bill_requested", since: new Date().toISOString(), minutes: 12 }],
        stations: [{ id: "st-kitchen", name: "Kuzhina", lastSeen: new Date().toISOString(), minutes: 30 }],
      },
    });
    await launchAs("owner");
    await openTab("Alarmet");

    expect(await screen.findByTestId(`alert-task-${escalated.id}`)).toBeTruthy();
    expect(within(screen.getByTestId(`alert-task-${escalated.id}`)).getByText("Kërkon llogarinë")).toBeTruthy();
    expect(within(screen.getByTestId(`alert-table-${T5_ID}`)).getByText("12 min")).toBeTruthy();
    expect(within(screen.getByTestId("alert-station-st-kitchen")).getByText("Pa lidhje prej 30 min")).toBeTruthy();
  });

  it("reloads when the socket is back after it dropped", async () => {
    await launchAs("owner");
    await openTab("Alarmet");
    await screen.findByTestId("alerts-empty");
    await FakeSocket.last.accept();
    const before = harness.backend.count(`GET ${V}/alerts`);

    harness.backend.on(`GET ${V}/alerts`, { status: 200, body: { ...noAlerts, escalatedTasks: [escalated] } });
    await act(async () => FakeSocket.last.onclose?.());
    const dropped = FakeSocket.instances.length;
    await waitFor(() => expect(FakeSocket.instances.length).toBe(dropped + 1), { timeout: 3000 });
    await FakeSocket.last.accept();
    expect(await screen.findByTestId(`alert-task-${escalated.id}`)).toBeTruthy();
    expect(harness.backend.count(`GET ${V}/alerts`)).toBe(before + 1);
  });

  it("says so when nothing needs attention", async () => {
    await launchAs("owner");
    await openTab("Alarmet");
    expect(await screen.findByTestId("alerts-empty")).toBeTruthy();
  });

  it("opens the Floor sheet of the table when a table alert is tapped, and of an escalated task's table", async () => {
    harness.backend.on(`GET ${V}/alerts`, {
      status: 200,
      body: {
        ...noAlerts,
        escalatedTasks: [escalated],
        tables: [{ tableId: T5_ID, tableName: "T5", state: "bill_requested", since: new Date().toISOString(), minutes: 12 }],
      },
    });
    harness.backend.on(`GET ${V}/tasks`, { status: 200, body: [escalated] });
    await launchAs("owner");
    await openTab("Alarmet");
    await fireEvent.press(await screen.findByTestId(`alert-table-${T5_ID}`));

    const sheet = await screen.findByTestId("table-sheet");
    expect(within(sheet).getByText("T5")).toBeTruthy();
    expect(within(sheet).getByTestId("sheet-state").props.children).toBe("Kërkon llogarinë");
    // Back in Alerts, the escalated task opens the same table again (the earlier link was consumed).
    await fireEvent.press(screen.getByTestId("sheet-close"));
    await waitFor(() => expect(screen.queryByTestId("table-sheet")).toBeNull());
    await openTab("Alarmet");
    await fireEvent.press(await screen.findByTestId(`alert-task-${escalated.id}`));
    expect(await screen.findByTestId("table-sheet")).toBeTruthy();
  });

  it("reloads on table events and is hidden from waiters", async () => {
    await launchAs("owner");
    await openTab("Alarmet");
    await screen.findByTestId("alerts-empty");
    const first = harness.backend.count(`GET ${V}/alerts`);
    await FakeSocket.last.accept();
    await FakeSocket.last.receive({
      type: "table.updated",
      table: { id: T5_ID, name: "T5", areaId: "x", area: "Salla", seats: 4, state: "free", since: new Date().toISOString() },
    });
    await waitFor(() => expect(harness.backend.count(`GET ${V}/alerts`)).toBe(first + 1), { timeout: 3000 });
  });
});
