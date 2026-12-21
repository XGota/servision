import { act, render, screen } from "@testing-library/react-native";
import type { Table } from "@servision/api-client";
import { client } from "../api.ts";
import { LiveProvider } from "../live/LiveProvider.tsx";
import FloorScreen, { groupByArea } from "../screens/FloorScreen.tsx";
import { STAFF_ID, VENUE_ID, fakeFeed, table as makeTable, type FakeFeed } from "./support.tsx";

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

const listTables = jest.mocked(client.listTables);

function renderFloor() {
  return render(
    <LiveProvider venueId={VENUE_ID} staffId={STAFF_ID}>
      <FloorScreen />
    </LiveProvider>,
  );
}

const SALLA = "00000000-0000-4000-8000-000000000011";
const TERASA = "00000000-0000-4000-8000-000000000012";

const tables: Table[] = [
  makeTable(1, SALLA, "Salla", "free"),
  makeTable(2, SALLA, "Salla", "ordered"),
  makeTable(5, SALLA, "Salla", "bill_requested"),
  makeTable(6, TERASA, "Terasa", "away"),
  makeTable(7, TERASA, "Terasa", "needs_clearing"),
];

let feed: FakeFeed;

beforeEach(() => {
  jest.resetAllMocks();
  feed = fakeFeed();
  jest.mocked(client.listTasks).mockResolvedValue([]);
  jest.mocked(client.listAcceptedBy).mockResolvedValue([]);
});

describe("groupByArea", () => {
  it("keeps the API order and groups by area", () => {
    const groups = groupByArea(tables);
    expect(groups.map((g) => [g.area, g.tables.map((x) => x.name)])).toEqual([
      ["Salla", ["T1", "T2", "T5"]],
      ["Terasa", ["T6", "T7"]],
    ]);
  });
});

describe("Floor", () => {
  it("renders tables grouped by area with their state label", async () => {
    listTables.mockResolvedValue(tables);
    await renderFloor();

    expect(await screen.findByText("Salla")).toBeTruthy();
    expect(screen.getByText("Terasa")).toBeTruthy();
    expect(listTables).toHaveBeenCalledWith(VENUE_ID);
    for (const name of ["T1", "T2", "T5", "T6", "T7"]) expect(screen.getByText(name)).toBeTruthy();
    expect(screen.getByText("E lirë")).toBeTruthy();
    expect(screen.getByText("Porositur")).toBeTruthy();
    expect(screen.getByText("Kërkon llogarinë")).toBeTruthy();
    expect(screen.getByText("Mungojnë")).toBeTruthy();
    expect(screen.getByText("Për pastrim")).toBeTruthy();
  });

  it("shows the error state when the server is unreachable", async () => {
    listTables.mockRejectedValue(new Error("network"));
    await renderFloor();
    expect(await screen.findByText("S'ka lidhje me serverin")).toBeTruthy();
  });

  it("shows a loading indicator, not a blank screen, until the first data arrives", async () => {
    let resolveTables: (tables: Table[]) => void = () => {};
    listTables.mockReturnValue(new Promise<Table[]>((resolve) => (resolveTables = resolve)));
    await renderFloor();

    expect(screen.getByTestId("floor-loading")).toBeTruthy();
    expect(screen.getByLabelText("Po ngarkohet")).toBeTruthy();
    expect(screen.queryByText("Salla")).toBeNull();

    await act(async () => {
      resolveTables(tables);
    });
    expect(await screen.findByText("Salla")).toBeTruthy();
    expect(screen.queryByTestId("floor-loading")).toBeNull();
  });

  it("applies table.updated from the feed", async () => {
    listTables.mockResolvedValue(tables);
    await renderFloor();
    await screen.findByText("Salla");
    expect(screen.getByText("E lirë")).toBeTruthy();

    await feed.event({
      type: "table.updated",
      table: { ...tables[0]!, state: "seated", since: new Date().toISOString() },
    });

    expect(screen.queryByText("E lirë")).toBeNull();
    expect(screen.getByText("Të ulur")).toBeTruthy();
    expect(screen.getByLabelText("T1, Të ulur")).toBeTruthy();
  });

  it("reloads the tables when the socket reconnects", async () => {
    listTables.mockResolvedValue(tables);
    await renderFloor();
    await screen.findByText("Salla");

    listTables.mockResolvedValue([{ ...tables[0]!, state: "needs_clearing", since: new Date().toISOString() }]);
    await feed.status("open");

    expect(await screen.findByText("Për pastrim")).toBeTruthy();
    expect(listTables).toHaveBeenCalledTimes(2);
  });

  it("lets the bill-requested label use two lines instead of truncating it", async () => {
    listTables.mockResolvedValue(tables);
    await renderFloor();

    const label = await screen.findByText("Kërkon llogarinë");
    expect(label.props.numberOfLines).toBe(2);
  });

  it("shows the Offline banner after the socket drops", async () => {
    listTables.mockResolvedValue(tables);
    await renderFloor();
    await screen.findByText("Salla");

    await feed.status("open");
    expect(screen.queryByTestId("connection-banner")).toBeNull();
    await feed.status("closed");
    expect(screen.getByText("Pa lidhje")).toBeTruthy();
  });
});
