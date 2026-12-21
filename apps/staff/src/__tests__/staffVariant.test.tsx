// The harness registers the mocks of the icon font and secure store, so it is imported before the app.
import { harness, installHarness, launchAs, routes } from "./ownerHarness.tsx";
import { renderRouter, screen, testRouter } from "expo-router/testing-library";
import IncidentsRoute from "../app/incidents.tsx";
import NewVenueRoute from "../app/new-venue.tsx";
import StationsRoute from "../app/stations.tsx";
import VenueDetailRoute from "../app/venues/[id].tsx";
import VenuesLayout from "../app/venues/_layout.tsx";
import VenuesRoute from "../app/venues/index.tsx";
import { ops } from "../i18n/ops.ts";

// No expo-constants mock: the default build is the staff app, and the Ops files in the same app stay out of it.
installHarness();

const withOps = {
  ...routes,
  incidents: IncidentsRoute,
  "new-venue": NewVenueRoute,
  stations: StationsRoute,
  "venues/_layout": VenuesLayout,
  "venues/index": VenuesRoute,
  "venues/[id]": VenueDetailRoute,
};

describe("the staff variant with the Ops files present", () => {
  it("signs in with owner and staff modes and no code field", async () => {
    harness.backend.on("GET /api/me", { status: 401, body: { error: "unauthorized" } });
    await renderRouter(withOps, { initialUrl: "/" });
    expect(await screen.findByTestId("mode-owner")).toBeTruthy();
    expect(screen.getByTestId("mode-staff")).toBeTruthy();
    expect(screen.queryByTestId("input-totp")).toBeNull();
  });

  it("shows an owner no Ops tab, and an Ops route opens nothing", async () => {
    await launchAs("owner");
    for (const label of [ops.tabs.incidents, ops.tabs.venues, ops.tabs.newVenue, ops.tabs.stations]) {
      expect(screen.queryByText(label)).toBeNull();
    }
    await testRouter.navigate("/incidents");
    expect(screen.queryByTestId("incidents-pulse")).toBeNull();
    expect(screen.queryByTestId("incidents-loading")).toBeNull();
    expect(harness.backend.count("GET /api/admin/incidents")).toBe(0);
  });
});
