import { fireEvent, screen, waitFor, within } from "expo-router/testing-library";
import { STAFF_ID } from "./support.tsx";
import {
  MANAGER_ID,
  OWNER_ID,
  T1_ID,
  T5_ID,
  V,
  confirmDialog,
  harness,
  installHarness,
  launchAs,
  openTab,
  sections,
  spyOnAlert,
  type Who,
} from "./ownerHarness.tsx";

installHarness();

const SECTION_ID = sections[0]!.id;

async function openStaff(who: Who = "owner") {
  await launchAs(who);
  await openTab("Stafi");
  await screen.findByTestId(`member-${STAFF_ID}`);
}

const type = (testID: string, text: string) => fireEvent.changeText(screen.getByTestId(testID), text);

describe("Staff: members", () => {
  it("lists the members with their role and state; the owner row has nothing to press", async () => {
    harness.backend.on(`GET ${V}/staff`, {
      status: 200,
      body: [
        { userId: OWNER_ID, displayName: "Drita", email: "d@x.test", phone: null, role: "owner", hasPin: false, disabled: false, createdAt: "2026-01-01T00:00:00Z" },
        { userId: STAFF_ID, displayName: "Arta", email: null, phone: null, role: "waiter", hasPin: true, disabled: false, createdAt: "2026-01-01T00:00:00Z" },
        { userId: "w2", displayName: "Dren", email: null, phone: null, role: "waiter", hasPin: true, disabled: true, createdAt: "2026-01-01T00:00:00Z" },
      ],
    });
    await openStaff();
    expect(within(screen.getByTestId(`member-${OWNER_ID}`)).getByText("Pronar")).toBeTruthy();
    expect(within(screen.getByTestId(`member-${STAFF_ID}`)).getByText("Kamarier")).toBeTruthy();
    expect(within(screen.getByTestId("member-w2")).getByText("Kamarier · Çaktivizuar")).toBeTruthy();
    expect(screen.queryByTestId(`disable-${OWNER_ID}`)).toBeNull();
    expect(screen.queryByTestId("disable-w2")).toBeNull();
    expect(screen.getByTestId(`disable-${STAFF_ID}`)).toBeTruthy();
  });

  it("adds a waiter with a name and a PIN", async () => {
    harness.backend.on(`POST ${V}/staff`, { status: 201, body: {} });
    await openStaff();
    const loads = harness.backend.count(`GET ${V}/staff`);
    await fireEvent.press(screen.getByTestId("add-member"));
    await type("member-name", "  Dren  ");
    await type("member-pin", "2468");
    await fireEvent.press(screen.getByTestId("member-save"));

    await waitFor(() => expect(harness.backend.count(`POST ${V}/staff`)).toBe(1));
    expect(harness.backend.find(`POST ${V}/staff`)?.body).toEqual({ displayName: "Dren", role: "waiter", pin: "2468" });
    await waitFor(() => expect(screen.queryByTestId("staff-sheet")).toBeNull());
    await waitFor(() => expect(harness.backend.count(`GET ${V}/staff`)).toBeGreaterThan(loads));
  });

  it("says a PIN is taken on 409 pin_in_use and keeps the form", async () => {
    harness.backend.on(`POST ${V}/staff`, { status: 409, body: { error: "pin_in_use" } });
    await openStaff();
    await fireEvent.press(screen.getByTestId("add-member"));
    await type("member-name", "Dren");
    await type("member-pin", "1234");
    await fireEvent.press(screen.getByTestId("member-save"));

    expect(await screen.findByText("Ky PIN e përdor një anëtar tjetër. Zgjidh një PIN tjetër.")).toBeTruthy();
    expect(screen.getByTestId("staff-sheet")).toBeTruthy();
    expect(screen.getByTestId("member-pin").props.value).toBe("1234");
  });

  it("checks the name and the PIN (4 to 6 digits only) before sending", async () => {
    await openStaff();
    await fireEvent.press(screen.getByTestId("add-member"));
    await fireEvent.press(screen.getByTestId("member-save"));
    expect(screen.getByText("Shkruaj emrin.")).toBeTruthy();
    expect(screen.getByText("PIN-i duhet të ketë 4 deri në 6 shifra.")).toBeTruthy();

    await type("member-name", "Dren");
    await type("member-pin", "12a4-5");
    expect(screen.getByTestId("member-pin").props.value).toBe("1245");
    await type("member-pin", "123");
    await fireEvent.press(screen.getByTestId("member-save"));
    expect(screen.getByText("PIN-i duhet të ketë 4 deri në 6 shifra.")).toBeTruthy();
    await type("member-pin", "1234567");
    expect(screen.getByTestId("member-pin").props.value).toBe("123456");
    expect(harness.backend.count(`POST ${V}/staff`)).toBe(0);
  });

  it("lets the owner add a manager", async () => {
    harness.backend.on(`POST ${V}/staff`, { status: 201, body: {} });
    await openStaff();
    await fireEvent.press(screen.getByTestId("add-member"));
    await type("member-name", "Flutura");
    await fireEvent.press(screen.getByTestId("role-manager"));
    await type("member-pin", "9753");
    await fireEvent.press(screen.getByTestId("member-save"));
    await waitFor(() => expect(harness.backend.count(`POST ${V}/staff`)).toBe(1));
    expect(harness.backend.find(`POST ${V}/staff`)?.body).toEqual({ displayName: "Flutura", role: "manager", pin: "9753" });
  });

  it("resets a PIN", async () => {
    harness.backend.on(`PUT ${V}/staff/${STAFF_ID}/pin`, { status: 200, body: {} });
    await openStaff();
    await fireEvent.press(screen.getByTestId(`reset-pin-${STAFF_ID}`));
    expect(screen.getByText("PIN i ri për Arta")).toBeTruthy();
    await type("pin-input", "12");
    await fireEvent.press(screen.getByTestId("pin-save"));
    expect(harness.backend.count(`PUT ${V}/staff/${STAFF_ID}/pin`)).toBe(0);
    await type("pin-input", "864200");
    await fireEvent.press(screen.getByTestId("pin-save"));
    await waitFor(() => expect(harness.backend.count(`PUT ${V}/staff/${STAFF_ID}/pin`)).toBe(1));
    expect(harness.backend.find(`PUT ${V}/staff/${STAFF_ID}/pin`)?.body).toEqual({ pin: "864200" });
  });

  it("disables a member only after the confirmation", async () => {
    const alert = spyOnAlert();
    harness.backend.on(`POST ${V}/staff/${STAFF_ID}/disable`, { status: 200, body: {} });
    await openStaff();
    await fireEvent.press(screen.getByTestId(`disable-${STAFF_ID}`));
    expect(alert.mock.calls.at(-1)?.[0]).toBe("Të çaktivizohet Arta?");
    expect(harness.backend.count(`POST ${V}/staff/${STAFF_ID}/disable`)).toBe(0);
    await confirmDialog(alert, "Çaktivizo");
    await waitFor(() => expect(harness.backend.count(`POST ${V}/staff/${STAFF_ID}/disable`)).toBe(1));
  });
});

describe("Staff: what a manager may do", () => {
  it("can manage waiters but not managers, and cannot add a manager", async () => {
    await openStaff("manager");

    expect(screen.getByTestId(`disable-${STAFF_ID}`)).toBeTruthy();
    expect(screen.getByTestId(`reset-pin-${STAFF_ID}`)).toBeTruthy();
    // Besa is a manager (the signed-in user too): the owner's to change.
    expect(screen.queryByTestId(`disable-${MANAGER_ID}`)).toBeNull();
    expect(screen.queryByTestId(`reset-pin-${MANAGER_ID}`)).toBeNull();
    expect(screen.getByTestId(`owner-only-${MANAGER_ID}`)).toBeTruthy();
    expect(screen.queryByTestId(`disable-${OWNER_ID}`)).toBeNull();

    await fireEvent.press(screen.getByTestId("add-member"));
    expect(screen.queryByTestId("role-manager")).toBeNull();
    harness.backend.on(`POST ${V}/staff`, { status: 201, body: {} });
    await type("member-name", "Dren");
    await type("member-pin", "2468");
    await fireEvent.press(screen.getByTestId("member-save"));
    await waitFor(() => expect(harness.backend.count(`POST ${V}/staff`)).toBe(1));
    expect(harness.backend.find(`POST ${V}/staff`)?.body).toMatchObject({ role: "waiter" });
  });

  it("is not available to a waiter", async () => {
    await launchAs("waiter");
    expect(screen.queryByText("Stafi")).toBeNull();
    expect(harness.backend.count(`GET ${V}/staff`)).toBe(0);
  });
});

describe("Staff: sections", () => {
  async function openSections(who: Who = "owner") {
    await openStaff(who);
    await fireEvent.press(screen.getByTestId("tab-sections"));
    await screen.findByTestId(`section-${SECTION_ID}`);
  }

  it("lists sections with the waiter and the number of tables", async () => {
    await openSections();
    expect(within(screen.getByTestId(`section-${SECTION_ID}`)).getByText("Arta · 1 tavolinë")).toBeTruthy();
  });

  it("creates a section with a waiter and tables", async () => {
    harness.backend.on(`POST ${V}/sections`, { status: 201, body: {} });
    await openSections();
    await fireEvent.press(screen.getByTestId("add-section"));
    await type("section-name", "Terasa");
    await fireEvent.press(screen.getByTestId(`section-waiter-${STAFF_ID}`));
    await fireEvent.press(screen.getByTestId(`section-table-${T1_ID}`));
    await fireEvent.press(screen.getByTestId(`section-table-${T5_ID}`));
    await fireEvent.press(screen.getByTestId(`section-table-${T1_ID}`));
    await fireEvent.press(screen.getByTestId("section-save"));

    await waitFor(() => expect(harness.backend.count(`POST ${V}/sections`)).toBe(1));
    expect(harness.backend.find(`POST ${V}/sections`)?.body).toEqual({ name: "Terasa", userId: STAFF_ID, tableIds: [T5_ID] });
  });

  it("renames a section and reassigns it; says when the name is taken", async () => {
    await openSections();
    await fireEvent.press(screen.getByTestId(`edit-section-${SECTION_ID}`));
    expect(screen.getByTestId("section-name").props.value).toBe("Salla");
    await type("section-name", "Brenda");
    await fireEvent.press(screen.getByTestId("section-waiter-none"));
    harness.backend.on(`PUT ${V}/sections/${SECTION_ID}`, { status: 409, body: { error: "section_exists" } });
    await fireEvent.press(screen.getByTestId("section-save"));
    expect(await screen.findByText("Ekziston një zonë me këtë emër.")).toBeTruthy();

    harness.backend.on(`PUT ${V}/sections/${SECTION_ID}`, { status: 200, body: {} });
    await fireEvent.press(screen.getByTestId("section-save"));
    await waitFor(() => expect(screen.queryByTestId("staff-sheet")).toBeNull());
    expect(harness.backend.requests.filter((r) => r.method === "PUT" && r.path.endsWith(SECTION_ID)).at(-1)?.body).toEqual({
      name: "Brenda",
      userId: null,
      tableIds: [T1_ID],
    });
  });

  it("deletes a section after the confirmation", async () => {
    const alert = spyOnAlert();
    harness.backend.on(`DELETE ${V}/sections/${SECTION_ID}`, { status: 204 });
    await openSections("manager");
    await fireEvent.press(screen.getByTestId(`edit-section-${SECTION_ID}`));
    await fireEvent.press(screen.getByTestId("section-delete"));
    expect(alert.mock.calls.at(-1)?.[0]).toBe('Të fshihet zona "Salla"?');
    expect(harness.backend.count(`DELETE ${V}/sections/${SECTION_ID}`)).toBe(0);
    await confirmDialog(alert, "Fshi");
    await waitFor(() => expect(harness.backend.count(`DELETE ${V}/sections/${SECTION_ID}`)).toBe(1));
  });
});
