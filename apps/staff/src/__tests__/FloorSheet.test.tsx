import { fireEvent, screen, waitFor, within } from "expo-router/testing-library";
import { FakeSocket } from "./backend.tsx";
import { T1_ID, T5_ID, harness, installHarness, launchAs, openTab, V } from "./ownerHarness.tsx";
import { task } from "./support.tsx";

installHarness();

const OVERRIDABLE = ["free", "seated", "attended", "ordered", "bill_requested", "needs_clearing"];

const waiting = task({ id: "00000000-0000-4000-8000-000000000531", tableId: T5_ID, tableName: "T5", type: "bring_bill" });
const otherTable = task({ id: "00000000-0000-4000-8000-000000000532", tableId: T1_ID, tableName: "T1", type: "call" });

describe("table sheet", () => {
  beforeEach(() => {
    harness.backend.on(`GET ${V}/tasks`, { status: 200, body: [waiting, otherTable] });
  });

  it("opens on a tap with the state, the time in it and the open tasks of that table only", async () => {
    await launchAs("owner");
    await fireEvent.press(screen.getByTestId(`table-${T5_ID}`));

    const sheet = await screen.findByTestId("table-sheet");
    expect(within(sheet).getByText("T5")).toBeTruthy();
    expect(within(sheet).getByText("Salla · 4 vende")).toBeTruthy();
    expect(within(sheet).getByTestId("sheet-state").props.children).toBe("Kërkon llogarinë");
    expect(within(sheet).getByTestId("sheet-age").props.children).toBe("12 min");
    const row = within(sheet).getByTestId(`sheet-task-${waiting.id}`);
    expect(within(row).getByText("Kërkon llogarinë")).toBeTruthy();
    expect(within(row).getByText(/Urgjente · 2 min/)).toBeTruthy();
    expect(within(sheet).queryByTestId(`sheet-task-${otherTable.id}`)).toBeNull();
  });

  it("says when the table has no open tasks, and closes", async () => {
    await launchAs("owner");
    await fireEvent.press(screen.getByTestId(`table-${T1_ID}`));
    const sheet = await screen.findByTestId("table-sheet");
    expect(within(sheet).getByTestId(`sheet-task-${otherTable.id}`)).toBeTruthy();

    harness.backend.on(`GET ${V}/tasks`, { status: 200, body: [] });
    await FakeSocket.last.accept();
    await waitFor(() => expect(within(screen.getByTestId("table-sheet")).getByTestId("sheet-no-tasks")).toBeTruthy());

    await fireEvent.press(screen.getByTestId("sheet-close"));
    await waitFor(() => expect(screen.queryByTestId("table-sheet")).toBeNull());
  });

  it("lets the owner override the state: every state but away, posted and shown at once", async () => {
    harness.backend.on(`POST /api/tables/${T5_ID}/state`, (request) => ({
      status: 200,
      body: {
        id: T5_ID,
        name: "T5",
        areaId: "x",
        area: "Salla",
        seats: 4,
        state: (request.body as { state: string }).state,
        since: new Date().toISOString(),
      },
    }));
    await launchAs("owner");
    await fireEvent.press(screen.getByTestId(`table-${T5_ID}`));
    const sheet = await screen.findByTestId("table-sheet");

    for (const state of OVERRIDABLE) expect(within(sheet).getByTestId(`override-${state}`)).toBeTruthy();
    expect(within(sheet).queryByTestId("override-away")).toBeNull();

    await fireEvent.press(within(sheet).getByTestId("override-needs_clearing"));

    await waitFor(() => expect(within(screen.getByTestId("table-sheet")).getByTestId("sheet-state").props.children).toBe("Për pastrim"));
    expect(harness.backend.find(`POST /api/tables/${T5_ID}/state`)?.body).toEqual({ state: "needs_clearing" });
    // The tile behind the sheet follows.
    expect(screen.getByLabelText("T5, Për pastrim")).toBeTruthy();
  });

  it("lets a manager override too, and says so when the override fails", async () => {
    harness.backend.on(`POST /api/tables/${T1_ID}/state`, { status: 500, body: { error: "boom" } });
    await launchAs("manager");
    await fireEvent.press(screen.getByTestId(`table-${T1_ID}`));
    await fireEvent.press(await screen.findByTestId("override-seated"));
    expect(await screen.findByTestId("override-error")).toBeTruthy();
    expect(screen.getByText("Gjendja nuk u ndryshua. Provo përsëri.")).toBeTruthy();
    // Still free.
    expect(screen.getByTestId("sheet-state").props.children).toBe("E lirë");
  });

  it("gives a waiter the read-only sheet, without the override picker", async () => {
    await launchAs("waiter");
    await openTab("Salla");
    await fireEvent.press(await screen.findByTestId(`table-${T5_ID}`));

    const sheet = await screen.findByTestId("table-sheet");
    expect(within(sheet).getByTestId("sheet-state").props.children).toBe("Kërkon llogarinë");
    expect(within(sheet).queryByText("Ndrysho gjendjen")).toBeNull();
    expect(within(sheet).queryByTestId("override-free")).toBeNull();
  });
});
