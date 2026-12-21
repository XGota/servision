// The variant is read from expo-constants when src/variant.ts loads, so this must be registered first.
jest.mock("expo-constants", () => {
  const actual = jest.requireActual("expo-constants");
  const real = actual.default ?? actual;
  return {
    __esModule: true,
    ...actual,
    default: { ...real, expoConfig: { ...real.expoConfig, extra: { ...real.expoConfig?.extra, variant: "ops" } } },
  };
});

// The harness registers the mocks of the icon font and secure store, so it is imported before the app.
import { harness, installHarness, mockSecure, routes } from "./ownerHarness.tsx";
import { Alert, Share } from "react-native";
import { act, fireEvent, renderRouter, screen, testRouter, waitFor, within } from "expo-router/testing-library";
import type {
  AdminVenueDetail,
  AdminVenueSummary,
  CreatedVenue,
  Incident,
  LoginResponse,
  MenuImportReport,
  Me,
} from "@servision/api-client";
import IncidentsRoute from "../app/incidents.tsx";
import NewVenueRoute from "../app/new-venue.tsx";
import StationsRoute from "../app/stations.tsx";
import VenueDetailRoute from "../app/venues/[id].tsx";
import VenuesLayout from "../app/venues/_layout.tsx";
import VenuesRoute from "../app/venues/index.tsx";
import { ops } from "../i18n/ops.ts";
import { o } from "../i18n/owner.ts";
import { t } from "../i18n/strings.ts";

installHarness();

const OPS_TOKEN_KEY = "servision.ops.session.token";
const STAFF_TOKEN_KEY = "servision.session.token";
const ADMIN_ID = "00000000-0000-4000-8000-000000000901";
const LIRIA_ID = "00000000-0000-4000-8000-000000000001";
const BAR_ID = "00000000-0000-4000-8000-000000000002";

const opsRoutes = {
  ...routes,
  incidents: IncidentsRoute,
  "new-venue": NewVenueRoute,
  stations: StationsRoute,
  "venues/_layout": VenuesLayout,
  "venues/index": VenuesRoute,
  "venues/[id]": VenueDetailRoute,
};

const adminMe = (admin = true): Me => ({
  session: { kind: "user", admin, venueId: null, expiresAt: "2026-11-30T12:00:00Z" },
  user: { id: ADMIN_ID, displayName: "Ana Admin", email: "ana@servision.test", isAdmin: true },
  memberships: [],
  sections: [],
});

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

const incidents: Incident[] = [
  {
    venueId: LIRIA_ID,
    venueName: "Kafe Liria",
    kind: "task_escalated",
    since: minutesAgo(9),
    details: { taskId: "t1", tableId: "x", tableName: "T3", type: "call", priority: "high", escalationLevel: 2 },
  },
  {
    venueId: BAR_ID,
    venueName: "Bar Diellit",
    kind: "table_stuck",
    since: minutesAgo(25),
    details: { tableId: "y", tableName: "A1", state: "bill_requested", minutes: 25 },
  },
  {
    venueId: LIRIA_ID,
    venueName: "Kafe Liria",
    kind: "station_offline",
    since: minutesAgo(40),
    details: { stationId: "st-kitchen", name: "Kuzhina", minutes: 40 },
  },
];

const venues: AdminVenueSummary[] = [
  {
    id: BAR_ID,
    name: "Bar Diellit",
    timezone: "Europe/Belgrade",
    lifecycle: "onboarding",
    staffCode: "DIELLI",
    owners: [{ userId: "u2", displayName: "Besa Krasniqi", email: "besa@example.com" }],
    stations: { online: 0, stale: 0, revoked: 0 },
    lastActivity: null,
    openIncidents: 1,
    createdAt: minutesAgo(5000),
  },
  {
    id: LIRIA_ID,
    name: "Kafe Liria",
    timezone: "Europe/Belgrade",
    lifecycle: "live",
    staffCode: "LIRIA",
    owners: [{ userId: "u1", displayName: "Drita", email: "drita@kafeliria.test" }],
    stations: { online: 1, stale: 1, revoked: 0 },
    lastActivity: minutesAgo(2),
    openIncidents: 2,
    createdAt: minutesAgo(9000),
  },
];

const liriaDetail: AdminVenueDetail = {
  id: LIRIA_ID,
  name: "Kafe Liria",
  timezone: "Europe/Belgrade",
  lifecycle: "live",
  staffCode: "LIRIA",
  languages: ["sq", "en"],
  createdAt: minutesAgo(9000),
  tables: 6,
  menuItems: 12,
  members: [
    { userId: "u1", displayName: "Drita", email: "drita@kafeliria.test", role: "owner", disabled: false },
    { userId: "u3", displayName: "Arta", email: null, role: "waiter", disabled: true },
  ],
  stationCounts: { online: 1, stale: 1, revoked: 0 },
  stations: [
    { id: "st-bar", name: "Bar", publicKeyFingerprint: "ab", pairedAt: minutesAgo(5000), lastSeen: minutesAgo(1), revokedAt: null, status: "online" },
    { id: "st-kitchen", name: "Kuzhina", publicKeyFingerprint: "cd", pairedAt: minutesAgo(5000), lastSeen: minutesAgo(40), revokedAt: null, status: "stale" },
  ],
  lastActivity: minutesAgo(2),
  incidents: [incidents[0]!, incidents[2]!],
};

const barDetail: AdminVenueDetail = {
  ...liriaDetail,
  id: BAR_ID,
  name: "Bar Diellit",
  staffCode: "DIELLI",
  members: [{ userId: "u2", displayName: "Besa Krasniqi", email: "besa@example.com", role: "owner", disabled: false }],
  stations: [],
  stationCounts: { online: 0, stale: 0, revoked: 0 },
  incidents: [],
};

function report(overrides: Partial<MenuImportReport>): MenuImportReport {
  return {
    ok: true,
    dryRun: true,
    applied: false,
    rows: 0,
    categoriesToCreate: 0,
    itemsToCreate: 0,
    skipped: [],
    errors: [],
    errorsTruncated: false,
    ...overrides,
  };
}

/** The usual admin reads; tests overwrite single routes. */
function answerAdminReads(): void {
  harness.backend
    .on("GET /api/me", { status: 200, body: adminMe() })
    .on("GET /api/admin/incidents", { status: 200, body: incidents })
    .on("GET /api/admin/venues", { status: 200, body: venues })
    .on(`GET /api/admin/venues/${LIRIA_ID}`, { status: 200, body: liriaDetail })
    .on(`GET /api/admin/venues/${BAR_ID}`, { status: 200, body: barDetail })
    .on("POST /api/auth/logout", { status: 204 });
}

/** Opens the app with a stored admin token; resolves once the Incidents queue has loaded. */
async function launchSignedIn(): Promise<void> {
  mockSecure.set(OPS_TOKEN_KEY, "admin-tok");
  answerAdminReads();
  await renderRouter(opsRoutes, { initialUrl: "/" });
  await screen.findByTestId("incidents-pulse");
}

async function fillSignIn(email: string, password: string, totp: string): Promise<void> {
  await fireEvent.changeText(await screen.findByTestId("input-email"), email);
  await fireEvent.changeText(screen.getByTestId("input-password"), password);
  await fireEvent.changeText(screen.getByTestId("input-totp"), totp);
}

function adminLogin(token = "admin-tok", me: Me = adminMe()): LoginResponse {
  return { token, ...me };
}

describe("Servision Ops sign-in", () => {
  it("shows only the admin form: e-mail, password and the 6-digit code", async () => {
    answerAdminReads();
    await renderRouter(opsRoutes, { initialUrl: "/" });
    expect(await screen.findByTestId("input-totp")).toBeTruthy();
    expect(screen.getByTestId("input-email")).toBeTruthy();
    expect(screen.getByTestId("input-password")).toBeTruthy();
    expect(screen.queryByTestId("mode-owner")).toBeNull();
    expect(screen.queryByTestId("mode-staff")).toBeNull();
    expect(screen.queryByTestId("input-venue-code")).toBeNull();
  });

  it("signs in with the code, lands on Incidents and keeps the token under the Ops key only", async () => {
    answerAdminReads();
    harness.backend.on("GET /api/me", { status: 401, body: { error: "unauthorized" } });
    await renderRouter(opsRoutes, { initialUrl: "/" });
    await fillSignIn(" ana@servision.test ", "s3cret-pass", "123456");
    harness.backend.on("POST /api/auth/admin", { status: 200, body: adminLogin() });
    await fireEvent.press(screen.getByTestId("sign-in-submit"));

    expect(await screen.findByTestId("incidents-pulse")).toBeTruthy();
    expect(harness.backend.find("POST /api/auth/admin")?.body).toEqual({
      email: "ana@servision.test",
      password: "s3cret-pass",
      totp: "123456",
    });
    expect(mockSecure.get(OPS_TOKEN_KEY)).toBe("admin-tok");
    expect(mockSecure.has(STAFF_TOKEN_KEY)).toBe(false);
    expect(harness.backend.count("POST /api/auth/owner")).toBe(0);
  });

  it("does not submit until the code has 6 digits", async () => {
    answerAdminReads();
    harness.backend.on("GET /api/me", { status: 401, body: { error: "unauthorized" } });
    await renderRouter(opsRoutes, { initialUrl: "/" });
    await fillSignIn("ana@servision.test", "s3cret-pass", "12345");
    await fireEvent.press(screen.getByTestId("sign-in-submit"));
    expect(harness.backend.count("POST /api/auth/admin")).toBe(0);
  });

  it("says so when the code or password is wrong", async () => {
    answerAdminReads();
    harness.backend
      .on("GET /api/me", { status: 401, body: { error: "unauthorized" } })
      .on("POST /api/auth/admin", { status: 401, body: { error: "invalid_credentials" } });
    await renderRouter(opsRoutes, { initialUrl: "/" });
    await fillSignIn("ana@servision.test", "wrong", "000000");
    await fireEvent.press(screen.getByTestId("sign-in-submit"));
    expect(await screen.findByText(ops.signIn.invalid)).toBeTruthy();
    expect(mockSecure.has(OPS_TOKEN_KEY)).toBe(false);
  });

  it("refuses a session that is not an admin session and revokes it", async () => {
    answerAdminReads();
    harness.backend
      .on("GET /api/me", { status: 401, body: { error: "unauthorized" } })
      .on("POST /api/auth/admin", { status: 200, body: adminLogin("plain-tok", adminMe(false)) });
    await renderRouter(opsRoutes, { initialUrl: "/" });
    await fillSignIn("ana@servision.test", "s3cret-pass", "123456");
    await fireEvent.press(screen.getByTestId("sign-in-submit"));

    expect(await screen.findByText(ops.signIn.notAdmin)).toBeTruthy();
    expect(screen.queryByTestId("incidents-pulse")).toBeNull();
    expect(mockSecure.has(OPS_TOKEN_KEY)).toBe(false);
    await waitFor(() => expect(harness.backend.count("POST /api/auth/logout")).toBe(1));
    expect(harness.backend.find("POST /api/auth/logout")?.headers.Authorization).toBe("Bearer plain-tok");
  });

  it("drops a stored token whose session is not an admin session", async () => {
    mockSecure.set(OPS_TOKEN_KEY, "plain-tok");
    answerAdminReads();
    harness.backend.on("GET /api/me", { status: 200, body: adminMe(false) });
    await renderRouter(opsRoutes, { initialUrl: "/" });
    expect(await screen.findByTestId("input-totp")).toBeTruthy();
    expect(mockSecure.has(OPS_TOKEN_KEY)).toBe(false);
    expect(screen.queryByTestId("incidents-pulse")).toBeNull();
  });

  it("restores an admin session and signs out through the account button", async () => {
    await launchSignedIn();
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    await fireEvent.press(screen.getByTestId("account-button"));
    const buttons = (alert.mock.calls.at(-1)?.[2] ?? []) as { text?: string; onPress?: () => void }[];
    await act(async () => {
      buttons.find((b) => b.text === t.account.signOut)?.onPress?.();
    });
    expect(await screen.findByTestId("input-totp")).toBeTruthy();
    expect(mockSecure.has(OPS_TOKEN_KEY)).toBe(false);
    expect(harness.backend.count("POST /api/auth/logout")).toBe(1);
  });
});

describe("Incidents", () => {
  it("groups the queue by kind with the age of each, and a tap opens the venue", async () => {
    await launchSignedIn();
    expect(within(screen.getByTestId("pulse-task_escalated")).getByText("1")).toBeTruthy();
    expect(screen.getByTestId("incident-group-task_escalated")).toBeTruthy();
    expect(screen.getByTestId("incident-group-table_stuck")).toBeTruthy();
    expect(screen.getByTestId("incident-group-station_offline")).toBeTruthy();
    expect(screen.getByText(ops.incidents.escalated("T3", t.taskType.call, 2))).toBeTruthy();
    expect(screen.getByText(ops.incidents.stuck("A1", t.tableState.bill_requested, 25))).toBeTruthy();
    expect(screen.getByText(ops.incidents.offline("Kuzhina", 40))).toBeTruthy();
    expect(screen.getByText(t.age.minutes(25))).toBeTruthy();

    await fireEvent.press(screen.getByTestId("incident-table_stuck-0"));
    expect(await screen.findByTestId("venue-summary")).toBeTruthy();
    expect(screen.getByText("Bar Diellit")).toBeTruthy();
  });

  it("shows the all-clear state with no incidents", async () => {
    mockSecure.set(OPS_TOKEN_KEY, "admin-tok");
    answerAdminReads();
    harness.backend.on("GET /api/admin/incidents", { status: 200, body: [] });
    await renderRouter(opsRoutes, { initialUrl: "/" });
    expect(await screen.findByTestId("incidents-empty")).toBeTruthy();
  });

  it("has the Ops tabs and none of the staff app's", async () => {
    await launchSignedIn();
    for (const label of [ops.tabs.incidents, ops.tabs.venues, ops.tabs.newVenue, ops.tabs.stations]) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    for (const label of ["Sot", "Alarmet", "Menuja", "Stafi", "Cilësimet"]) {
      expect(screen.queryByText(label)).toBeNull();
    }
  });
});

describe("Venues", () => {
  it("lists venues, searches them, and opens the detail with owners, members, counts, stations and incidents", async () => {
    await launchSignedIn();
    await testRouter.navigate("/venues");
    expect(await screen.findByTestId(`venue-${LIRIA_ID}`)).toBeTruthy();
    expect(screen.getByTestId(`venue-${BAR_ID}`)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId("venue-search"), "besa@");
    expect(screen.queryByTestId(`venue-${LIRIA_ID}`)).toBeNull();
    expect(screen.getByTestId(`venue-${BAR_ID}`)).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("venue-search"), "zzz");
    expect(screen.getByTestId("venues-no-match")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("venue-search"), "liria");

    await fireEvent.press(screen.getByTestId(`venue-${LIRIA_ID}`));
    expect(await screen.findByTestId("venue-summary")).toBeTruthy();
    expect(screen.getByTestId("venue-tables").props.children).toBe(ops.detail.tables(6));
    expect(screen.getByTestId("venue-menu-items").props.children).toBe(ops.detail.menuItems(12));
    expect(within(screen.getByTestId("member-u1")).getByText(/drita@kafeliria.test/)).toBeTruthy();
    expect(within(screen.getByTestId("member-u3")).getByText(new RegExp(ops.detail.disabled))).toBeTruthy();
    expect(within(screen.getByTestId("station-st-kitchen")).getByText(o.settings.stationStatus.stale)).toBeTruthy();
    expect(within(screen.getByTestId("station-st-bar")).getByText(o.settings.stationStatus.online)).toBeTruthy();
    expect(within(screen.getByTestId("venue-incidents")).getByText(ops.incidents.kinds.station_offline)).toBeTruthy();
  });

  it("creates a pairing code and shows it large with a countdown", async () => {
    await launchSignedIn();
    harness.backend.on(`POST /api/admin/venues/${LIRIA_ID}/pairing-codes`, {
      status: 201,
      body: { code: "K7M2QXWA", expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() },
    });
    await testRouter.navigate(`/venues/${LIRIA_ID}`);
    await fireEvent.press(await screen.findByTestId("pairing-create"));
    expect(await screen.findByText("K7M2 QXWA")).toBeTruthy();
    expect(screen.getByTestId("pairing-countdown").props.children).toMatch(/1[45]:\d\d|15:00/);
  });
});

describe("Stations", () => {
  it("lists the stations of all venues, the ones not seen first", async () => {
    await launchSignedIn();
    await testRouter.navigate("/stations");
    expect(await screen.findByTestId("station-row-st-kitchen")).toBeTruthy();
    expect(screen.getByTestId("station-row-st-bar")).toBeTruthy();
    // Only Kafe Liria has stations, so one detail read; Bar Diellit has none and is not asked.
    expect(harness.backend.count(`GET /api/admin/venues/${BAR_ID}`)).toBe(0);
    await fireEvent.press(screen.getByTestId("station-row-st-kitchen"));
    expect(await screen.findByTestId("venue-summary")).toBeTruthy();
  });
});

describe("New venue", () => {
  const created = (overrides: Partial<CreatedVenue["owner"]> = {}): CreatedVenue => ({
    venue: { id: BAR_ID, name: "Bar Diellit", timezone: "Europe/Belgrade", staffCode: "DIELLI" },
    owner: {
      userId: "u2",
      displayName: "Besa Krasniqi",
      email: "besa@example.com",
      existingUser: false,
      temporaryPassword: "x7KpQ2mRtV9wZ4bNcH3d",
      ...overrides,
    },
    tables: [
      { id: "t1", name: "T1", area: "Terasa", seats: 4, qrToken: "a".repeat(32) },
      { id: "t2", name: "T2", area: "Terasa", seats: 4, qrToken: "b".repeat(32) },
      { id: "t3", name: "T3", area: "Terasa", seats: 4, qrToken: "c".repeat(32) },
    ],
  });


  const justMade = (patch: Partial<AdminVenueSummary> = {}): AdminVenueSummary => ({ ...venues[0]!, createdAt: minutesAgo(0), ...patch });

  async function fillForm(): Promise<void> {
    await fireEvent.changeText(await screen.findByTestId("venue-name"), "Bar Diellit");
    await fireEvent.changeText(screen.getByTestId("venue-staff-code"), "dielli");
    await fireEvent.changeText(screen.getByTestId("owner-name"), "Besa Krasniqi");
    await fireEvent.changeText(screen.getByTestId("owner-email"), "besa@example.com");
    await fireEvent.changeText(screen.getByTestId("venue-tables-input"), "T1, T2 ,T3,");
    await fireEvent.changeText(screen.getByTestId("venue-area"), "Terasa");
  }

  it("creates the venue, shows the temporary password once with a warning, and it is gone after leaving", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", { status: 201, body: created() });
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction", activityType: undefined });
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.press(screen.getByTestId("create-venue"));

    expect(await screen.findByTestId("temp-password")).toBeTruthy();
    expect(screen.getByText("x7KpQ2mRtV9wZ4bNcH3d")).toBeTruthy();
    expect(screen.getByTestId("temp-password-warning").props.children).toBe(ops.newVenue.passwordWarning);
    expect(harness.backend.find("POST /api/admin/venues")?.body).toEqual({
      name: "Bar Diellit",
      staffCode: "dielli",
      owner: { displayName: "Besa Krasniqi", email: "besa@example.com" },
      tables: [
        { name: "T1", area: "Terasa", seats: 4 },
        { name: "T2", area: "Terasa", seats: 4 },
        { name: "T3", area: "Terasa", seats: 4 },
      ],
    });

    await fireEvent.press(screen.getByTestId("temp-password-copy"));
    expect(share).toHaveBeenCalledWith({ message: "x7KpQ2mRtV9wZ4bNcH3d" });

    // Away to another tab and back: the password is gone, and so is the form (no second create by accident).
    await testRouter.navigate("/incidents");
    await screen.findByTestId("incidents-pulse");
    await testRouter.navigate("/new-venue");
    expect(await screen.findByTestId("create-venue")).toBeTruthy();
    expect(screen.queryByText("x7KpQ2mRtV9wZ4bNcH3d")).toBeNull();
    expect(screen.queryByTestId("temp-password")).toBeNull();
    expect(screen.getByTestId("venue-name").props.value).toBe("");
    // Never persisted.
    expect([...mockSecure.values()]).not.toContain("x7KpQ2mRtV9wZ4bNcH3d");
    expect(harness.backend.count("POST /api/admin/venues")).toBe(1);
  });

  it("clears the password too when the venue is opened", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", { status: 201, body: created() });
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.press(screen.getByTestId("create-venue"));
    await fireEvent.press(await screen.findByTestId("created-open"));
    expect(await screen.findByTestId("venue-summary")).toBeTruthy();
    expect(screen.queryByText("x7KpQ2mRtV9wZ4bNcH3d")).toBeNull();
  });

  it("explains an existing owner account instead of showing a password", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", {
      status: 201,
      body: created({ existingUser: true, temporaryPassword: null }),
    });
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("existing-owner")).toBeTruthy();
    expect(screen.queryByTestId("temp-password")).toBeNull();
  });

  it("checks the form before sending and maps a taken staff code", async () => {
    await launchSignedIn();
    await testRouter.navigate("/new-venue");
    await fireEvent.press(await screen.findByTestId("create-venue"));
    expect(await screen.findByText(ops.newVenue.nameRequired)).toBeTruthy();
    expect(screen.getByText(ops.newVenue.ownerNameRequired)).toBeTruthy();
    expect(screen.getByText(ops.newVenue.emailInvalid)).toBeTruthy();
    expect(harness.backend.count("POST /api/admin/venues")).toBe(0);

    await fillForm();
    await fireEvent.changeText(screen.getByTestId("venue-tables-input"), "T1, t1");
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByText(ops.newVenue.tablesDuplicate)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId("venue-tables-input"), "T1");
    harness.backend.on("POST /api/admin/venues", { status: 409, body: { error: "staff_code_taken" } });
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByText(ops.newVenue.staffCodeTaken)).toBeTruthy();
    expect(screen.queryByTestId("temp-password")).toBeNull();
  });

  it("after a lost reply looks the venue up by its staff code instead of letting the admin create it twice", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", { status: 0, network: true });
    harness.backend.on("GET /api/admin/venues", { status: 200, body: [justMade()] });
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.press(screen.getByTestId("create-venue"));

    expect(await screen.findByTestId("venue-recovered")).toBeTruthy();
    expect(screen.getByText(ops.newVenue.recovered("Bar Diellit"))).toBeTruthy();
    expect(screen.getByText(ops.newVenue.recoveredNote)).toBeTruthy();
    expect(screen.queryByTestId("temp-password")).toBeNull();
    expect(harness.backend.count("POST /api/admin/venues")).toBe(1);
  });

  it("keeps the form and offers a retry when the venue is not there after a lost reply", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", { status: 0, network: true });
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.changeText(screen.getByTestId("venue-staff-code"), "NOSUCH");
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("create-failure")).toBeTruthy();
    expect(screen.queryByTestId("venue-recovered")).toBeNull();
    harness.backend.on("POST /api/admin/venues", { status: 201, body: created() });
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("temp-password")).toBeTruthy();
  });

  it("does not match another venue that only shares the staff code", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", { status: 0, network: true });
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.changeText(screen.getByTestId("venue-name"), "Pica Dielli"); // code DIELLI belongs to Bar Diellit
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("create-failure")).toBeTruthy();
    expect(screen.queryByTestId("venue-recovered")).toBeNull();
  });

  it("keeps checking on every retry after a lost reply, so a slow server cannot make a second venue", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", { status: 0, network: true });
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.changeText(screen.getByTestId("venue-staff-code"), "NOSUCH");
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("create-failure")).toBeTruthy();
    expect(harness.backend.count("POST /api/admin/venues")).toBe(1);

    // The first request finishes on the server after the first check: the venue is now in the list.
    harness.backend.on("GET /api/admin/venues", {
      status: 200,
      body: [justMade({ staffCode: "NOSUCH" })],
    });
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("venue-recovered")).toBeTruthy();
    expect(harness.backend.count("POST /api/admin/venues")).toBe(1);
  });

  it("treats staff_code_taken after a lost reply as a cue to check again", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", { status: 0, network: true });
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.changeText(screen.getByTestId("venue-staff-code"), "NOSUCH");
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("create-failure")).toBeTruthy();

    // The check on retry still sees nothing, the create then says the code is taken, and by then the venue shows.
    let reads = 0;
    harness.backend.on("POST /api/admin/venues", { status: 409, body: { error: "staff_code_taken" } });
    harness.backend.on("GET /api/admin/venues", () => {
      reads += 1;
      return { status: 200, body: reads === 1 ? [] : [justMade({ staffCode: "NOSUCH" })] };
    });
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("venue-recovered")).toBeTruthy();
    expect(screen.queryByText(ops.newVenue.staffCodeTaken)).toBeNull();
  });

  it("generates a staff code when the field is blank, shows it, and sends it", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", { status: 201, body: created() });
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.changeText(screen.getByTestId("venue-staff-code"), "");
    await fireEvent.press(screen.getByTestId("create-venue"));
    await screen.findByTestId("temp-password");
    const sent = (harness.backend.find("POST /api/admin/venues")?.body as { staffCode?: string }).staffCode;
    expect(sent).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
  });

  it("shows the generated code and sends the same one on a retry after a lost reply", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", { status: 0, network: true });
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.changeText(screen.getByTestId("venue-staff-code"), "");
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("create-failure")).toBeTruthy();
    const first = screen.getByTestId("venue-staff-code").props.value as string;
    expect(first).toMatch(/^[A-Z0-9]{6}$/);
    // Locked while unsure, so edits cannot turn the retry into a different venue.
    expect(screen.getByTestId("venue-staff-code").props.editable).toBe(false);
    expect(screen.getByTestId("venue-name").props.editable).toBe(false);
    expect(screen.getByTestId("owner-email").props.editable).toBe(false);

    harness.backend.on("POST /api/admin/venues", { status: 201, body: created() });
    await fireEvent.press(screen.getByTestId("create-venue"));
    await screen.findByTestId("temp-password");
    const bodies = harness.backend.requests
      .filter((r) => r.method === "POST" && r.path === "/api/admin/venues")
      .map((r) => (r.body as { staffCode?: string }).staffCode);
    expect(bodies).toEqual([first, first]);
  });

  it("finds the venue when the retry with a generated code gets staff_code_taken", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", { status: 0, network: true });
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.changeText(screen.getByTestId("venue-staff-code"), "");
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("create-failure")).toBeTruthy();
    const code = screen.getByTestId("venue-staff-code").props.value as string;

    let reads = 0;
    harness.backend.on("POST /api/admin/venues", { status: 409, body: { error: "staff_code_taken" } });
    harness.backend.on("GET /api/admin/venues", () => {
      reads += 1;
      return { status: 200, body: reads === 1 ? [] : [justMade({ staffCode: code })] };
    });
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("venue-recovered")).toBeTruthy();
  });

  it("does not take an older venue with the same name and owner for the new one", async () => {
    await launchSignedIn();
    harness.backend.on("POST /api/admin/venues", { status: 0, network: true });
    // venues[0] is Bar Diellit of besa@example.com, made days ago, with the same code the form carries.
    await testRouter.navigate("/new-venue");
    await fillForm();
    await fireEvent.press(screen.getByTestId("create-venue"));
    expect(await screen.findByTestId("create-failure")).toBeTruthy();
    expect(screen.queryByTestId("venue-recovered")).toBeNull();
  });
});

describe("Menu CSV import", () => {
  const CSV = "category,name_sq,price,vat\nKafe,Makiato,\"1,50\",E\nKafe,Espreso,abc,E\n";

  async function openImport(): Promise<void> {
    await launchSignedIn();
    await testRouter.navigate(`/venues/${LIRIA_ID}`);
    await screen.findByTestId("menu-import");
  }

  const IMPORT = `POST /api/admin/venues/${LIRIA_ID}/menu/import`;

  it("renders the errors of a dry run by line and column and offers no Apply", async () => {
    await openImport();
    harness.backend.on(IMPORT, {
      status: 200,
      body: report({
        ok: false,
        rows: 7,
        skipped: [{ line: 5, category: "Kafe", nameSq: "Makiato" }],
        errors: [
          { line: 3, column: null, message: "expected 6 columns but found 7" },
          { line: 4, column: "price", message: "at most 4 decimals" },
        ],
      }),
    });
    await fireEvent.changeText(screen.getByTestId("csv-input"), CSV);
    await fireEvent.press(screen.getByTestId("csv-dry-run"));

    expect(await screen.findByTestId("csv-errors")).toBeTruthy();
    expect(screen.getByText(ops.csv.errorRow(3, null, "expected 6 columns but found 7"))).toBeTruthy();
    expect(screen.getByText(ops.csv.errorRow(4, "price", "at most 4 decimals"))).toBeTruthy();
    expect(screen.getByTestId("csv-rows").props.children).toBe(ops.csv.rows(7));
    expect(within(screen.getByTestId("csv-skipped")).getByText(ops.csv.skippedRow(5, "Kafe", "Makiato"))).toBeTruthy();
    expect(screen.getByTestId("csv-failed")).toBeTruthy();
    expect(screen.queryByTestId("csv-apply")).toBeNull();

    const sent = harness.backend.find(IMPORT);
    expect(sent?.search).toBe("?dryRun=true");
    expect(sent?.body).toBe(CSV);
  });

  it("applies after a clean dry run and shows what was imported", async () => {
    await openImport();
    harness.backend.on(IMPORT, (request) =>
      request.search === "?dryRun=true"
        ? { status: 200, body: report({ rows: 3, categoriesToCreate: 1, itemsToCreate: 3 }) }
        : { status: 200, body: report({ dryRun: false, applied: true, rows: 3, categoriesToCreate: 1, itemsToCreate: 3 }) },
    );
    await fireEvent.changeText(screen.getByTestId("csv-input"), CSV);
    await fireEvent.press(screen.getByTestId("csv-dry-run"));

    expect(await screen.findByTestId("csv-dry-ok")).toBeTruthy();
    expect(screen.getByTestId("csv-categories").props.children).toBe(ops.csv.categoriesToCreate(1));
    expect(screen.getByTestId("csv-items").props.children).toBe(ops.csv.itemsToCreate(3));
    expect(harness.backend.count(IMPORT)).toBe(1);

    await fireEvent.press(screen.getByTestId("csv-apply"));
    expect(await screen.findByTestId("csv-applied")).toBeTruthy();
    expect(screen.getByText(ops.csv.applied(3, 1))).toBeTruthy();
    expect(harness.backend.requests.filter((r) => r.path.endsWith("/menu/import")).map((r) => r.search)).toEqual([
      "?dryRun=true",
      "?dryRun=false",
    ]);
    expect(screen.queryByTestId("csv-apply")).toBeNull();
  });

  it("withdraws the dry run when the text is edited, so Apply cannot apply other text", async () => {
    await openImport();
    harness.backend.on(IMPORT, { status: 200, body: report({ rows: 1, itemsToCreate: 1 }) });
    await fireEvent.changeText(screen.getByTestId("csv-input"), CSV);
    await fireEvent.press(screen.getByTestId("csv-dry-run"));
    expect(await screen.findByTestId("csv-apply")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("csv-input"), CSV + "Kafe,Kapuçino,2,E\n");
    expect(screen.queryByTestId("csv-apply")).toBeNull();
    expect(screen.queryByTestId("csv-report")).toBeNull();
  });

  it("shows the errors of a refused apply (422 carries the same report)", async () => {
    await openImport();
    harness.backend.on(IMPORT, {
      status: 422,
      body: report({ ok: false, dryRun: false, rows: 2, errors: [{ line: 2, column: "vat", message: "must be A, C, D or E" }] }),
    });
    await fireEvent.changeText(screen.getByTestId("csv-input"), CSV);
    await fireEvent.press(screen.getByTestId("csv-dry-run"));
    expect(await screen.findByText(ops.csv.errorRow(2, "vat", "must be A, C, D or E"))).toBeTruthy();
  });

  it("asks for text first and reports a too large file", async () => {
    await openImport();
    await fireEvent.press(screen.getByTestId("csv-dry-run"));
    expect(await screen.findByText(ops.csv.empty)).toBeTruthy();
    expect(harness.backend.count(IMPORT)).toBe(0);
    harness.backend.on(IMPORT, { status: 413, body: { error: "payload_too_large" } });
    await fireEvent.changeText(screen.getByTestId("csv-input"), "category,name_sq,price,vat\n");
    await fireEvent.press(screen.getByTestId("csv-dry-run"));
    expect(await screen.findByText(ops.errors.tooLarge)).toBeTruthy();
  });
});
