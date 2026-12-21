import { Alert } from "react-native";
import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import type { Alerts, Menu, QrCode, Section, Station, StaffMember, Table, TodaySummary, VenueSettings } from "@servision/api-client";
import AlertsRoute from "../app/alerts.tsx";
import RootLayout from "../app/_layout.tsx";
import FloorRoute from "../app/floor.tsx";
import Index from "../app/index.tsx";
import MenuRoute from "../app/menu.tsx";
import SettingsRoute from "../app/settings.tsx";
import StaffRoute from "../app/staff.tsx";
import TasksRoute from "../app/tasks.tsx";
import TodayRoute from "../app/today.tsx";
import { FakeBackend, FakeSocket, LIRIA, me, membership, quietVenue, SALLA } from "./backend.tsx";
import { STAFF_ID, VENUE_ID } from "./support.tsx";

/**
 * The shared set-up of the owner-screen tests: the whole app on top of the fake backend, signed in by a stored
 * token. A test file imports this FIRST (the mocks below must be registered before the app modules load) and
 * calls `installHarness()` at its top level.
 */

// The icon font is a bundled asset, which jest has no registry for; the tests do not look at icons.
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

export const mockSecure = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecure.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecure.delete(key);
  }),
}));

export const TOKEN_KEY = "servision.session.token";
export const VENUE_KEY = "servision.session.venueId";

export const routes = {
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

export const V = `/api/venues/${VENUE_ID}`;
export const OWNER_ID = "00000000-0000-4000-8000-000000000103";
export const MANAGER_ID = "00000000-0000-4000-8000-000000000102";
export const T1_ID = "00000000-0000-4000-8000-000000000201";
export const T5_ID = "00000000-0000-4000-8000-000000000205";
export const CAT_KAFE = "00000000-0000-4000-8000-000000000301";
export const CAT_SWEET = "00000000-0000-4000-8000-000000000302";
export const ITEM_MAKIATO = "00000000-0000-4000-8000-000000000311";
export const ITEM_ESPRESO = "00000000-0000-4000-8000-000000000312";
export const ITEM_BAKLLAVA = "00000000-0000-4000-8000-000000000313";

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

export const tables: Table[] = [
  { id: T1_ID, name: "T1", areaId: SALLA, area: "Salla", seats: 4, state: "free", since: minutesAgo(3) },
  { id: T5_ID, name: "T5", areaId: SALLA, area: "Salla", seats: 4, state: "bill_requested", since: minutesAgo(12) },
];

export const today: TodaySummary = {
  date: "2026-10-31",
  timezone: "Europe/Belgrade",
  from: "2026-10-30T23:00:00Z",
  to: "2026-10-31T23:00:00Z",
  orders: 12,
  items: 31,
  revenueE4: 1_234_500,
  guestCalls: 5,
  billRequests: 4,
  timeToAccept: { count: 9, medianSeconds: 25, p90Seconds: 79 },
  escalations: 2,
  tablesTurned: 7,
};

export const noAlerts: Alerts = { escalatedTasks: [], tables: [], stations: [], tableAlertMinutes: 10, stationStaleMinutes: 5 };

export const menu: Menu = {
  categories: [
    {
      id: CAT_KAFE,
      nameSq: "Kafe",
      nameEn: "Coffee",
      sortOrder: 1,
      items: [
        { id: ITEM_MAKIATO, categoryId: CAT_KAFE, nameSq: "Makiato", nameEn: "Macchiato", priceE4: 10000, vatLetter: "E", available: true, sortOrder: 1 },
        { id: ITEM_ESPRESO, categoryId: CAT_KAFE, nameSq: "Espreso", nameEn: null, priceE4: 8000, vatLetter: "E", available: false, sortOrder: 2 },
      ],
    },
    {
      id: CAT_SWEET,
      nameSq: "Ëmbëlsira",
      nameEn: null,
      sortOrder: 2,
      items: [
        { id: ITEM_BAKLLAVA, categoryId: CAT_SWEET, nameSq: "Bakllavë", nameEn: null, priceE4: 25000, vatLetter: "D", available: true, sortOrder: 1 },
      ],
    },
  ],
};

export const staff: StaffMember[] = [
  { userId: OWNER_ID, displayName: "Drita", email: "drita@kafeliria.test", phone: null, role: "owner", hasPin: false, disabled: false, createdAt: minutesAgo(9999) },
  { userId: MANAGER_ID, displayName: "Besa", email: null, phone: null, role: "manager", hasPin: true, disabled: false, createdAt: minutesAgo(999) },
  { userId: STAFF_ID, displayName: "Arta", email: null, phone: null, role: "waiter", hasPin: true, disabled: false, createdAt: minutesAgo(99) },
];

export const sections: Section[] = [
  { id: "00000000-0000-4000-8000-000000000401", name: "Salla", userId: STAFF_ID, userName: "Arta", sortOrder: 1, tableIds: [T1_ID] },
];

export const settings: VenueSettings = {
  name: "Kafe Liria",
  timezone: "Europe/Belgrade",
  staffCode: "LIRIA",
  languages: ["sq", "en"],
  escalationMs: { high: 90_000, medium: 120_000, low: 300_000 },
  escalationDefaultsMs: { high: 60_000, medium: 120_000, low: 300_000 },
  tableAlertMinutes: 10,
};

export const qrCodes: QrCode[] = [
  { tableId: T1_ID, tableName: "T1", area: "Salla", token: "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1" },
  { tableId: T5_ID, tableName: "T5", area: "Salla", token: "b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5" },
];

export const stations: Station[] = [
  { id: "st-bar", name: "Bar", publicKeyFingerprint: "ab", pairedAt: minutesAgo(5000), lastSeen: minutesAgo(1), revokedAt: null, status: "online" },
  { id: "st-kitchen", name: "Kuzhina", publicKeyFingerprint: "cd", pairedAt: minutesAgo(5000), lastSeen: minutesAgo(30), revokedAt: null, status: "stale" },
  { id: "st-old", name: "Stacioni i vjetër", publicKeyFingerprint: "ef", pairedAt: minutesAgo(9000), lastSeen: null, revokedAt: minutesAgo(100), status: "revoked" },
];

export type Who = "owner" | "manager" | "waiter";

/** What `/api/me` says for each way of being signed in. Owners and managers sign in with e-mail (a user session). */
export function meFor(who: Who) {
  if (who === "waiter") return me("staff", [membership(LIRIA, "waiter")]);
  return me("owner", [membership(LIRIA, who)], who === "manager" ? { id: MANAGER_ID, displayName: "Besa" } : {});
}

export const harness = { backend: new FakeBackend() };

/** The venue's usual owner reads, answered quietly. Tests overwrite single routes. */
function answerOwnerReads(backend: FakeBackend): FakeBackend {
  return quietVenue(backend)
    .on(`GET ${V}/tables`, { status: 200, body: tables })
    .on(`GET ${V}/today`, { status: 200, body: today })
    .on(`GET ${V}/alerts`, { status: 200, body: noAlerts })
    .on(`GET ${V}/menu`, { status: 200, body: menu })
    .on(`GET ${V}/staff`, { status: 200, body: staff })
    .on(`GET ${V}/sections`, { status: 200, body: sections })
    .on(`GET ${V}/settings`, { status: 200, body: settings })
    .on(`GET ${V}/qr`, { status: 200, body: qrCodes })
    .on(`GET ${V}/stations`, { status: 200, body: stations });
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

/** Registers the hooks that give every test a fresh fake backend, socket and secure store. */
export function installHarness(): void {
  beforeEach(() => {
    mockSecure.clear();
    harness.backend = answerOwnerReads(new FakeBackend());
    FakeSocket.reset();
    globalThis.fetch = harness.backend.fetch as unknown as typeof fetch;
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWebSocket;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });
}

/** Opens the app with a stored session of `who`; resolves once the Floor (or the waiter's Inbox) has loaded. */
export async function launchAs(who: Who): Promise<void> {
  mockSecure.set(TOKEN_KEY, "tok");
  harness.backend.on("GET /api/me", { status: 200, body: meFor(who) });
  await renderRouter(routes, { initialUrl: "/" });
  if (who === "waiter") {
    await waitFor(() => expect(screen.queryByTestId("inbox-list") ?? screen.queryByTestId("inbox-empty")).toBeTruthy());
  } else {
    await screen.findByTestId("area-Salla");
  }
}

/** Presses the bottom-tab with this label. */
export async function openTab(label: string): Promise<void> {
  await fireEvent.press(screen.getAllByText(label)[0]!);
}

/** Presses `label` in the most recent native confirm dialog. */
export async function confirmDialog(alert: jest.SpyInstance, label: string): Promise<void> {
  const buttons = (alert.mock.calls.at(-1)?.[2] ?? []) as { text?: string; onPress?: () => void }[];
  const button = buttons.find((b) => b.text === label);
  if (!button) throw new Error(`no "${label}" button in the last dialog: ${buttons.map((b) => b.text).join(", ")}`);
  await act(async () => {
    button.onPress?.();
  });
}

export function spyOnAlert(): jest.SpyInstance {
  return jest.spyOn(Alert, "alert").mockImplementation(() => {});
}
