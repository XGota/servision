import { describe, expect, it } from "vitest";
import { citizenCouponFrom, CouponType, PaymentType } from "./atk-coupon.ts";
import { qrPayload, verifyCoupon } from "./atk-signing.ts";
import { InMemoryJournalStore, Journal, verifyChain } from "./journal.ts";
import { OfflineQueue } from "./offline-queue.ts";
import {
  createReceiptJournalEntry,
  decodeJournalCoupon,
  parseReceiptJournalEntry,
  serializeReceiptJournalEntry,
  verifyReceiptJournalEntry,
  verifyReturnEntry,
  type ReceiptJournalEntry,
} from "./receipt-journal.ts";
import { buildCancel, buildReturn, planReturn } from "./reversal.ts";
import { generateTillKeyPair } from "./keys.ts";
import { context, exampleLines, keys, NOW_MS, qrFor, returns, sale, signed } from "./receipt-fixtures.ts";

const pos = sale();
const meta = { receiptNo: "0034", qrPayload: qrFor(exampleLines), status: "sent", offline: false } as const;
const entry = createReceiptJournalEntry(signed(pos), meta);

describe("createReceiptJournalEntry", () => {
  it("reads the identity fields off the coupon", () => {
    expect(entry).toMatchObject({
      version: 1,
      couponId: 1001,
      type: "sale",
      referenceNo: null,
      verificationNo: "NUIKF-1",
      receiptNo: "0034",
      issuedAtMs: 1_700_000_000_000,
      status: "sent",
      offline: false,
    });
    expect(entry).not.toHaveProperty("failureReason");
  });

  it("keeps the signed text and signature as sent, so the signature still verifies", () => {
    const s = signed(pos);
    const e = createReceiptJournalEntry(s, meta);
    expect(e.couponB64).toBe(s.base64Proto);
    expect(e.signatureB64).toBe(s.signatureB64);
    expect(verifyCoupon({ base64Proto: e.couponB64, signatureB64: e.signatureB64 }, keys.publicKey)).toBe(true);
    expect(decodeJournalCoupon(e)).toEqual(pos);
  });

  it("a cancel carries its reference", () => {
    const { type: _t, referenceNo: _r, payments: _p, ...rest } = context({ couponId: 1002 });
    const cancel = buildCancel(pos, { ...rest, reason: "Gabim në porosi" }, { earlierCorrections: [] });
    const e = createReceiptJournalEntry(signed(cancel), {
      ...meta,
      reason: "Gabim në porosi",
      qrPayload: qrFor(exampleLines, { type: CouponType.Cancel, referenceNo: 1001, couponId: 1002 }),
      status: "queued",
      offline: true,
    });
    expect(e).toMatchObject({ type: "cancel", referenceNo: 1001, couponId: 1002, status: "queued", offline: true, reason: "Gabim në porosi" });
    expect(parseReceiptJournalEntry(serializeReceiptJournalEntry(e))).toEqual(e);
    // a cancel without a reason is not an entry
    expect(() => createReceiptJournalEntry(signed(cancel), { ...meta, qrPayload: e.qrPayload })).toThrow(/needs a reason/);
  });
});

describe("a return entry carries the sale lines it covered", () => {
  const { type: _t, referenceNo: _r, payments: _p, ...rest } = context({ couponId: 1002 });
  const result = buildReturn(pos, [{ itemIndex: 1, quantity: 1 }, { itemIndex: 3, quantity: 2 }], { ...rest, payments: [{ type: PaymentType.Cash, amountMinor: 600 }] }, { earlierCorrections: [] });
  const retMeta = { ...meta, qrPayload: qrPayload(citizenCouponFrom(result.coupon), keys.privateKey), returned: [...result.lines] };
  const make = (patch: Partial<typeof retMeta> = {}) => createReceiptJournalEntry(signed(result.coupon), { ...retMeta, ...patch });

  it("round-trips and feeds the next return as an earlier correction", () => {
    const e = make();
    expect(e).toMatchObject({ type: "return", referenceNo: 1001 });
    const back = parseReceiptJournalEntry(serializeReceiptJournalEntry(e));
    expect(back).toEqual(e);
    expect(back.returned).toEqual([
      { itemIndex: 1, quantity: 1, totalMinor: 300, vatMinor: 46 },
      { itemIndex: 3, quantity: 2, totalMinor: 300, vatMinor: 46 },
    ]);
    expect(() => planReturn(pos, [{ itemIndex: 1, quantity: 2 }], returns(back.returned!))).toThrow(/cannot return 3 of Item 2/);
    expect(planReturn(pos, [{ itemIndex: 1, quantity: 1 }], returns(back.returned!)).totalMinor).toBe(300);
  });

  it("is required on a return, forbidden elsewhere, and must match the stored coupon", () => {
    const { returned: _x, ...without } = retMeta;
    expect(() => createReceiptJournalEntry(signed(result.coupon), without)).toThrow(/lines it returned/);
    expect(() => createReceiptJournalEntry(signed(pos), { ...meta, returned: retMeta.returned })).toThrow(/only a return/);
    expect(() => make({ returned: [{ itemIndex: 1, quantity: 1, totalMinor: 300, vatMinor: 46 }] })).toThrow(/returned does not match/);
    expect(() => make({ returned: retMeta.returned.map((l) => ({ ...l, totalMinor: l.totalMinor + 1 })) })).toThrow(/returned does not match/);
    expect(() => make({ returned: retMeta.returned.map((l) => ({ ...l, vatMinor: 0 })) })).toThrow(/returned does not match/);
    expect(() => make({ returned: [...retMeta.returned].reverse() })).toThrow(/increasing|does not match/);
    expect(() => make({ returned: [] })).toThrow(/non-empty/);
    expect(() => make({ returned: [{ itemIndex: 1, quantity: 1, totalMinor: 300 } as never, retMeta.returned[1]!] })).toThrow(/exactly/);
  });
});

describe("a rejected correction still counts against the sale", () => {
  const { type: _t, referenceNo: _r, payments: _p, ...rest } = context({ couponId: 1002 });
  for (const [name, unitPriceE4, first, second] of [["Beer", 1250, 13, 12], ["Wine", 10200, 102, 102]] as const) {
    it(`2 x ${name}: the second return verifies after ATK rejected the first`, () => {
      const lines = [{ name, quantity: 2, unitPriceE4, vat: "E" as const }];
      const sold = sale({ payments: [{ type: PaymentType.Cash, amountMinor: (2 * unitPriceE4) / 100 | 0 }] }, lines);
      const issue = (couponId: number, earlier: ReturnType<typeof returns>, status: "queued" | "sent" | "rejected") => {
        const amount = planReturn(sold, [{ itemIndex: 0, quantity: 1 }], earlier).totalMinor;
        const r = buildReturn(sold, [{ itemIndex: 0, quantity: 1 }], { ...rest, couponId, payments: [{ type: PaymentType.Cash, amountMinor: amount }] }, { earlierCorrections: earlier });
        return createReceiptJournalEntry(signed(r.coupon), {
          ...meta,
          qrPayload: qrPayload(citizenCouponFrom(r.coupon), keys.privateKey),
          status,
          offline: true,
          ...(status === "rejected" ? { failureReason: "400: rejected" } : {}),
          returned: r.lines,
        });
      };
      const r1 = issue(2001, [], "queued");
      const r2 = issue(2002, returns(r1.returned!), "queued");
      expect(r1.returned![0]!.totalMinor).toBe(first);
      expect(r2.returned![0]!.totalMinor).toBe(second);
      // ATK rejects R1: it stays in the list, so R2 still verifies, and so does R1 itself.
      const r1Rejected = { ...r1, status: "rejected", offline: false, failureReason: "400: rejected" } as const;
      expect(() => verifyReturnEntry(r1Rejected, sold, [])).not.toThrow();
      expect(() => verifyReturnEntry(r2, sold, returns(r1Rejected.returned!))).not.toThrow();
      // Dropping it is what breaks R2.
      expect(() => verifyReturnEntry(r2, sold, [])).toThrow();
    });
  }
});

describe("verifyReturnEntry checks a return against the sale it corrects", () => {
  const { type: _t, referenceNo: _r, payments: _p, ...rest } = context({ couponId: 1002 });
  const returnEntry = (itemIndex: number, quantity: number, amount: number, id = 1002) => {
    const result = buildReturn(pos, [{ itemIndex, quantity }], { ...rest, couponId: id, payments: [{ type: PaymentType.Cash, amountMinor: amount }] }, { earlierCorrections: [] });
    const e = createReceiptJournalEntry(signed(result.coupon), {
      ...meta,
      qrPayload: qrPayload(citizenCouponFrom(result.coupon), keys.privateKey),
      returned: result.lines,
    });
    return { e, result };
  };

  it("accepts what the builder reported, with the earlier corrections", () => {
    const first = returnEntry(1, 1, 300);
    expect(() => verifyReturnEntry(first.e, pos, [])).not.toThrow();
    const second = returnEntry(1, 1, 300, 1003);
    expect(() => verifyReturnEntry(second.e, pos, returns(first.e.returned!))).not.toThrow();
  });

  it("refuses a line journalled under another item's index, so it cannot be refunded twice", () => {
    // Beer and Wine cost the same: Wine (index 1) returned but journalled as index 0 passes every parse check.
    const lines = [
      { name: "Beer", quantity: 1, unitPriceE4: 50_000, vat: "E" as const },
      { name: "Wine", quantity: 1, unitPriceE4: 50_000, vat: "E" as const },
    ];
    const bar = sale({ payments: [{ type: PaymentType.Cash, amountMinor: 1000 }] }, lines);
    const result = buildReturn(bar, [{ itemIndex: 1, quantity: 1 }], { ...rest, payments: [{ type: PaymentType.Cash, amountMinor: 500 }] }, { earlierCorrections: [] });
    const make = (itemIndex: number) =>
      createReceiptJournalEntry(signed(result.coupon), {
        ...meta,
        qrPayload: qrPayload(citizenCouponFrom(result.coupon), keys.privateKey),
        returned: [{ ...result.lines[0]!, itemIndex }],
      });
    expect(() => verifyReturnEntry(make(1), bar, [])).not.toThrow();
    const wrong = make(0);
    expect(parseReceiptJournalEntry(serializeReceiptJournalEntry(wrong)).returned![0]!.itemIndex).toBe(0);
    expect(() => verifyReturnEntry(wrong, bar, [])).toThrow(/does not match sale item 0/);
    // Fed back unchecked it would count as Beer: Wine could be refunded again.
    expect(planReturn(bar, [{ itemIndex: 1, quantity: 1 }], returns(wrong.returned!)).totalMinor).toBe(500);
  });

  it("refuses an index that does not exist, a quantity over what is left, and made-up money", () => {
    const { e } = returnEntry(1, 1, 300);
    expect(() => verifyReturnEntry({ ...e, returned: [{ ...e.returned![0]!, itemIndex: 9 }] }, pos, [])).toThrow(/no item 9/);
    const first = returnEntry(1, 1, 300);
    const both = returnEntry(1, 2, 600, 1003);
    expect(() => verifyReturnEntry(both.e, pos, returns(first.e.returned!))).toThrow(/cannot return 3 of Item 2/);
    expect(() => verifyReturnEntry({ ...e, returned: [{ ...e.returned![0]!, totalMinor: 301 }] }, pos, [])).toThrow(/not what the sale/);
  });

  it("refuses another sale's return, a sale entry, and a return after a cancel", () => {
    const { e } = returnEntry(1, 1, 300);
    expect(() => verifyReturnEntry({ ...e, referenceNo: 5 }, pos, [])).toThrow(/does not reference/);
    expect(() => verifyReturnEntry(entry, pos, [])).toThrow(/not a return/);
    expect(() => verifyReturnEntry(e, pos, [{ type: "cancel" }])).toThrow(/already cancelled/);
  });
});

describe("serialize / parse round trip", () => {
  it("round-trips a sent sale", () => {
    expect(parseReceiptJournalEntry(serializeReceiptJournalEntry(entry))).toEqual(entry);
  });

  it("round-trips queued offline and rejected with a reason", () => {
    for (const e of [
      { ...entry, status: "queued", offline: true },
      { ...entry, status: "rejected", offline: false, failureReason: "400: totals do not match" },
      { ...entry, status: "sent", offline: true },
    ] as ReceiptJournalEntry[]) {
      const text = serializeReceiptJournalEntry(e);
      expect(parseReceiptJournalEntry(text)).toEqual(e);
      expect(serializeReceiptJournalEntry(parseReceiptJournalEntry(text))).toBe(text);
    }
  });

  it("writes keys in a fixed order whatever the object's order", () => {
    const shuffled = Object.fromEntries(Object.entries(entry).reverse()) as unknown as ReceiptJournalEntry;
    expect(serializeReceiptJournalEntry(shuffled)).toBe(serializeReceiptJournalEntry(entry));
    expect(Object.keys(JSON.parse(serializeReceiptJournalEntry(entry)))[0]).toBe("version");
  });

  it("works as a Journal payload and the chain still verifies", () => {
    const store = new InMemoryJournalStore();
    const journal = new Journal(store, () => NOW_MS);
    journal.append(serializeReceiptJournalEntry(entry));
    journal.append(serializeReceiptJournalEntry({ ...entry, status: "rejected", failureReason: "400: totals do not match" }));
    expect(verifyChain(store)).toBeNull();
    expect(parseReceiptJournalEntry(store.get(1)!.payload).status).toBe("rejected");
  });

  it("feeds the offline queue with the coupon's issue time", () => {
    const queue = new OfflineQueue();
    const queued = createReceiptJournalEntry(signed(pos), { ...meta, status: "queued", offline: true });
    const q = queue.enqueue(String(queued.couponId), queued.issuedAtMs);
    expect(q.issuedAtMs).toBe(NOW_MS);
  });
});

describe("parseReceiptJournalEntry rejects", () => {
  const good = JSON.parse(serializeReceiptJournalEntry(entry)) as Record<string, unknown>;
  const text = (patch: Record<string, unknown>) => JSON.stringify({ ...good, ...patch });

  it("non-JSON, non-objects and unknown fields", () => {
    expect(() => parseReceiptJournalEntry("{")).toThrow(TypeError);
    expect(() => parseReceiptJournalEntry("[]")).toThrow(TypeError);
    expect(() => parseReceiptJournalEntry("null")).toThrow(TypeError);
    expect(() => parseReceiptJournalEntry(text({ extra: 1 }))).toThrow(/unknown field/);
  });

  it("bad versions, statuses, types and flags", () => {
    expect(() => parseReceiptJournalEntry(text({ version: 2 }))).toThrow(/version/);
    expect(() => parseReceiptJournalEntry(text({ status: "done" }))).toThrow(/status/);
    expect(() => parseReceiptJournalEntry(text({ type: "refund" }))).toThrow(/type/);
    expect(() => parseReceiptJournalEntry(text({ offline: "no" }))).toThrow(/offline/);
    expect(() => parseReceiptJournalEntry(text({ receiptNo: "" }))).toThrow(/receiptNo/);
  });

  it("a reason on a sale or an empty one", () => {
    expect(() => parseReceiptJournalEntry(text({ reason: "x" }))).toThrow(/reason/);
    expect(() => parseReceiptJournalEntry(text({ reason: " " }))).toThrow(/reason/);
  });

  it("a failure reason on a queued receipt (only a rejected one has it) or an unknown status", () => {
    expect(() => parseReceiptJournalEntry(text({ status: "queued", failureReason: "timeout" }))).toThrow(/failureReason/);
    expect(() => parseReceiptJournalEntry(text({ status: "failed" }))).toThrow(/unknown status/);
  });

  it("a reference on a sale, a failure reason on a sent receipt, bad Base64", () => {
    expect(() => parseReceiptJournalEntry(text({ referenceNo: 5 }))).toThrow(/referenceNo/);
    expect(() => parseReceiptJournalEntry(text({ failureReason: "x" }))).toThrow(/failureReason/);
    expect(() => parseReceiptJournalEntry(text({ signatureB64: "not base64!" }))).toThrow(/Base64/);
  });

  it("copies that disagree with the stored coupon", () => {
    expect(() => parseReceiptJournalEntry(text({ couponId: 1002 }))).toThrow(/couponId/);
    expect(() => parseReceiptJournalEntry(text({ verificationNo: "OTHER" }))).toThrow(/verificationNo/);
    expect(() => parseReceiptJournalEntry(text({ issuedAtMs: 1 }))).toThrow(/issuedAtMs/);
    expect(() => parseReceiptJournalEntry(text({ type: "cancel", referenceNo: 1001, reason: "x" }))).toThrow(/type/);
    expect(() => parseReceiptJournalEntry(text({ qrPayload: qrFor(exampleLines, { couponId: 9 }) }))).toThrow(/qrPayload/);
  });

  it("serialize refuses an invalid entry too", () => {
    expect(() => serializeReceiptJournalEntry({ ...entry, status: "lost" as never })).toThrow(/status/);
  });
});

describe("verifyReceiptJournalEntry", () => {
  it("accepts the entry the till signed", () => {
    expect(verifyReceiptJournalEntry(entry, keys.publicKey)).toBe(true);
    expect(parseReceiptJournalEntry(serializeReceiptJournalEntry(entry), keys.publicKey)).toEqual(entry);
  });

  it("rejects another key, a swapped signature and a QR signed by someone else", () => {
    const other = generateTillKeyPair();
    expect(verifyReceiptJournalEntry(entry, other.publicKey)).toBe(false);
    expect(() => parseReceiptJournalEntry(serializeReceiptJournalEntry(entry), other.publicKey)).toThrow(/does not verify/);
    const resigned = { ...entry, signatureB64: Buffer.from("x".repeat(70)).toString("base64") };
    expect(verifyReceiptJournalEntry(resigned, keys.publicKey)).toBe(false);
    // parse alone accepts any Base64 signature: that is why the station verifies before resending
    expect(parseReceiptJournalEntry(serializeReceiptJournalEntry(resigned)).signatureB64).toBe(resigned.signatureB64);
    const foreignQr = { ...entry, qrPayload: qrPayload(citizenCouponFrom(pos), other.privateKey) };
    expect(verifyReceiptJournalEntry(foreignQr, keys.publicKey)).toBe(false);
  });
});
