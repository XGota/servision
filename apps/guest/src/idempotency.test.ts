import { afterEach, describe, expect, it, vi } from "vitest";
import { KeyBook, newKey } from "./idempotency.ts";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("newKey", () => {
  it("is an RFC 4122 v4 UUID from crypto.randomUUID when there is one", () => {
    expect(newKey()).toMatch(UUID_V4);
  });

  it("builds a v4 UUID from getRandomValues when randomUUID is missing (plain http)", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (b: Uint8Array) => {
        b.fill(0xff);
        return b;
      },
    });
    const key = newKey();
    expect(key).toMatch(UUID_V4);
    expect(key).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  });

  it("still builds a v4 UUID with no crypto at all", () => {
    vi.stubGlobal("crypto", undefined);
    expect(newKey()).toMatch(UUID_V4);
  });
});

describe("KeyBook", () => {
  it("keeps the key of a pending request however long the retry takes", () => {
    const start = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    const book = new KeyBook();
    const first = book.begin("order", "cart");
    now.mockReturnValue(start + 6 * 60_000);
    expect(book.begin("order", "cart")).toBe(first);
    now.mockReturnValue(start + 23 * 3_600_000);
    expect(book.begin("order", "cart")).toBe(first);
  });

  it("renews the key after a success or when the signature changes, per slot", () => {
    const book = new KeyBook();
    const first = book.begin("order", "cart");
    expect(book.begin("call")).not.toBe(first);
    expect(book.begin("order", "other cart")).not.toBe(first);
    const second = book.begin("order", "other cart");
    book.succeeded("order");
    expect(book.begin("order", "other cart")).not.toBe(second);
  });
});
