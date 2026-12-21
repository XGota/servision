import { act, fireEvent, screen, waitFor, within } from "expo-router/testing-library";
import {
  T1_ID,
  V,
  confirmDialog,
  harness,
  installHarness,
  launchAs,
  openTab,
  qrCodes,
  settings,
  spyOnAlert,
  stations,
  type Who,
} from "./ownerHarness.tsx";

installHarness();

async function openSettings(who: Who = "owner") {
  await launchAs(who);
  await openTab("Cilësimet");
  await screen.findByTestId("card-venue");
}

const type = (testID: string, text: string) => fireEvent.changeText(screen.getByTestId(testID), text);
const lastPut = () => harness.backend.requests.filter((r) => r.method === "PUT" && r.path === `${V}/settings`).at(-1)?.body;

describe("Settings: venue and escalation", () => {
  it("shows the venue name, the thresholds in minutes with their defaults, and the table alert", async () => {
    await openSettings();
    expect(screen.getByTestId("venue-name").props.value).toBe("Kafe Liria");
    expect(screen.getByTestId("threshold-high").props.value).toBe("1,5");
    expect(screen.getByTestId("threshold-medium").props.value).toBe("2");
    expect(screen.getByTestId("threshold-low").props.value).toBe("5");
    expect(screen.getByText("Parazgjedhja: 1 min")).toBeTruthy();
    expect(screen.getByTestId("table-alert").props.value).toBe("10");
    // Only the changed one can be reset.
    expect(screen.getByTestId("threshold-reset-high").props.accessibilityState.disabled).toBe(false);
    expect(screen.getByTestId("threshold-reset-medium").props.accessibilityState.disabled).toBe(true);
  });

  it("saves a threshold typed in minutes as milliseconds, and only what changed", async () => {
    harness.backend.on(`PUT ${V}/settings`, (request) => ({
      status: 200,
      body: { ...settings, escalationMs: { ...settings.escalationMs, ...(request.body as { escalationMs: object }).escalationMs } },
    }));
    await openSettings();
    await type("threshold-medium", "3");
    await type("threshold-low", "7,5");
    await fireEvent.press(screen.getByTestId("escalation-save"));

    expect(await screen.findByTestId("escalation-saved")).toBeTruthy();
    expect(lastPut()).toEqual({ escalationMs: { medium: 180_000, low: 450_000 } });
    expect(screen.getByTestId("threshold-medium").props.value).toBe("3");
  });

  it("saves the table alert minutes", async () => {
    harness.backend.on(`PUT ${V}/settings`, { status: 200, body: { ...settings, tableAlertMinutes: 15 } });
    await openSettings();
    await type("table-alert", "15");
    await fireEvent.press(screen.getByTestId("escalation-save"));
    await screen.findByTestId("escalation-saved");
    expect(lastPut()).toEqual({ tableAlertMinutes: 15 });
  });

  it("refuses thresholds outside one second to 24 hours and unusable table alerts, without calling the backend", async () => {
    await openSettings();
    for (const bad of ["", "abc", "0", "1441", "-2"]) {
      await type("threshold-high", bad);
      await fireEvent.press(screen.getByTestId("escalation-save"));
      expect(screen.getByText("Shkruaj minutat: nga 1 sekondë deri në 24 orë.")).toBeTruthy();
    }
    await type("threshold-high", "1");
    await type("table-alert", "241");
    await fireEvent.press(screen.getByTestId("escalation-save"));
    expect(screen.getByText("Shkruaj një numër të plotë nga 1 deri në 240.")).toBeTruthy();
    expect(harness.backend.count(`PUT ${V}/settings`)).toBe(0);
  });

  it("resets one threshold to the server default by sending null", async () => {
    harness.backend.on(`PUT ${V}/settings`, { status: 200, body: { ...settings, escalationMs: { ...settings.escalationMs, high: 60_000 } } });
    await openSettings();
    await fireEvent.press(screen.getByTestId("threshold-reset-high"));
    await waitFor(() => expect(screen.getByTestId("threshold-high").props.value).toBe("1"));
    expect(lastPut()).toEqual({ escalationMs: { high: null } });
  });

  it("saves the venue name and languages (the first chosen is the default) and keeps at least one", async () => {
    harness.backend.on(`PUT ${V}/settings`, { status: 200, body: { ...settings, name: "Kafe Liria 2", languages: ["en"] } });
    await openSettings();
    await type("venue-name", "Kafe Liria 2");
    await fireEvent.press(screen.getByTestId("language-sq"));
    await fireEvent.press(screen.getByTestId("language-en"));
    await fireEvent.press(screen.getByTestId("venue-save"));
    expect(await screen.findByText("Zgjidh të paktën një gjuhë.")).toBeTruthy();
    expect(harness.backend.count(`PUT ${V}/settings`)).toBe(0);

    await fireEvent.press(screen.getByTestId("language-en"));
    await fireEvent.press(screen.getByTestId("venue-save"));
    await screen.findByTestId("venue-saved");
    expect(lastPut()).toEqual({ name: "Kafe Liria 2", languages: ["en"] });
  });

  it("shows the backend's refusal", async () => {
    harness.backend.on(`PUT ${V}/settings`, { status: 422, body: { error: "invalid_name" } });
    await openSettings();
    await type("venue-name", "Kafe i ri");
    await fireEvent.press(screen.getByTestId("venue-save"));
    expect(await screen.findByTestId("venue-error")).toBeTruthy();
  });
});

describe("Settings: staff code and QR codes", () => {
  it("shows the staff code and rotates it only after the confirmation", async () => {
    const alert = spyOnAlert();
    harness.backend.on(`POST ${V}/settings/staff-code/rotate`, { status: 200, body: { staffCode: "K7M2QX" } });
    await openSettings();
    expect(screen.getByTestId("staff-code").props.children).toBe("LIRIA");

    await fireEvent.press(screen.getByTestId("staff-code-rotate"));
    expect(alert.mock.calls.at(-1)?.[0]).toBe("Të ndryshohet kodi i stafit?");
    expect(harness.backend.count(`POST ${V}/settings/staff-code/rotate`)).toBe(0);
    await confirmDialog(alert, "Ndrysho kodin");
    await waitFor(() => expect(screen.getByTestId("staff-code").props.children).toBe("K7M2QX"));
    expect(harness.backend.count(`POST ${V}/settings/staff-code/rotate`)).toBe(1);
  });

  it("lists a QR code per table and rotates one after the confirmation", async () => {
    const alert = spyOnAlert();
    const fresh = { ...qrCodes[0]!, token: "f".repeat(32) };
    harness.backend.on(`POST ${V}/tables/${T1_ID}/qr/rotate`, { status: 200, body: fresh });
    await openSettings();
    expect(screen.getByTestId(`qr-token-${T1_ID}`).props.children).toBe(qrCodes[0]!.token);
    expect(within(screen.getByTestId("card-qr")).getAllByText("Salla")).toHaveLength(2);

    await fireEvent.press(screen.getByTestId(`qr-rotate-${T1_ID}`));
    expect(alert.mock.calls.at(-1)?.[0]).toBe("Të ndryshohet QR-ja e T1?");
    expect(harness.backend.count(`POST ${V}/tables/${T1_ID}/qr/rotate`)).toBe(0);
    await confirmDialog(alert, "Ndrysho");
    await waitFor(() => expect(screen.getByTestId(`qr-token-${T1_ID}`).props.children).toBe(fresh.token));
    // The other table keeps its code.
    expect(screen.getByTestId(`qr-token-${qrCodes[1]!.tableId}`).props.children).toBe(qrCodes[1]!.token);
  });
});

describe("Settings: stations", () => {
  it("lists stations with online, stale and revoked status", async () => {
    await openSettings();
    expect(screen.getByTestId("station-status-st-bar").props.children).toBe("Në linjë");
    expect(screen.getByTestId("station-status-st-kitchen").props.children).toBe("Pa lidhje");
    expect(screen.getByTestId("station-status-st-old").props.children).toBe("Revokuar");
    expect(within(screen.getByTestId("station-st-bar")).getByText("Parë: 1 min")).toBeTruthy();
    // A revoked station cannot be revoked again.
    expect(screen.queryByTestId("station-revoke-st-old")).toBeNull();
  });

  it("creates a pairing code, shows it large and counts down to its expiry", async () => {
    harness.backend.on(`POST ${V}/stations/pairing-codes`, () => ({
      status: 201,
      body: { code: "K7M2QXWA", expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() },
    }));
    await openSettings();
    jest.useFakeTimers({ now: Date.now() });

    await fireEvent.press(screen.getByTestId("pairing-create"));
    expect(await screen.findByTestId("pairing-code")).toBeTruthy();
    expect(screen.getByTestId("pairing-code").props.children).toBe("K7M2 QXWA");
    expect(screen.getByTestId("pairing-countdown").props.children).toBe("Skadon pas 15:00");

    await act(async () => {
      jest.advanceTimersByTime(61_000);
    });
    expect(screen.getByTestId("pairing-countdown").props.children).toBe("Skadon pas 13:59");

    await act(async () => {
      jest.advanceTimersByTime(14 * 60_000);
    });
    expect(screen.queryByTestId("pairing-countdown")).toBeNull();
    expect(screen.getByTestId("pairing-expired")).toBeTruthy();
    expect(harness.backend.count(`POST ${V}/stations/pairing-codes`)).toBe(1);
  });

  it("revokes a station after the confirmation", async () => {
    const alert = spyOnAlert();
    harness.backend.on(`POST ${V}/stations/st-kitchen/revoke`, {
      status: 200,
      body: { ...stations[1]!, status: "revoked", revokedAt: new Date().toISOString() },
    });
    await openSettings();
    await fireEvent.press(screen.getByTestId("station-revoke-st-kitchen"));
    expect(alert.mock.calls.at(-1)?.[0]).toBe('Të revokohet stacioni "Kuzhina"?');
    expect(harness.backend.count(`POST ${V}/stations/st-kitchen/revoke`)).toBe(0);
    await confirmDialog(alert, "Revoko");
    await waitFor(() => expect(screen.getByTestId("station-status-st-kitchen").props.children).toBe("Revokuar"));
    expect(screen.queryByTestId("station-revoke-st-kitchen")).toBeNull();
  });

  it("gives a manager the station list but no pairing code and no revoke", async () => {
    await openSettings("manager");
    expect(screen.getByTestId("station-owner-only")).toBeTruthy();
    expect(screen.queryByTestId("pairing-create")).toBeNull();
    expect(screen.queryByTestId("station-revoke-st-bar")).toBeNull();
    expect(screen.queryByTestId("station-revoke-st-kitchen")).toBeNull();
    expect(screen.getByTestId("station-status-st-bar")).toBeTruthy();
    // The rest of Settings is a manager's.
    expect(screen.getByTestId("staff-code-rotate")).toBeTruthy();
  });

  it("is not available to a waiter", async () => {
    await launchAs("waiter");
    expect(screen.queryByText("Cilësimet")).toBeNull();
    expect(harness.backend.count(`GET ${V}/settings`)).toBe(0);
    expect(harness.backend.count(`GET ${V}/stations`)).toBe(0);
  });
});
