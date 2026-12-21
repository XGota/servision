import { ApiError, type GuestActionReceipt, type GuestOrderReceipt, type GuestResult, type GuestView, type Task } from "@servision/api-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import { App } from "./App.tsx";
import { type GuestClient, GuestPage } from "./GuestPage.tsx";

const MAKIATO = "00000000-0000-4000-8000-000000000401";
const UJE = "00000000-0000-4000-8000-000000000404";
const KEK = "00000000-0000-4000-8000-000000000405";

const view: GuestView = {
  venue: { id: "v1", name: "Kafe Liria", currency: "EUR" },
  table: { id: "t4", name: "T4" },
  menu: [
    {
      id: "c1",
      name: "Kafe",
      items: [
        { id: MAKIATO, name: "Makiato", priceE4: 10000, vatLetter: "E" },
        { id: KEK, name: "Espreso", priceE4: 15000, vatLetter: "E" },
      ],
    },
    { id: "c2", name: "Pije", items: [{ id: UJE, name: "Ujë", priceE4: 6000, vatLetter: "E" }] },
  ],
};

const task = { id: "task1" } as Task;
const orderReceipt: GuestOrderReceipt = { orderId: "o1", tabId: "tab1", totalE4: 35000, task, tableState: "ordered" };
const actionReceipt: GuestActionReceipt = { task, tableState: "seated" };

function mockClient(overrides: Partial<GuestClient> = {}): GuestClient {
  return {
    guestView: vi.fn(async () => view),
    guestOrder: vi.fn(async (): Promise<GuestResult<GuestOrderReceipt>> => ({ ok: true, value: orderReceipt })),
    guestCall: vi.fn(async (): Promise<GuestResult<GuestActionReceipt>> => ({ ok: true, value: actionReceipt })),
    guestBill: vi.fn(async (): Promise<GuestResult<GuestActionReceipt>> => ({ ok: true, value: actionReceipt })),
    ...overrides,
  };
}

function renderPage(client: GuestClient, token = "liria-t4") {
  return render(<GuestPage client={client} token={token} lang="sq" onToggleLang={() => {}} />);
}

const add = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Shto një ${name}` }));
const total = () => screen.getByTestId("total").textContent;

describe("menu", () => {
  it("renders venue, table and the menu by category with euro prices", async () => {
    const client = mockClient();
    renderPage(client);
    expect(await screen.findByRole("heading", { level: 1, name: "Kafe Liria" })).toBeTruthy();
    expect(client.guestView).toHaveBeenCalledWith("liria-t4");
    expect(screen.getByText("T4")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Kafe" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Pije" })).toBeTruthy();
    expect(screen.getByText("Makiato")).toBeTruthy();
    expect(screen.getByText("1,00 €")).toBeTruthy();
    expect(screen.getByText("1,50 €")).toBeTruthy();
    expect(screen.getByText("0,60 €")).toBeTruthy();
    expect(total()).toBe("0,00 €");
    expect((screen.getByRole("button", { name: "Dërgo porosinë" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the not-found state for an unknown table token", async () => {
    const client = mockClient({
      guestView: vi.fn(async () => {
        throw new ApiError("not_found", 404, "table_not_found");
      }),
    });
    renderPage(client, "nope");
    expect(await screen.findByRole("heading", { name: "Tavolina nuk u gjet" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Dërgo porosinë" })).toBeNull();
  });

  it("shows a network state with a retry that reloads the menu", async () => {
    const guestView = vi
      .fn<GuestClient["guestView"]>()
      .mockRejectedValueOnce(new ApiError("network", null, "Failed to fetch"))
      .mockResolvedValue(view);
    renderPage(mockClient({ guestView }));
    expect(await screen.findByRole("heading", { name: "Nuk ka lidhje" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Provo përsëri" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Kafe Liria" })).toBeTruthy();
    expect(guestView).toHaveBeenCalledTimes(2);
  });
});

describe("ordering", () => {
  it("updates the total with the steppers", async () => {
    renderPage(mockClient());
    await screen.findByText("Makiato");
    add("Makiato");
    add("Makiato");
    add("Espreso");
    expect(total()).toBe("3,50 €");
    fireEvent.click(screen.getByRole("button", { name: "Hiq një Makiato" }));
    expect(total()).toBe("2,50 €");
    expect(screen.getByRole("group", { name: "Makiato, sasia 1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hiq një Makiato" }));
    expect(screen.queryByRole("button", { name: "Hiq një Makiato" })).toBeNull();
    expect(total()).toBe("1,50 €");
  });

  it("sends the chosen lines to the client and shows the confirmation", async () => {
    const client = mockClient();
    renderPage(client);
    await screen.findByText("Makiato");
    add("Makiato");
    add("Makiato");
    add("Ujë");
    fireEvent.click(screen.getByRole("button", { name: "Dërgo porosinë" }));
    expect(await screen.findByRole("heading", { name: "Porosia u dërgua" })).toBeTruthy();
    expect(client.guestOrder).toHaveBeenCalledWith(
      "liria-t4",
      [
        { menuItemId: MAKIATO, quantity: 2 },
        { menuItemId: UJE, quantity: 1 },
      ],
      { idempotencyKey: expect.any(String) },
    );
    expect(screen.getByText("3,50 €")).toBeTruthy(); // the server's totalE4

    fireEvent.click(screen.getByRole("button", { name: "Porosit edhe diçka" }));
    expect(await screen.findByText("Makiato")).toBeTruthy();
    expect(total()).toBe("0,00 €"); // the cart was cleared
  });

  it("shows the wait on a 429 and disables the actions", async () => {
    const client = mockClient({
      guestOrder: vi.fn(async () => ({ ok: false, reason: "rate_limited", retryAfterSeconds: 42 }) as const),
    });
    renderPage(client);
    await screen.findByText("Makiato");
    add("Makiato");
    fireEvent.click(screen.getByRole("button", { name: "Dërgo porosinë" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Shumë kërkesa. Provo përsëri pas 42 s.");
    expect((screen.getByRole("button", { name: "Dërgo porosinë" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Thirr kamarierin" }) as HTMLButtonElement).disabled).toBe(true);
    expect(total()).toBe("1,00 €"); // the cart is kept
  });

  it("asks for the staff on too_many_visits, with no wait and the cart kept", async () => {
    const client = mockClient({
      guestCall: vi.fn(async () => ({ ok: false, reason: "too_many_visits" }) as const),
    });
    renderPage(client);
    await screen.findByText("Makiato");
    fireEvent.click(screen.getByRole("button", { name: "Thirr kamarierin" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Kërko ndihmë nga kamarieri");
    expect((screen.getByRole("button", { name: "Thirr kamarierin" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(["network", "server"] as const)(
    "keeps the cart and does not claim the order was not sent on %s failure",
    async (reason) => {
      const client = mockClient({ guestOrder: vi.fn(async () => ({ ok: false, reason }) as const) });
      renderPage(client);
      await screen.findByText("Makiato");
      add("Makiato");
      fireEvent.click(screen.getByRole("button", { name: "Dërgo porosinë" }));
      const text = (await screen.findByRole("alert")).textContent ?? "";
      expect(text).toContain("Porosia mund të mos jetë dërguar. Pyet kamarierin para se ta dërgosh përsëri.");
      expect(text).not.toContain("Nuk u dërgua");
      expect(total()).toBe("1,00 €");
    },
  );

  it("keeps items added while the order is being sent", async () => {
    let resolve!: (r: GuestResult<GuestOrderReceipt>) => void;
    const pending = new Promise<GuestResult<GuestOrderReceipt>>((r) => {
      resolve = r;
    });
    const client = mockClient({ guestOrder: vi.fn(() => pending) });
    renderPage(client);
    await screen.findByText("Makiato");
    add("Makiato");
    fireEvent.click(screen.getByRole("button", { name: "Dërgo porosinë" }));
    await screen.findByRole("button", { name: "Po dërgohet…" });
    add("Ujë");
    add("Makiato"); // a second Makiato on top of the one being sent
    resolve({ ok: true, value: orderReceipt });
    fireEvent.click(await screen.findByRole("button", { name: "Porosit edhe diçka" }));
    await screen.findByText("Makiato");
    expect(client.guestOrder).toHaveBeenCalledWith("liria-t4", [{ menuItemId: MAKIATO, quantity: 1 }], {
      idempotencyKey: expect.any(String),
    });
    expect(total()).toBe("1,60 €"); // 1 Makiato + 1 Ujë remain
  });

  it("shows the closed state on 409 table_closed", async () => {
    const client = mockClient({ guestOrder: vi.fn(async () => ({ ok: false, reason: "table_closed" }) as const) });
    renderPage(client);
    await screen.findByText("Makiato");
    add("Makiato");
    fireEvent.click(screen.getByRole("button", { name: "Dërgo porosinë" }));
    expect(await screen.findByRole("heading", { name: "Tavolina është mbyllur" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Dërgo porosinë" })).toBeNull();
  });

  it("refreshes the menu and drops vanished items on unknown_menu_item", async () => {
    const smaller: GuestView = { ...view, menu: [{ id: "c1", name: "Kafe", items: [view.menu[0]!.items[0]!] }] };
    const guestView = vi.fn<GuestClient["guestView"]>().mockResolvedValueOnce(view).mockResolvedValue(smaller);
    const client = mockClient({
      guestView,
      guestOrder: vi.fn(async () => ({ ok: false, reason: "unknown_menu_item" }) as const),
    });
    renderPage(client);
    await screen.findByText("Espreso");
    add("Espreso");
    fireEvent.click(screen.getByRole("button", { name: "Dërgo porosinë" }));
    await waitFor(() => expect(screen.queryByText("Espreso")).toBeNull());
    expect((await screen.findByRole("alert")).textContent).toContain("Menyja u rifreskua");
    expect(total()).toBe("0,00 €");
  });
});

describe("service buttons", () => {
  it("says the call may not have been sent when the network fails", async () => {
    renderPage(mockClient({ guestCall: vi.fn(async () => ({ ok: false, reason: "network" }) as const) }));
    await screen.findByText("Makiato");
    fireEvent.click(screen.getByRole("button", { name: "Thirr kamarierin" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Mund të mos jetë dërguar.");
  });

  it("calls the waiter and asks for the bill", async () => {
    const client = mockClient();
    renderPage(client);
    await screen.findByText("Makiato");
    fireEvent.click(screen.getByRole("button", { name: "Thirr kamarierin" }));
    expect((await screen.findByRole("status")).textContent).toContain("Kamarieri u thirr");
    expect(client.guestCall).toHaveBeenCalledWith("liria-t4", { idempotencyKey: expect.any(String) });
    fireEvent.click(screen.getByRole("button", { name: "Kërko llogarinë" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Llogaria u kërkua"));
    expect(client.guestBill).toHaveBeenCalledWith("liria-t4", { idempotencyKey: expect.any(String) });
  });
});

describe("idempotency keys", () => {
  const keyOf = (fn: unknown, call: number): string | undefined =>
    (vi.mocked(fn as GuestClient["guestOrder"]).mock.calls[call]?.[2] as { idempotencyKey?: string } | undefined)?.idempotencyKey;

  it("keeps the key of a cart across retries and takes a new one after the order went through", async () => {
    const guestOrder = vi
      .fn<GuestClient["guestOrder"]>()
      .mockResolvedValueOnce({ ok: false, reason: "network" })
      .mockResolvedValueOnce({ ok: false, reason: "server" })
      .mockResolvedValue({ ok: true, value: orderReceipt });
    renderPage(mockClient({ guestOrder }));
    await screen.findByText("Makiato");
    add("Makiato");
    const send = () => fireEvent.click(screen.getByRole("button", { name: "Dërgo porosinë" }));
    send();
    await screen.findByRole("alert");
    send();
    await waitFor(() => expect(guestOrder).toHaveBeenCalledTimes(2));
    await waitFor(() => expect((screen.getByRole("button", { name: "Dërgo porosinë" }) as HTMLButtonElement).disabled).toBe(false));
    send();
    expect(await screen.findByRole("heading", { name: "Porosia u dërgua" })).toBeTruthy();
    const [first, second, third] = [0, 1, 2].map((i) => keyOf(guestOrder, i));
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(second).toBe(first);
    expect(third).toBe(first);

    // the same cart ordered again after a success is a new order: a new key
    fireEvent.click(screen.getByRole("button", { name: "Porosit edhe diçka" }));
    add("Makiato");
    send();
    await waitFor(() => expect(guestOrder).toHaveBeenCalledTimes(4));
    expect(keyOf(guestOrder, 3)).not.toBe(first);
  });

  it("takes a new key when the cart changed between attempts", async () => {
    const guestOrder = vi
      .fn<GuestClient["guestOrder"]>()
      .mockResolvedValueOnce({ ok: false, reason: "network" })
      .mockResolvedValue({ ok: true, value: orderReceipt });
    renderPage(mockClient({ guestOrder }));
    await screen.findByText("Makiato");
    add("Makiato");
    fireEvent.click(screen.getByRole("button", { name: "Dërgo porosinë" }));
    await screen.findByRole("alert");
    add("Ujë");
    fireEvent.click(screen.getByRole("button", { name: "Dërgo porosinë" }));
    await waitFor(() => expect(guestOrder).toHaveBeenCalledTimes(2));
    expect(keyOf(guestOrder, 1)).not.toBe(keyOf(guestOrder, 0));
  });

  it("keeps the key when the retry comes six minutes later, and renews it after a 409 conflict", async () => {
    const guestOrder = vi
      .fn<GuestClient["guestOrder"]>()
      .mockResolvedValueOnce({ ok: false, reason: "network" })
      .mockResolvedValueOnce({ ok: false, reason: "idempotency_conflict" })
      .mockResolvedValue({ ok: true, value: orderReceipt });
    renderPage(mockClient({ guestOrder }));
    await screen.findByText("Makiato");
    add("Makiato");
    const send = () => fireEvent.click(screen.getByRole("button", { name: "Dërgo porosinë" }));
    const idle = () =>
      waitFor(() => expect((screen.getByRole("button", { name: "Dërgo porosinë" }) as HTMLButtonElement).disabled).toBe(false));
    send();
    await screen.findByRole("alert");
    const start = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(start + 6 * 60_000);
    try {
      send();
      await waitFor(() => expect(guestOrder).toHaveBeenCalledTimes(2));
      await idle();
      // the server refused the key: the next try is a new request
      send();
      await waitFor(() => expect(guestOrder).toHaveBeenCalledTimes(3));
    } finally {
      now.mockRestore();
    }
    expect(keyOf(guestOrder, 1)).toBe(keyOf(guestOrder, 0));
    expect(keyOf(guestOrder, 2)).not.toBe(keyOf(guestOrder, 0));
  });

  it("keeps the key of a bill request six minutes later", async () => {
    const guestBill = vi
      .fn<GuestClient["guestBill"]>()
      .mockResolvedValueOnce({ ok: false, reason: "server" })
      .mockResolvedValue({ ok: true, value: actionReceipt });
    renderPage(mockClient({ guestBill }));
    await screen.findByText("Makiato");
    const bill = () => fireEvent.click(screen.getByRole("button", { name: "Kërko llogarinë" }));
    bill();
    await screen.findByRole("alert");
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
    try {
      bill();
      await waitFor(() => expect(guestBill).toHaveBeenCalledTimes(2));
    } finally {
      now.mockRestore();
    }
    expect(guestBill.mock.calls[1]?.[1]?.idempotencyKey).toBe(guestBill.mock.calls[0]?.[1]?.idempotencyKey);
  });

  it("reuses the key of a call that may not have arrived, and renews it after a success", async () => {
    const guestCall = vi
      .fn<GuestClient["guestCall"]>()
      .mockResolvedValueOnce({ ok: false, reason: "network" })
      .mockResolvedValue({ ok: true, value: actionReceipt });
    renderPage(mockClient({ guestCall }));
    await screen.findByText("Makiato");
    const call = () => fireEvent.click(screen.getByRole("button", { name: "Thirr kamarierin" }));
    call();
    await screen.findByRole("alert");
    call();
    await waitFor(() => expect(guestCall).toHaveBeenCalledTimes(2));
    await waitFor(() => expect((screen.getByRole("button", { name: "Thirr kamarierin" }) as HTMLButtonElement).disabled).toBe(false));
    call();
    await waitFor(() => expect(guestCall).toHaveBeenCalledTimes(3));
    const keys = [0, 1, 2].map((i) => guestCall.mock.calls[i]?.[1]?.idempotencyKey);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});

describe("App", () => {
  it("asks to scan the QR code outside /t/{token}", () => {
    render(<App pathname="/" />);
    expect(screen.getByRole("heading", { name: "Skano kodin QR në tavolinë" })).toBeTruthy();
  });

  it("switches to English and remembers the choice", () => {
    render(<App pathname="/" />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to English" }));
    expect(screen.getByRole("heading", { name: "Scan the QR code on your table" })).toBeTruthy();
    expect(localStorage.getItem("servision.guest.lang")).toBe("en");
  });

  it("starts in English when the stored choice is English, and survives a storage that throws", () => {
    localStorage.setItem("servision.guest.lang", "en");
    const { unmount } = render(<App pathname="/" />);
    expect(screen.getByRole("heading", { name: "Scan the QR code on your table" })).toBeTruthy();
    unmount();

    const broken = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const broken2 = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    render(<App pathname="/" />);
    expect(screen.getByRole("heading", { name: "Skano kodin QR në tavolinë" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Switch to English" }));
    expect(screen.getByRole("heading", { name: "Scan the QR code on your table" })).toBeTruthy();
    broken.mockRestore();
    broken2.mockRestore();
  });
});
