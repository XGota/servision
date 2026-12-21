import { Alert } from "react-native";
import { act, fireEvent, renderRouter, screen, testRouter, waitFor } from "expo-router/testing-library";
import AlertsRoute from "../app/alerts.tsx";
import RootLayout from "../app/_layout.tsx";
import FloorRoute from "../app/floor.tsx";
import Index from "../app/index.tsx";
import MenuRoute from "../app/menu.tsx";
import SettingsRoute from "../app/settings.tsx";
import StaffRoute from "../app/staff.tsx";
import TasksRoute from "../app/tasks.tsx";
import TodayRoute from "../app/today.tsx";
import {
  BAR,
  FakeBackend,
  FakeSocket,
  LIRIA,
  login,
  me,
  membership,
  quietVenue,
} from "./backend.tsx";
import { STAFF_ID, VENUE_ID } from "./support.tsx";

// The icon font is a bundled asset, which jest has no registry for; the tests do not look at icons.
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

const TOKEN_KEY = "servision.session.token";
const VENUE_KEY = "servision.session.venueId";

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

const OWNER_TABS = ["Sot", "Alarmet", "Menuja", "Stafi", "Cilësimet"];

let backend: FakeBackend;
const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

beforeEach(() => {
  mockSecure.clear();
  backend = quietVenue(new FakeBackend());
  FakeSocket.reset();
  globalThis.fetch = backend.fetch as unknown as typeof fetch;
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  jest.restoreAllMocks();
});

const ownerMe = () => me("owner", [membership(LIRIA, "owner")]);
const waiterMe = () => me("staff", [membership(LIRIA, "waiter")]);

async function signInOwner(email = "drita@kafeliria.test", password = "liria-owner-dev") {
  await fireEvent.changeText(await screen.findByTestId("input-email"), email);
  await fireEvent.changeText(screen.getByTestId("input-password"), password);
  await fireEvent.press(screen.getByTestId("sign-in-submit"));
}

async function signInStaff(code = "LIRIA", pin = "1234") {
  await fireEvent.press(await screen.findByTestId("mode-staff"));
  await fireEvent.changeText(screen.getByTestId("input-venue-code"), code);
  for (const digit of pin) await fireEvent.press(screen.getByTestId(`pin-key-${digit}`));
  await fireEvent.press(screen.getByTestId("sign-in-submit"));
}

async function launch(initialUrl = "/") {
  await renderRouter(routes, { initialUrl });
}

describe("sign-in", () => {
  it("signs an owner in, lands on the Floor with the owner tabs, and stores the token", async () => {
    const m = ownerMe();
    backend.on("POST /api/auth/owner", { status: 200, body: login(m, "owner-token") });
    await launch();
    await signInOwner();

    expect(await screen.findByTestId("area-Salla")).toBeTruthy();
    for (const tab of OWNER_TABS) expect(screen.getAllByText(tab).length).toBeGreaterThan(0);
    expect(backend.find("POST /api/auth/owner")?.body).toEqual({ email: "drita@kafeliria.test", password: "liria-owner-dev" });
    expect(mockSecure.get(TOKEN_KEY)).toBe("owner-token");
    // The venue comes from the membership, and the token rides on the venue calls.
    const tables = backend.find(`GET /api/venues/${VENUE_ID}/tables`);
    expect(tables?.headers.Authorization).toBe("Bearer owner-token");
  });

  it("signs a waiter in with the venue code and PIN pad, lands in the Inbox with only Inbox and Floor", async () => {
    backend.on("POST /api/auth/staff", { status: 200, body: login(waiterMe(), "staff-token") });
    await launch();
    await signInStaff("liria", "1234");

    expect(await screen.findByTestId("inbox-empty")).toBeTruthy();
    expect(backend.find("POST /api/auth/staff")?.body).toEqual({ venueCode: "liria", pin: "1234" });
    expect(mockSecure.get(TOKEN_KEY)).toBe("staff-token");
    expect(backend.find(`GET /api/venues/${VENUE_ID}/tasks`)?.headers.Authorization).toBe("Bearer staff-token");
    expect(screen.getAllByText("Kutia").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Salla").length).toBeGreaterThan(0);
    for (const tab of OWNER_TABS) expect(screen.queryByText(tab)).toBeNull();
  });

  it("keeps the submit disabled until the PIN has 4 digits", async () => {
    await launch();
    await fireEvent.press(await screen.findByTestId("mode-staff"));
    await fireEvent.changeText(screen.getByTestId("input-venue-code"), "LIRIA");
    for (const digit of "123") await fireEvent.press(screen.getByTestId(`pin-key-${digit}`));
    await fireEvent.press(screen.getByTestId("sign-in-submit"));
    expect(backend.count("POST /api/auth/staff")).toBe(0);
  });

  it("says the credentials are wrong, for both modes", async () => {
    backend.on("POST /api/auth/owner", { status: 401, body: { error: "invalid_credentials" } });
    backend.on("POST /api/auth/staff", { status: 401, body: { error: "invalid_credentials" } });
    await launch();
    await signInOwner("drita@kafeliria.test", "wrong");
    expect(await screen.findByText("Email-i ose fjalëkalimi nuk është i saktë.")).toBeTruthy();
    await signInStaff("LIRIA", "0000");
    expect(await screen.findByText("Kodi i vendit ose PIN-i nuk është i saktë.")).toBeTruthy();
    expect(screen.queryByTestId("sign-in-notice")).toBeNull();
  });

  it("shows the lockout in minutes from retryAfter", async () => {
    backend.on("POST /api/auth/staff", {
      status: 429,
      body: { error: "locked", retryAfter: 287 },
      headers: { "Retry-After": "287" },
    });
    await launch();
    await signInStaff();
    expect(await screen.findByText("Shumë përpjekje të gabuara. Provo përsëri pas 5 minutash.")).toBeTruthy();
  });

  it("shows the rate limit and network errors", async () => {
    backend.on("POST /api/auth/owner", { status: 429, body: { error: "rate_limited" }, headers: { "Retry-After": "4" } });
    await launch();
    await signInOwner();
    expect(await screen.findByText("Shumë kërkesa. Provo përsëri pas 4 sekondash.")).toBeTruthy();

    backend.on("POST /api/auth/owner", { status: 0, network: true });
    await signInOwner();
    expect(await screen.findByText("S'ka lidhje me serverin. Kontrollo rrjetin dhe provo përsëri.")).toBeTruthy();
  });
});

describe("roles and venues", () => {
  it("does not give a waiter the owner tabs or routes", async () => {
    mockSecure.set(TOKEN_KEY, "staff-token");
    backend.on("GET /api/me", { status: 200, body: waiterMe() });
    await launch();
    expect(await screen.findByTestId("inbox-empty")).toBeTruthy();
    for (const tab of OWNER_TABS) expect(screen.queryByText(tab)).toBeNull();
    await act(async () => {
      try {
        await testRouter.navigate("/today");
      } catch {
        // The protected route does not exist for a waiter; either way nothing may render.
      }
    });
    expect(screen.queryByTestId("kpi-orders")).toBeNull();
  });

  it("gives a manager the owner tabs, and the owner reaches the Inbox through Tasks", async () => {
    mockSecure.set(TOKEN_KEY, "tok");
    backend.on("GET /api/me", { status: 200, body: me("staff", [membership(LIRIA, "manager")]) });
    await launch();
    expect(await screen.findByTestId("area-Salla")).toBeTruthy();
    for (const tab of OWNER_TABS) expect(screen.getAllByText(tab).length).toBeGreaterThan(0);

    await fireEvent.press(screen.getByTestId("tasks-button"));
    expect(await screen.findByTestId("inbox-empty")).toBeTruthy();
  });

  it("opens an owner tab from the bar", async () => {
    mockSecure.set(TOKEN_KEY, "tok");
    backend.on("GET /api/me", { status: 200, body: ownerMe() });
    backend.on(`GET /api/venues/${VENUE_ID}/today`, {
      status: 200,
      body: { date: "2026-10-31", orders: 3, items: 5, revenueE4: 0, guestCalls: 0, billRequests: 0, escalations: 0, tablesTurned: 0, timeToAccept: { count: 0, medianSeconds: null, p90Seconds: null } },
    });
    await launch();
    await screen.findByTestId("area-Salla");
    await fireEvent.press(screen.getAllByText("Sot")[0]!);
    expect(await screen.findByTestId("kpi-orders")).toBeTruthy();
  });

  it("asks an owner with two memberships for the venue, then remembers it", async () => {
    const m = me("owner", [membership(LIRIA, "owner"), membership(BAR, "owner")]);
    backend.on("POST /api/auth/owner", { status: 200, body: login(m, "owner-token") });
    await launch();
    await signInOwner();

    expect(await screen.findByTestId("venue-picker")).toBeTruthy();
    expect(backend.count(`GET /api/venues/${VENUE_ID}/tables`)).toBe(0);
    await fireEvent.press(screen.getByTestId(`venue-${LIRIA.venueId}`));

    expect(await screen.findByTestId("area-Salla")).toBeTruthy();
    expect(mockSecure.get(VENUE_KEY)).toBe(LIRIA.venueId);
  });

  it("goes straight to the remembered venue when a restored owner has two memberships", async () => {
    mockSecure.set(TOKEN_KEY, "tok");
    mockSecure.set(VENUE_KEY, LIRIA.venueId);
    backend.on("GET /api/me", { status: 200, body: me("owner", [membership(LIRIA, "owner"), membership(BAR, "owner")]) });
    await launch();
    expect(await screen.findByTestId("area-Salla")).toBeTruthy();
    expect(screen.queryByTestId("venue-picker")).toBeNull();
  });
});

describe("session", () => {
  it("restores a stored token through GET /api/me without a sign-in", async () => {
    mockSecure.set(TOKEN_KEY, "stored-token");
    backend.on("GET /api/me", { status: 200, body: ownerMe() });
    await launch();
    expect(await screen.findByTestId("area-Salla")).toBeTruthy();
    expect(backend.find("GET /api/me")?.headers.Authorization).toBe("Bearer stored-token");
    expect(backend.requests.some((r) => r.path.startsWith("/api/auth/"))).toBe(false);
  });

  it("opens the socket with the token as the first message, never in the URL", async () => {
    mockSecure.set(TOKEN_KEY, "stored-token");
    backend.on("GET /api/me", { status: 200, body: ownerMe() });
    await launch();
    await screen.findByTestId("area-Salla");
    const socket = FakeSocket.last;
    expect(socket.url).toBe(`ws://127.0.0.1:8080/ws/venues/${VENUE_ID}`);
    await socket.accept();
    expect(socket.sent).toEqual([JSON.stringify({ type: "auth", token: "stored-token" })]);
  });

  it("shows the sign-in with a notice when the stored token is rejected, and clears it", async () => {
    mockSecure.set(TOKEN_KEY, "old-token");
    backend.on("GET /api/me", { status: 401, body: { error: "unauthorized" } });
    await launch();
    expect(await screen.findByTestId("sign-in-notice")).toBeTruthy();
    expect(screen.getByText("Sesioni përfundoi. Hyr përsëri.")).toBeTruthy();
    expect(mockSecure.has(TOKEN_KEY)).toBe(false);
  });

  it("keeps the token and offers a retry when the server cannot be reached at launch", async () => {
    mockSecure.set(TOKEN_KEY, "stored-token");
    backend.on("GET /api/me", { status: 0, network: true });
    await launch();
    expect(await screen.findByTestId("restore-failed")).toBeTruthy();
    expect(mockSecure.get(TOKEN_KEY)).toBe("stored-token");

    backend.on("GET /api/me", { status: 200, body: ownerMe() });
    await fireEvent.press(screen.getByText("Provo përsëri"));
    expect(await screen.findByTestId("area-Salla")).toBeTruthy();
  });

  it("returns to sign-in when any call is answered 401", async () => {
    mockSecure.set(TOKEN_KEY, "tok");
    backend.on("GET /api/me", { status: 200, body: waiterMe() });
    await launch();
    await screen.findByTestId("inbox-empty");

    backend.on(`GET /api/venues/${VENUE_ID}/tasks`, { status: 401, body: { error: "unauthorized" } });
    // Connecting reloads the tasks, and that call finds the session gone.
    await FakeSocket.last.accept();

    expect(await screen.findByTestId("sign-in-notice")).toBeTruthy();
    expect(mockSecure.has(TOKEN_KEY)).toBe(false);
  });

  it("returns to sign-in when the server ends the session on the socket", async () => {
    mockSecure.set(TOKEN_KEY, "tok");
    backend.on("GET /api/me", { status: 200, body: waiterMe() });
    await launch();
    await screen.findByTestId("inbox-empty");
    await FakeSocket.last.accept();
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });
    expect(await screen.findByTestId("sign-in-notice")).toBeTruthy();
    expect(mockSecure.has(TOKEN_KEY)).toBe(false);
  });

  it("signs out: revokes the session, clears the token and shows the sign-in", async () => {
    mockSecure.set(TOKEN_KEY, "tok");
    backend.on("GET /api/me", { status: 200, body: waiterMe() });
    backend.on("POST /api/auth/logout", { status: 204 });
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    await launch();
    await screen.findByTestId("inbox-empty");

    await fireEvent.press(screen.getAllByTestId("account-button")[0]!);
    const buttons = alert.mock.calls[0]?.[2] ?? [];
    expect(alert.mock.calls[0]?.[1]).toContain("Arta");
    await act(async () => {
      buttons.find((b) => b.text === "Dil")?.onPress?.();
    });

    expect(await screen.findByTestId("sign-in")).toBeTruthy();
    await waitFor(() => expect(backend.count("POST /api/auth/logout")).toBe(1));
    expect(backend.find("POST /api/auth/logout")?.headers.Authorization).toBe("Bearer tok");
    expect(mockSecure.has(TOKEN_KEY)).toBe(false);
    expect(screen.queryByTestId("sign-in-notice")).toBeNull();
    expect(STAFF_ID).toBeTruthy();
  });
});
