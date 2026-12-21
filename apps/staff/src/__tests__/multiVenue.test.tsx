import { act } from "@testing-library/react-native";
import { fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import type { Me } from "@servision/api-client";
import { BAR, FakeSocket, LIRIA, login, me, membership } from "./backend.tsx";
import {
  TOKEN_KEY,
  VENUE_KEY,
  V,
  confirmDialog,
  harness,
  installHarness,
  mockSecure,
  routes,
  spyOnAlert,
} from "./ownerHarness.tsx";
import { STAFF_ID } from "./support.tsx";

installHarness();

const THIRD = { venueId: "00000000-0000-4000-8000-000000000003", venueName: "Pizzeria Nata" };
const TERASA = "00000000-0000-4000-8000-000000000099";
const BAR_PATH = `/api/venues/${BAR.venueId}`;

const both: Me = me("owner", [membership(LIRIA, "owner"), membership(BAR, "owner")]);
const onlyBar: Me = me("owner", [membership(BAR, "owner")]);
const threeVenues: Me = me("owner", [membership(LIRIA, "owner"), membership(BAR, "owner"), membership(THIRD, "manager")]);
const withoutLiria: Me = me("owner", [membership(BAR, "owner"), membership(THIRD, "manager")]);

/** Stored session of an owner who works at Liria; `/api/me` answers `first` once, then `later`. */
async function launch(first: Me, later: Me | { status: number; body?: unknown; network?: true; hold?: Promise<unknown> }, connect = true) {
  mockSecure.set(TOKEN_KEY, "tok");
  mockSecure.set(VENUE_KEY, LIRIA.venueId);
  let calls = 0;
  harness.backend
    .on(`GET ${BAR_PATH}/tables`, {
      status: 200,
      body: [{ id: "bar-1", name: "B1", areaId: TERASA, area: "Terasa", seats: 2, state: "free", since: new Date().toISOString() }],
    })
    .on(`GET ${BAR_PATH}/tasks`, { status: 200, body: [] })
    .on("GET /api/me", () => {
      calls += 1;
      if (calls === 1) return { status: 200, body: first };
      return "session" in later ? { status: 200, body: later } : later;
    });
  await renderRouter(routes, { initialUrl: "/floor" });
  await screen.findByTestId("area-Salla");
  if (connect) await FakeSocket.last.accept();
}

const meCalls = () => harness.backend.count("GET /api/me");

describe("losing access to one venue of several", () => {
  it("moves to the only venue left, with a notice, when the server ends the socket", async () => {
    await launch(both, onlyBar);
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });

    expect(await screen.findByTestId("area-Terasa")).toBeTruthy();
    expect(screen.getByTestId("venue-lost-notice")).toBeTruthy();
    expect(screen.getByText("Nuk ke më qasje në Kafe Liria.")).toBeTruthy();
    expect(screen.queryByTestId("sign-in")).toBeNull();
    // Still the same session: the token is kept, the dropped venue is not remembered, nothing was revoked.
    expect(mockSecure.get(TOKEN_KEY)).toBe("tok");
    expect(mockSecure.has(VENUE_KEY)).toBe(false);
    expect(harness.backend.count("POST /api/auth/logout")).toBe(0);
    expect(meCalls()).toBe(2);

    await fireEvent.press(screen.getByTestId("venue-lost-dismiss"));
    await waitFor(() => expect(screen.queryByTestId("venue-lost-notice")).toBeNull());
  });

  it("returns to the venue picker, without the lost venue, when several are left", async () => {
    await launch(threeVenues, withoutLiria);
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });

    expect(await screen.findByTestId("venue-picker")).toBeTruthy();
    expect(screen.getByTestId("venue-lost-notice")).toBeTruthy();
    expect(screen.queryByTestId(`venue-${LIRIA.venueId}`)).toBeNull();
    expect(screen.getByTestId(`venue-${BAR.venueId}`)).toBeTruthy();
    expect(screen.getByTestId(`venue-${THIRD.venueId}`)).toBeTruthy();
    expect(mockSecure.get(TOKEN_KEY)).toBe("tok");

    await fireEvent.press(screen.getByTestId(`venue-${BAR.venueId}`));
    expect(await screen.findByTestId("area-Terasa")).toBeTruthy();
    expect(screen.queryByTestId("venue-lost-notice")).toBeNull();
  });

  it("does the same when a request on the current venue is answered 403", async () => {
    await launch(both, onlyBar, false);
    harness.backend.on(`GET ${V}/tasks`, { status: 403, body: { error: "forbidden" } });
    // Connecting reloads the tasks, and that call finds the venue closed to this user.
    await FakeSocket.last.accept();

    expect(await screen.findByTestId("area-Terasa")).toBeTruthy();
    expect(screen.getByText("Nuk ke më qasje në Kafe Liria.")).toBeTruthy();
    expect(mockSecure.get(TOKEN_KEY)).toBe("tok");
  });

  it("shows the empty state, not the sign-in, when no venue is left", async () => {
    await launch(both, me("owner", []));
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });
    expect(await screen.findByTestId("no-venue")).toBeTruthy();
    expect(screen.getByTestId("venue-lost-notice")).toBeTruthy();
    expect(mockSecure.get(TOKEN_KEY)).toBe("tok");
  });

  it("changes nothing for a 403 when the venue is still a membership (one action was refused)", async () => {
    await launch(both, both, false);
    harness.backend.on(`GET ${V}/tasks`, { status: 403, body: { error: "forbidden" } });
    await FakeSocket.last.accept();
    await waitFor(() => expect(meCalls()).toBe(2));
    expect(screen.getByTestId("area-Salla")).toBeTruthy();
    expect(screen.queryByTestId("venue-lost-notice")).toBeNull();
    expect(screen.queryByTestId("sign-in")).toBeNull();
  });
});

describe("a socket end that arrives during a 403 check", () => {
  /** A 403 on the tasks reload starts a `/api/me` check that stays in flight until `release()`. */
  async function inFlightCheck(answer: Me) {
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await launch(both, { status: 200, body: answer, hold }, false);
    harness.backend.on(`GET ${V}/tasks`, { status: 403, body: { error: "forbidden" } });
    await FakeSocket.last.accept();
    await waitFor(() => expect(meCalls()).toBe(2));
    return release;
  }

  it("is not dropped: the venue is still a membership, so the session ends", async () => {
    const release = await inFlightCheck(both);
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });
    expect(screen.queryByTestId("sign-in-notice")).toBeNull(); // nothing decided before the answer
    await act(async () => release());
    expect(await screen.findByTestId("sign-in-notice")).toBeTruthy();
    expect(mockSecure.has(TOKEN_KEY)).toBe(false);
    expect(meCalls()).toBe(2); // the one check settled both, no second request
  });

  it("is not dropped: the venue is gone, so the user moves on and stays signed in", async () => {
    const release = await inFlightCheck(onlyBar);
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });
    await act(async () => release());
    expect(await screen.findByTestId("area-Terasa")).toBeTruthy();
    expect(screen.getByTestId("venue-lost-notice")).toBeTruthy();
    expect(screen.queryByTestId("sign-in")).toBeNull();
    expect(mockSecure.get(TOKEN_KEY)).toBe("tok");
  });
});

describe("a socket end for a venue other than the one being checked", () => {
  /** The 403 check of Liria is in flight; the owner then switches to Bar, whose socket is ended by the server. */
  async function switchToBarThenEndItsFeed(answer: Me) {
    const alert = spyOnAlert();
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await launch(both, { status: 200, body: answer, hold }, false);
    harness.backend.on(`GET ${V}/tasks`, { status: 403, body: { error: "forbidden" } });
    await FakeSocket.last.accept();
    await waitFor(() => expect(meCalls()).toBe(2));

    await fireEvent.press(screen.getAllByTestId("account-button")[0]!);
    await confirmDialog(alert, "Ndrysho vendin");
    await fireEvent.press(await screen.findByTestId(`venue-${BAR.venueId}`));
    await screen.findByTestId("area-Terasa");
    await FakeSocket.last.accept();
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });
    expect(screen.queryByTestId("sign-in-notice")).toBeNull(); // nothing decided while the check runs
    return release;
  }

  it("is checked again once the running check is done: Bar is still a membership, so the session ends", async () => {
    const release = await switchToBarThenEndItsFeed(onlyBar);
    await act(async () => release());
    expect(await screen.findByTestId("sign-in-notice")).toBeTruthy();
    expect(mockSecure.has(TOKEN_KEY)).toBe(false);
    expect(meCalls()).toBe(3); // restore, the check of Liria, and the check of Bar
  });

  it("is checked again once the running check is done: Bar is gone too, so the user is told", async () => {
    const release = await switchToBarThenEndItsFeed(me("owner", []));
    await act(async () => release());
    expect(await screen.findByTestId("no-venue")).toBeTruthy();
    expect(screen.getByText("Nuk ke më qasje në Bar Diellit.")).toBeTruthy();
    expect(mockSecure.get(TOKEN_KEY)).toBe("tok");
    expect(meCalls()).toBe(3);
  });
});

describe("a socket end around a change of session during a 403 check", () => {
  async function heldCheck() {
    const alert = spyOnAlert();
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await launch(both, { status: 200, body: both, hold }, false);
    harness.backend.on(`GET ${V}/tasks`, { status: 403, body: { error: "forbidden" } });
    await FakeSocket.last.accept();
    await waitFor(() => expect(meCalls()).toBe(2));
    await fireEvent.press(screen.getAllByTestId("account-button")[0]!);
    await confirmDialog(alert, "Dil");
    await screen.findByTestId("sign-in");
    return release;
  }

  it("is checked again when the check gave up because the user signed in again with another token", async () => {
    const release = await heldCheck();
    harness.backend.on("POST /api/auth/owner", {
      status: 200,
      body: login(me("owner", [membership(LIRIA, "owner")]), "tok2"),
    });
    harness.backend.on(`GET ${V}/tasks`, { status: 200, body: [] });
    await fireEvent.changeText(screen.getByTestId("input-email"), "drita@kafeliria.test");
    await fireEvent.changeText(screen.getByTestId("input-password"), "liria-owner-dev");
    await fireEvent.press(screen.getByTestId("sign-in-submit"));
    await screen.findByTestId("area-Salla");
    await FakeSocket.last.accept();
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });

    await act(async () => release()); // the old check finds its token gone and gives up
    expect(await screen.findByTestId("sign-in-notice")).toBeTruthy(); // the new session's socket end was not lost
    expect(meCalls()).toBe(3);
  });

  it("does nothing after a sign-out", async () => {
    const release = await heldCheck();
    await act(async () => release());
    await act(async () => {});
    expect(screen.getByTestId("sign-in")).toBeTruthy();
    expect(screen.queryByTestId("sign-in-notice")).toBeNull();
    expect(meCalls()).toBe(2);
  });
});

describe("a session that is really over still signs out", () => {
  it("signs out when the socket ends and /api/me answers 401", async () => {
    await launch(both, { status: 401, body: { error: "unauthorized" } });
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });
    expect(await screen.findByTestId("sign-in-notice")).toBeTruthy();
    expect(mockSecure.has(TOKEN_KEY)).toBe(false);
  });

  it("signs out when the socket ends and /api/me cannot confirm the session", async () => {
    await launch(both, { status: 0, network: true });
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });
    expect(await screen.findByTestId("sign-in-notice")).toBeTruthy();
    expect(mockSecure.has(TOKEN_KEY)).toBe(false);
  });

  it("signs out when the socket ends although the venue is still a membership (nothing explains it)", async () => {
    await launch(both, both);
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });
    expect(await screen.findByTestId("sign-in-notice")).toBeTruthy();
  });

  it("signs a staff session out at once, without asking /api/me (it has one venue)", async () => {
    mockSecure.set(TOKEN_KEY, "tok");
    harness.backend.on("GET /api/me", { status: 200, body: me("staff", [membership(LIRIA, "waiter")]) });
    await renderRouter(routes, { initialUrl: "/" });
    await waitFor(() => expect(screen.queryByTestId("inbox-list") ?? screen.queryByTestId("inbox-empty")).toBeTruthy());
    await FakeSocket.last.accept();
    await FakeSocket.last.receive({ type: "auth.ended", reason: "revoked" });
    expect(await screen.findByTestId("sign-in-notice")).toBeTruthy();
    expect(meCalls()).toBe(1);
    expect(STAFF_ID).toBeTruthy();
  });
});
