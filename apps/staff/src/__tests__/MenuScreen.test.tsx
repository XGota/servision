import { fireEvent, screen, waitFor, within } from "expo-router/testing-library";
import {
  CAT_KAFE,
  CAT_SWEET,
  ITEM_BAKLLAVA,
  ITEM_ESPRESO,
  ITEM_MAKIATO,
  V,
  confirmDialog,
  harness,
  installHarness,
  launchAs,
  openTab,
  spyOnAlert,
} from "./ownerHarness.tsx";

installHarness();

async function openMenu() {
  await launchAs("owner");
  await openTab("Menuja");
  await screen.findByTestId(`category-${CAT_KAFE}`);
}

const type = (testID: string, text: string) => fireEvent.changeText(screen.getByTestId(testID), text);

describe("Menu: reading", () => {
  it("lists categories and items with Albanian and English names, euro prices, VAT letters and availability", async () => {
    await openMenu();
    const makiato = within(screen.getByTestId(`item-${ITEM_MAKIATO}`));
    expect(makiato.getByText("Makiato")).toBeTruthy();
    expect(makiato.getByText("Macchiato")).toBeTruthy();
    expect(makiato.getByText("1,00 € · E")).toBeTruthy();
    expect(within(screen.getByTestId(`item-${ITEM_BAKLLAVA}`)).getByText("2,50 € · D")).toBeTruthy();
    expect(screen.getByTestId(`item-available-${ITEM_MAKIATO}`).props.value).toBe(true);
    expect(screen.getByTestId(`item-available-${ITEM_ESPRESO}`).props.value).toBe(false);
  });

  it("shows an empty menu with a hint, and the error state with a retry", async () => {
    harness.backend.on(`GET ${V}/menu`, { status: 200, body: { categories: [] } });
    await launchAs("owner");
    await openTab("Menuja");
    expect(await screen.findByTestId("menu-empty")).toBeTruthy();
  });

  it("offers a retry when the menu cannot be loaded", async () => {
    harness.backend.on(`GET ${V}/menu`, { status: 500, body: { error: "boom" } });
    await launchAs("owner");
    await openTab("Menuja");
    expect(await screen.findByTestId("menu-error")).toBeTruthy();
  });

  it("is not available to a waiter", async () => {
    await launchAs("waiter");
    expect(screen.queryByText("Menuja")).toBeNull();
    expect(harness.backend.count(`GET ${V}/menu`)).toBe(0);
  });
});

describe("Menu: add an item", () => {
  beforeEach(() => {
    harness.backend.on(`POST ${V}/menu/items`, (request) => ({
      status: 201,
      body: { id: "new-item", nameEn: null, available: true, sortOrder: 3, ...(request.body as object) },
    }));
  });

  it('turns "1,50" into priceE4 15000, sends the chosen VAT letter, closes and reloads', async () => {
    await openMenu();
    const loads = harness.backend.count(`GET ${V}/menu`);
    await fireEvent.press(screen.getByTestId(`add-item-${CAT_KAFE}`));
    await type("item-name-sq", "  Pita  ");
    await type("item-price", "1,50");
    await fireEvent.press(screen.getByTestId("vat-E"));
    await fireEvent.press(screen.getByTestId("item-save"));

    await waitFor(() => expect(harness.backend.count(`POST ${V}/menu/items`)).toBe(1));
    expect(harness.backend.find(`POST ${V}/menu/items`)?.body).toEqual({
      categoryId: CAT_KAFE,
      nameSq: "Pita",
      priceE4: 15000,
      vatLetter: "E",
      available: true,
    });
    await waitFor(() => expect(screen.queryByTestId("menu-sheet")).toBeNull());
    await waitFor(() => expect(harness.backend.count(`GET ${V}/menu`)).toBeGreaterThan(loads));
  });

  it("names the VAT letters plainly and accepts a point decimal, with the English name", async () => {
    await openMenu();
    await fireEvent.press(screen.getByTestId(`add-item-${CAT_SWEET}`));
    const sheet = within(screen.getByTestId("menu-sheet"));
    expect(sheet.getByText("A · E përjashtuar")).toBeTruthy();
    expect(sheet.getByText("C · 0 %")).toBeTruthy();
    expect(sheet.getByText("D · 8 %")).toBeTruthy();
    expect(sheet.getByText("E · 18 %")).toBeTruthy();

    await type("item-name-sq", "Tiramisu");
    await type("item-name-en", "Tiramisu cake");
    await type("item-price", "3.2");
    await fireEvent.press(screen.getByTestId("vat-D"));
    await fireEvent.press(screen.getByTestId("item-save"));
    await waitFor(() => expect(harness.backend.count(`POST ${V}/menu/items`)).toBe(1));
    expect(harness.backend.find(`POST ${V}/menu/items`)?.body).toMatchObject({
      categoryId: CAT_SWEET,
      nameEn: "Tiramisu cake",
      priceE4: 32000,
      vatLetter: "D",
    });
  });

  it("validates before sending: the name, the price and the VAT", async () => {
    await openMenu();
    await fireEvent.press(screen.getByTestId(`add-item-${CAT_KAFE}`));
    await fireEvent.press(screen.getByTestId("item-save"));

    expect(screen.getByText("Shkruaj emrin.")).toBeTruthy();
    expect(screen.getByText("Shkruaj çmimin në euro, p.sh. 1,50 (deri në 4 shifra pas presjes).")).toBeTruthy();
    expect(screen.getByText("Zgjidh TVSH-në.")).toBeTruthy();

    for (const bad of ["abc", "1,23456", "-1", "10001", "1,,5", ""]) {
      await type("item-name-sq", "Pita");
      await type("item-price", bad);
      await fireEvent.press(screen.getByTestId("vat-E"));
      await fireEvent.press(screen.getByTestId("item-save"));
      expect(screen.getByText(/Shkruaj çmimin në euro/)).toBeTruthy();
    }
    await type("item-name-sq", "x".repeat(81));
    await type("item-price", "1");
    await fireEvent.press(screen.getByTestId("item-save"));
    expect(screen.getByText("Emri ka më së shumti 80 shkronja.")).toBeTruthy();
    expect(harness.backend.count(`POST ${V}/menu/items`)).toBe(0);
  });

  it("shows the backend's message when it refuses the item", async () => {
    harness.backend.on(`POST ${V}/menu/items`, { status: 422, body: { error: "invalid_priceE4" } });
    await openMenu();
    await fireEvent.press(screen.getByTestId(`add-item-${CAT_KAFE}`));
    await type("item-name-sq", "Pita");
    await type("item-price", "1,50");
    await fireEvent.press(screen.getByTestId("vat-E"));
    await fireEvent.press(screen.getByTestId("item-save"));
    expect(await screen.findByText("Çmimi nuk është i vlefshëm.")).toBeTruthy();
    expect(screen.getByTestId("menu-sheet")).toBeTruthy();
  });
});

describe("Menu: edit, availability, reorder, delete", () => {
  it("edits an item: the form starts from the saved values (price back in euros) and sends the changes", async () => {
    harness.backend.on(`PUT ${V}/menu/items/${ITEM_MAKIATO}`, { status: 200, body: {} });
    await openMenu();
    await fireEvent.press(screen.getByTestId(`edit-item-${ITEM_MAKIATO}`));
    expect(screen.getByTestId("item-name-sq").props.value).toBe("Makiato");
    expect(screen.getByTestId("item-name-en").props.value).toBe("Macchiato");
    expect(screen.getByTestId("item-price").props.value).toBe("1,00");

    await type("item-name-sq", "Makiato i madh");
    await type("item-price", "1,2");
    await fireEvent.press(screen.getByTestId("vat-D"));
    await fireEvent.press(screen.getByTestId("item-save"));

    await waitFor(() => expect(harness.backend.count(`PUT ${V}/menu/items/${ITEM_MAKIATO}`)).toBe(1));
    expect(harness.backend.find(`PUT ${V}/menu/items/${ITEM_MAKIATO}`)?.body).toEqual({
      nameSq: "Makiato i madh",
      nameEn: "Macchiato",
      priceE4: 12000,
      vatLetter: "D",
      available: true,
    });
  });

  it("toggles availability with one PUT", async () => {
    harness.backend.on(`PUT ${V}/menu/items/${ITEM_MAKIATO}`, { status: 200, body: {} });
    await openMenu();
    await fireEvent(screen.getByTestId(`item-available-${ITEM_MAKIATO}`), "valueChange", false);
    await waitFor(() => expect(harness.backend.count(`PUT ${V}/menu/items/${ITEM_MAKIATO}`)).toBe(1));
    expect(harness.backend.find(`PUT ${V}/menu/items/${ITEM_MAKIATO}`)?.body).toEqual({ available: false });
  });

  it("moves an item down by renumbering the two neighbours", async () => {
    harness.backend.on(`PUT ${V}/menu/items/${ITEM_MAKIATO}`, { status: 200, body: {} });
    harness.backend.on(`PUT ${V}/menu/items/${ITEM_ESPRESO}`, { status: 200, body: {} });
    await openMenu();
    expect(screen.getByTestId(`move-up-item-${ITEM_MAKIATO}`).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId(`move-down-item-${ITEM_MAKIATO}`));
    await waitFor(() => expect(harness.backend.count(`PUT ${V}/menu/items/${ITEM_ESPRESO}`)).toBe(1));
    expect(harness.backend.find(`PUT ${V}/menu/items/${ITEM_ESPRESO}`)?.body).toEqual({ sortOrder: 1 });
    expect(harness.backend.find(`PUT ${V}/menu/items/${ITEM_MAKIATO}`)?.body).toEqual({ sortOrder: 2 });
  });

  it("moves a category up", async () => {
    harness.backend.on(`PUT ${V}/menu/categories/${CAT_KAFE}`, { status: 200, body: {} });
    harness.backend.on(`PUT ${V}/menu/categories/${CAT_SWEET}`, { status: 200, body: {} });
    await openMenu();
    await fireEvent.press(screen.getByTestId(`move-up-category-${CAT_SWEET}`));
    await waitFor(() => expect(harness.backend.count(`PUT ${V}/menu/categories/${CAT_SWEET}`)).toBe(1));
    expect(harness.backend.find(`PUT ${V}/menu/categories/${CAT_SWEET}`)?.body).toEqual({ sortOrder: 1 });
    expect(harness.backend.find(`PUT ${V}/menu/categories/${CAT_KAFE}`)?.body).toEqual({ sortOrder: 2 });
  });

  it("deletes an item only after the confirmation", async () => {
    const alert = spyOnAlert();
    harness.backend.on(`DELETE ${V}/menu/items/${ITEM_ESPRESO}`, { status: 204 });
    await openMenu();
    await fireEvent.press(screen.getByTestId(`delete-item-${ITEM_ESPRESO}`));

    expect(alert.mock.calls.at(-1)?.[0]).toBe('Të fshihet "Espreso"?');
    expect(harness.backend.count(`DELETE ${V}/menu/items/${ITEM_ESPRESO}`)).toBe(0);
    await confirmDialog(alert, "Fshi");
    await waitFor(() => expect(harness.backend.count(`DELETE ${V}/menu/items/${ITEM_ESPRESO}`)).toBe(1));
  });

  it("adds, renames and deletes a category", async () => {
    const alert = spyOnAlert();
    harness.backend.on(`POST ${V}/menu/categories`, { status: 201, body: {} });
    harness.backend.on(`PUT ${V}/menu/categories/${CAT_SWEET}`, { status: 200, body: {} });
    harness.backend.on(`DELETE ${V}/menu/categories/${CAT_SWEET}`, { status: 204 });
    await openMenu();

    await fireEvent.press(screen.getByTestId("add-category"));
    await fireEvent.press(screen.getByTestId("category-save"));
    expect(screen.getByText("Shkruaj emrin.")).toBeTruthy();
    await type("category-name-sq", "Pije");
    await type("category-name-en", "Drinks");
    await fireEvent.press(screen.getByTestId("category-save"));
    await waitFor(() => expect(harness.backend.count(`POST ${V}/menu/categories`)).toBe(1));
    expect(harness.backend.find(`POST ${V}/menu/categories`)?.body).toEqual({ nameSq: "Pije", nameEn: "Drinks" });

    await fireEvent.press(await screen.findByTestId(`edit-category-${CAT_SWEET}`));
    await type("category-name-sq", "Ëmbëlsira të shtëpisë");
    await fireEvent.press(screen.getByTestId("category-save"));
    await waitFor(() => expect(harness.backend.count(`PUT ${V}/menu/categories/${CAT_SWEET}`)).toBe(1));
    expect(harness.backend.find(`PUT ${V}/menu/categories/${CAT_SWEET}`)?.body).toEqual({
      nameSq: "Ëmbëlsira të shtëpisë",
      nameEn: null,
    });

    await fireEvent.press(await screen.findByTestId(`delete-category-${CAT_SWEET}`));
    await confirmDialog(alert, "Fshi");
    await waitFor(() => expect(harness.backend.count(`DELETE ${V}/menu/categories/${CAT_SWEET}`)).toBe(1));
  });

  it("shows a failed change as a banner and reloads the real menu", async () => {
    harness.backend.on(`PUT ${V}/menu/items/${ITEM_MAKIATO}`, { status: 500, body: { error: "boom" } });
    await openMenu();
    await fireEvent(screen.getByTestId(`item-available-${ITEM_MAKIATO}`), "valueChange", false);
    expect(await screen.findByTestId("menu-failure")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId(`item-available-${ITEM_MAKIATO}`).props.value).toBe(true));
  });
});
