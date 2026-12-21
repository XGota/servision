import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { Task } from "@servision/api-client";
import { client } from "../api.ts";
import { LiveProvider } from "../live/LiveProvider.tsx";
import InboxScreen from "../screens/InboxScreen.tsx";
import { STAFF_ID, VENUE_ID, fakeFeed, task, type FakeFeed } from "./support.tsx";

jest.mock("../api.ts", () => ({
  client: {
    listTasks: jest.fn(),
    listAcceptedBy: jest.fn(),
    acceptTask: jest.fn(),
    doneTask: jest.fn(),
    listTables: jest.fn(),
    health: jest.fn(),
  },
  openFeed: jest.fn(),
}));

const listTasks = jest.mocked(client.listTasks);
const listAcceptedBy = jest.mocked(client.listAcceptedBy);
const acceptTask = jest.mocked(client.acceptTask);
const doneTask = jest.mocked(client.doneTask);
const listTables = jest.mocked(client.listTables);

const COLLEAGUE = "00000000-0000-4000-8000-000000000102";

function renderInbox() {
  return render(
    <LiveProvider venueId={VENUE_ID} staffId={STAFF_ID}>
      <InboxScreen />
    </LiveProvider>,
  );
}

const callAtT3 = task({});
const billAtT5 = task({
  id: "00000000-0000-4000-8000-000000000502",
  tableName: "T5",
  type: "bring_bill",
  status: "escalated",
  escalationLevel: 1,
});
const orderAtT2 = task({
  id: "00000000-0000-4000-8000-000000000503",
  tableName: "T2",
  type: "confirm_order",
  priority: "medium",
});

let feed: FakeFeed;

beforeEach(() => {
  jest.resetAllMocks();
  feed = fakeFeed();
  listAcceptedBy.mockResolvedValue([]);
  listTables.mockResolvedValue([]);
});

describe("Inbox", () => {
  it("asks for open and escalated tasks of the seeded venue", async () => {
    listTasks.mockResolvedValue([]);
    await renderInbox();
    await screen.findByTestId("inbox-empty");
    expect(listTasks).toHaveBeenCalledWith(VENUE_ID, ["open", "escalated"]);
  });

  it("renders the tasks with table, label, priority, age and an Accept button", async () => {
    listTasks.mockResolvedValue([callAtT3, billAtT5, orderAtT2]);
    await renderInbox();

    expect(await screen.findByText("T3")).toBeTruthy();
    expect(screen.getByText("T5")).toBeTruthy();
    expect(screen.getByText("T2")).toBeTruthy();
    expect(screen.getByText("Thërret kamarierin")).toBeTruthy();
    expect(screen.getByText("Kërkon llogarinë")).toBeTruthy();
    expect(screen.getByText("Konfirmo porosinë")).toBeTruthy();
    expect(screen.getAllByText("Urgjente")).toHaveLength(2);
    expect(screen.getByText("Mesatare")).toBeTruthy();
    expect(screen.getAllByText("2 min")).toHaveLength(3);
    expect(screen.getByText("Përshkallëzuar 1")).toBeTruthy();
    expect(screen.getAllByText("Prano")).toHaveLength(3);
  });

  it("removes the task when Accept succeeds", async () => {
    listTasks.mockResolvedValue([callAtT3, orderAtT2]);
    acceptTask.mockResolvedValue({ ok: true, task: { ...callAtT3, status: "accepted", acceptedBy: STAFF_ID } });
    await renderInbox();

    await fireEvent.press(await screen.findByLabelText("Prano T3"));

    // The task moves to "Të miat" with a Done button.
    expect(await screen.findByLabelText("Kryer T3")).toBeTruthy();
    expect(screen.queryByLabelText("Prano T3")).toBeNull();
    expect(acceptTask).toHaveBeenCalledWith(callAtT3.id);
    expect(screen.getByLabelText("Prano T2")).toBeTruthy();
    expect(screen.getByText("Të miat (1)")).toBeTruthy();
    expect(screen.queryByTestId("inbox-notice")).toBeNull();
  });

  it("shows 'already taken' and removes the task on a 409", async () => {
    listTasks.mockResolvedValue([callAtT3, orderAtT2]);
    acceptTask.mockResolvedValue({
      ok: false,
      reason: "already_accepted",
      acceptedBy: "00000000-0000-4000-8000-000000000102",
    });
    await renderInbox();

    await fireEvent.press(await screen.findByLabelText("Prano T3"));

    expect(await screen.findByText("E mori një koleg")).toBeTruthy();
    expect(screen.queryByText("T3")).toBeNull();
    expect(screen.getByText("T2")).toBeTruthy();
  });

  it("treats a 409 naming ourselves as success: removes the task, no colleague message", async () => {
    listTasks.mockResolvedValue([callAtT3, orderAtT2]);
    acceptTask.mockResolvedValue({ ok: false, reason: "already_accepted", acceptedBy: STAFF_ID });
    await renderInbox();

    await fireEvent.press(await screen.findByLabelText("Prano T3"));

    expect(await screen.findByLabelText("Kryer T3")).toBeTruthy();
    expect(screen.queryByLabelText("Prano T3")).toBeNull();
    expect(screen.queryByText("E mori një koleg")).toBeNull();
    expect(screen.queryByTestId("inbox-notice")).toBeNull();
    expect(screen.getByText("T2")).toBeTruthy();
  });

  it("uses a neutral message when a 409 names nobody", async () => {
    listTasks.mockResolvedValue([callAtT3]);
    acceptTask.mockResolvedValue({ ok: false, reason: "already_accepted", acceptedBy: null });
    await renderInbox();

    await fireEvent.press(await screen.findByLabelText("Prano T3"));

    expect(await screen.findByText("Detyra nuk është më e hapur")).toBeTruthy();
    expect(screen.queryByText("E mori një koleg")).toBeNull();
    expect(screen.queryByText("T3")).toBeNull();
  });

  it("does not bring back an accepted task when an older refresh resolves afterwards", async () => {
    listTasks.mockResolvedValueOnce([callAtT3, orderAtT2]);
    await renderInbox();
    await screen.findByText("T3");

    let resolveRefresh: (tasks: Task[]) => void = () => {};
    listTasks.mockReturnValueOnce(new Promise<Task[]>((resolve) => (resolveRefresh = resolve)));
    await act(async () => {
      screen.getByTestId("inbox-list").props.refreshControl.props.onRefresh();
    });
    expect(listTasks).toHaveBeenCalledTimes(2);

    acceptTask.mockResolvedValue({ ok: true, task: { ...callAtT3, status: "accepted", acceptedBy: STAFF_ID } });
    await fireEvent.press(screen.getByLabelText("Prano T3"));
    await screen.findByLabelText("Kryer T3");

    // The refresh was started before the accept, so its response still lists the task as open.
    await act(async () => {
      resolveRefresh([callAtT3, orderAtT2]);
    });
    expect(screen.queryByLabelText("Prano T3")).toBeNull();
    expect(screen.getAllByText("T3")).toHaveLength(1);
    expect(screen.getByLabelText("Kryer T3")).toBeTruthy();
    expect(screen.getByText("T2")).toBeTruthy();
  });

  it("sends only one accept when the button is pressed twice before the first returns", async () => {
    listTasks.mockResolvedValue([callAtT3]);
    let resolveAccept: (r: Awaited<ReturnType<typeof client.acceptTask>>) => void = () => {};
    acceptTask.mockReturnValue(new Promise((resolve) => (resolveAccept = resolve)));
    await renderInbox();

    const button = await screen.findByLabelText("Prano T3");
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(acceptTask).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveAccept({ ok: true, task: { ...callAtT3, status: "accepted", acceptedBy: STAFF_ID } });
    });
    await screen.findByLabelText("Kryer T3");
    expect(screen.queryByLabelText("Prano T3")).toBeNull();
  });

  it("keeps the task and says so when the network fails during Accept", async () => {
    listTasks.mockResolvedValue([callAtT3]);
    acceptTask.mockResolvedValue({ ok: false, reason: "network" });
    await renderInbox();

    await fireEvent.press(await screen.findByLabelText("Prano T3"));

    expect(await screen.findByText("S'ka lidhje. Provo përsëri.")).toBeTruthy();
    expect(screen.getByText("T3")).toBeTruthy();
    expect(screen.getByLabelText("Prano T3")).toBeTruthy();
  });

  it("finds an accept that timed out after the server committed under Të miat", async () => {
    listTasks.mockResolvedValue([callAtT3, orderAtT2]);
    acceptTask.mockResolvedValue({ ok: false, reason: "network" });
    await renderInbox();
    await screen.findByLabelText("Prano T3");

    // The silent reload that follows the failed accept is held until the event has arrived.
    let resolveMine: (tasks: Task[]) => void = () => {};
    listAcceptedBy.mockReturnValueOnce(new Promise<Task[]>((resolve) => (resolveMine = resolve)));
    listTasks.mockResolvedValue([orderAtT2]);
    await fireEvent.press(screen.getByLabelText("Prano T3"));
    expect(await screen.findByText("S'ka lidhje. Provo përsëri.")).toBeTruthy();

    await feed.event({ type: "task.removed", id: callAtT3.id, reason: "accepted" });
    expect(screen.queryByText("T3")).toBeNull();

    await act(async () => {
      resolveMine([{ ...callAtT3, status: "accepted", acceptedBy: STAFF_ID }]);
    });
    expect(await screen.findByLabelText("Kryer T3")).toBeTruthy();
    expect(screen.getByText("Të miat (1)")).toBeTruthy();
    expect(screen.queryByLabelText("Prano T3")).toBeNull();
  });

  it("shows the empty state", async () => {
    listTasks.mockResolvedValue([]);
    await renderInbox();
    expect(await screen.findByText("Asgjë për t'u bërë")).toBeTruthy();
  });

  it("shows the error state and loads again on retry", async () => {
    listTasks.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce([callAtT3]);
    await renderInbox();

    expect(await screen.findByText("S'ka lidhje me serverin")).toBeTruthy();
    await fireEvent.press(screen.getByText("Provo përsëri"));

    expect(await screen.findByText("T3")).toBeTruthy();
    expect(listTasks).toHaveBeenCalledTimes(2);
  });

  it("loads the tasks accepted by this waiter into Të miat", async () => {
    listTasks.mockResolvedValue([orderAtT2]);
    listAcceptedBy.mockResolvedValue([{ ...callAtT3, status: "accepted", acceptedBy: STAFF_ID }]);
    await renderInbox();

    expect(await screen.findByLabelText("Kryer T3")).toBeTruthy();
    expect(listAcceptedBy).toHaveBeenCalledWith(VENUE_ID, STAFF_ID);
    expect(screen.getByText("Të miat (1)")).toBeTruthy();
    expect(screen.getByText("Të reja (1)")).toBeTruthy();
  });
});

describe("Inbox, live", () => {
  it("opens one feed for the app and closes it on unmount", async () => {
    listTasks.mockResolvedValue([]);
    const view = await renderInbox();
    await screen.findByTestId("inbox-empty");
    expect(feed.opened).toBe(1);
    await view.unmount();
    expect(feed.closed).toBe(1);
  });

  it("inserts a task that arrives as task.upserted", async () => {
    listTasks.mockResolvedValue([orderAtT2]);
    await renderInbox();
    await screen.findByText("T2");

    await feed.event({ type: "task.upserted", task: callAtT3 });

    expect(screen.getByText("T3")).toBeTruthy();
    expect(screen.getByText("T2")).toBeTruthy();
  });

  it("shows the first task from an empty inbox", async () => {
    listTasks.mockResolvedValue([]);
    await renderInbox();
    await screen.findByTestId("inbox-empty");

    await feed.event({ type: "task.upserted", task: callAtT3 });

    expect(screen.queryByTestId("inbox-empty")).toBeNull();
    expect(screen.getByLabelText("Prano T3")).toBeTruthy();
  });

  it("removes a task on task.removed", async () => {
    listTasks.mockResolvedValue([callAtT3, orderAtT2]);
    await renderInbox();
    await screen.findByText("T3");

    await feed.event({ type: "task.removed", id: callAtT3.id, reason: "accepted" });

    expect(screen.queryByText("T3")).toBeNull();
    expect(screen.getByText("T2")).toBeTruthy();
  });

  it("updates the escalation level of a task in place", async () => {
    listTasks.mockResolvedValue([callAtT3]);
    await renderInbox();
    await screen.findByText("T3");
    expect(screen.queryByText(/Përshkallëzuar/)).toBeNull();

    await feed.event({ type: "task.upserted", task: { ...callAtT3, status: "escalated", escalationLevel: 1 } });
    expect(screen.getByText("Përshkallëzuar 1")).toBeTruthy();
    await feed.event({ type: "task.upserted", task: { ...callAtT3, status: "escalated", escalationLevel: 2 } });

    expect(screen.getByText("Përshkallëzuar 2")).toBeTruthy();
    expect(screen.getAllByText("T3")).toHaveLength(1);
  });

  it("lists an escalated task above a calmer task of the same priority", async () => {
    const calm = task({ id: "calm", tableName: "T1", createdAt: new Date(Date.now() - 60_000).toISOString() });
    const old = task({
      id: "old",
      tableName: "T4",
      status: "escalated",
      escalationLevel: 2,
      createdAt: new Date(Date.now() - 9 * 60_000).toISOString(),
    });
    listTasks.mockResolvedValue([calm]);
    await renderInbox();
    await screen.findByText("T1");

    await feed.event({ type: "task.upserted", task: old });

    const order = screen.getAllByTestId(/^task-/).map((node) => node.props.testID);
    expect(order).toEqual(["task-old", "task-calm"]);
  });

  it("does not resurrect a just-accepted task when its older task.upserted arrives late", async () => {
    listTasks.mockResolvedValue([callAtT3, orderAtT2]);
    acceptTask.mockResolvedValue({ ok: true, task: { ...callAtT3, status: "accepted", acceptedBy: STAFF_ID } });
    await renderInbox();
    await fireEvent.press(await screen.findByLabelText("Prano T3"));
    await screen.findByLabelText("Kryer T3");

    // The escalation was committed before the accept, but its message reaches the app after the accept response.
    await feed.event({ type: "task.upserted", task: { ...callAtT3, status: "escalated", escalationLevel: 1 } });

    expect(screen.queryByLabelText("Prano T3")).toBeNull();
    expect(screen.getAllByText("T3")).toHaveLength(1);
    expect(screen.queryByText("Përshkallëzuar 1")).toBeNull();
    // The accept event for our own accept is harmless too.
    await feed.event({ type: "task.removed", id: callAtT3.id, reason: "accepted" });
    expect(screen.getByLabelText("Kryer T3")).toBeTruthy();
  });

  it("removes a Mine task with the Done button", async () => {
    listTasks.mockResolvedValue([orderAtT2]);
    listAcceptedBy.mockResolvedValue([{ ...callAtT3, status: "accepted", acceptedBy: STAFF_ID }]);
    doneTask.mockResolvedValue({
      ok: true,
      task: { ...callAtT3, status: "done", acceptedBy: STAFF_ID, doneBy: STAFF_ID, doneAt: new Date().toISOString() },
    });
    await renderInbox();

    await fireEvent.press(await screen.findByLabelText("Kryer T3"));

    await waitFor(() => expect(screen.queryByText("T3")).toBeNull());
    expect(doneTask).toHaveBeenCalledWith(callAtT3.id);
    expect(screen.queryByTestId("inbox-notice")).toBeNull();
    expect(screen.queryByText(/Të miat/)).toBeNull();
    expect(screen.getByText("T2")).toBeTruthy();
  });

  it("removes the task and shows a notice when Done answers accepted_by_other", async () => {
    listTasks.mockResolvedValue([]);
    listAcceptedBy.mockResolvedValue([{ ...callAtT3, status: "accepted", acceptedBy: STAFF_ID }]);
    doneTask.mockResolvedValue({ ok: false, reason: "accepted_by_other", status: "accepted", acceptedBy: COLLEAGUE });
    await renderInbox();

    await fireEvent.press(await screen.findByLabelText("Kryer T3"));

    expect(await screen.findByText("E mori një koleg")).toBeTruthy();
    expect(screen.queryByText("T3")).toBeNull();
  });

  it("removes the task silently when Done finds it already done, with a notice when it is not accepted", async () => {
    listTasks.mockResolvedValue([]);
    listAcceptedBy.mockResolvedValue([
      { ...callAtT3, status: "accepted", acceptedBy: STAFF_ID },
      { ...orderAtT2, status: "accepted", acceptedBy: STAFF_ID },
    ]);
    doneTask
      .mockResolvedValueOnce({ ok: false, reason: "not_accepted", status: "done", acceptedBy: STAFF_ID })
      .mockResolvedValueOnce({ ok: false, reason: "not_accepted", status: "open", acceptedBy: null });
    await renderInbox();

    await fireEvent.press(await screen.findByLabelText("Kryer T3"));
    await waitFor(() => expect(screen.queryByText("T3")).toBeNull());
    expect(screen.queryByTestId("inbox-notice")).toBeNull();

    await fireEvent.press(screen.getByLabelText("Kryer T2"));
    expect(await screen.findByText("Detyra nuk është më e pranuar nga ti")).toBeTruthy();
    expect(screen.queryByText("T2")).toBeNull();
  });

  it("keeps a Mine task and says so when the network fails during Done", async () => {
    listTasks.mockResolvedValue([]);
    listAcceptedBy.mockResolvedValue([{ ...callAtT3, status: "accepted", acceptedBy: STAFF_ID }]);
    doneTask.mockResolvedValue({ ok: false, reason: "network" });
    await renderInbox();

    await fireEvent.press(await screen.findByLabelText("Kryer T3"));

    expect(await screen.findByText("S'ka lidhje. Provo përsëri.")).toBeTruthy();
    expect(screen.getByLabelText("Kryer T3")).toBeTruthy();
  });

  it("reloads everything when the socket (re)connects", async () => {
    listTasks.mockResolvedValue([orderAtT2]);
    await renderInbox();
    await screen.findByText("T2");
    expect(listTasks).toHaveBeenCalledTimes(1);

    listTasks.mockResolvedValue([orderAtT2, callAtT3]);
    await feed.status("open");
    expect(await screen.findByText("T3")).toBeTruthy();
    expect(listTasks).toHaveBeenCalledTimes(2);
    expect(listAcceptedBy).toHaveBeenCalledTimes(2);
    expect(listTables).toHaveBeenCalledTimes(2);

    // The connection drops, and a task is created and removed while it is down.
    await feed.status("closed");
    listTasks.mockResolvedValue([callAtT3]);
    await feed.status("connecting");
    await feed.status("open");
    await waitFor(() => expect(screen.queryByText("T2")).toBeNull());
    expect(listTasks).toHaveBeenCalledTimes(3);
  });

  it("shows the Offline banner when the socket closes after it was open, and hides it on reconnect", async () => {
    listTasks.mockResolvedValue([]);
    await renderInbox();
    await screen.findByTestId("inbox-empty");
    expect(screen.queryByTestId("connection-banner")).toBeNull();

    await feed.status("open");
    expect(screen.queryByTestId("connection-banner")).toBeNull();
    await feed.status("closed");
    expect(screen.getByTestId("connection-banner")).toBeTruthy();
    expect(screen.getByText("Pa lidhje")).toBeTruthy();

    await feed.status("open");
    expect(screen.queryByTestId("connection-banner")).toBeNull();
  });
});

describe("Inbox, startup banner", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("stays quiet for the first 2 s and then shows Offline if the socket never connected", async () => {
    listTasks.mockResolvedValue([]);
    await renderInbox();
    await screen.findByTestId("inbox-empty");

    await feed.status("closed");
    expect(screen.queryByTestId("connection-banner")).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(1999);
    });
    expect(screen.queryByTestId("connection-banner")).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.getByTestId("connection-banner")).toBeTruthy();
  });

  it("resyncs every 30 s while the socket is open, and not while it is down", async () => {
    listTasks.mockResolvedValue([]);
    await renderInbox();
    await screen.findByTestId("inbox-empty");
    await feed.status("open");
    expect(listTasks).toHaveBeenCalledTimes(2);

    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    expect(listTasks).toHaveBeenCalledTimes(3);
    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    expect(listTasks).toHaveBeenCalledTimes(4);

    await feed.status("closed");
    await act(async () => {
      jest.advanceTimersByTime(90_000);
    });
    expect(listTasks).toHaveBeenCalledTimes(4);
  });
});
