import { act } from "@testing-library/react-native";
import type { ConnectionStatus, Table, Task, VenueEvent, VenueHandlers } from "@servision/api-client";
import { openFeed } from "../api.ts";

/** Test helpers. The test file must `jest.mock("../api.ts")` with an `openFeed` mock. */

/** Kafe Liria and waiter Arta from the backend's dev seed (backend/README.md "Seeded ids"). */
export const VENUE_ID = "00000000-0000-4000-8000-000000000001";
export const STAFF_ID = "00000000-0000-4000-8000-000000000101";

export function task(overrides: Partial<Task>): Task {
  return {
    id: "00000000-0000-4000-8000-000000000501",
    venueId: VENUE_ID,
    tableId: "00000000-0000-4000-8000-000000000203",
    tableName: "T3",
    type: "call",
    priority: "high",
    status: "open",
    escalationLevel: 0,
    createdAt: new Date(Date.now() - 2 * 60_000).toISOString(),
    acceptedBy: null,
    acceptedAt: null,
    doneAt: null,
    doneBy: null,
    ...overrides,
  };
}

export function table(n: number, areaId: string, area: string, state: Table["state"], minutesAgo = 5): Table {
  return {
    id: `00000000-0000-4000-8000-00000000020${n}`,
    name: `T${n}`,
    areaId,
    area,
    seats: 4,
    state,
    since: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  };
}

/** A stand-in for the WebSocket feed: the test pushes events and connection changes by hand. */
export interface FakeFeed {
  event(event: VenueEvent): Promise<void>;
  status(status: ConnectionStatus): Promise<void>;
  readonly opened: number;
  readonly closed: number;
}

/** Call in `beforeEach` (after `jest.resetAllMocks()`). */
export function fakeFeed(): FakeFeed {
  let handlers: VenueHandlers | undefined;
  const counts = { opened: 0, closed: 0 };
  jest.mocked(openFeed).mockImplementation((_venueId, h) => {
    handlers = h;
    counts.opened += 1;
    return () => {
      counts.closed += 1;
    };
  });
  return {
    event: (event) => act(async () => handlers?.onEvent(event)),
    status: (status) => act(async () => handlers?.onStatus?.(status)),
    get opened() {
      return counts.opened;
    },
    get closed() {
      return counts.closed;
    },
  };
}
