import { describe, expect, it } from "vitest";
import { buildPosCoupon, CouponType, PaymentType, type CouponContext } from "./atk-coupon.ts";
import { buildCouponDraft } from "./coupon.ts";
import { buildCancel, buildReturn, planReturn, type CancelContext, type EarlierCorrection, type ReturnedAmount, type ReversalContext } from "./reversal.ts";
import type { CouponLineInput } from "./coupon.ts";
import { computeFiscalTotals } from "./totals.ts";
import { context, exampleLines, returns, sale } from "./receipt-fixtures.ts";

const original = sale();

function rctx(overrides: Partial<CouponContext> = {}): ReversalContext {
  const { type: _type, referenceNo: _ref, payments: _pay, ...rest } = context({ couponId: 1002, ...overrides });
  return rest;
}
const cancelCtx = (overrides: Partial<CouponContext> = {}, payments?: ReversalContext["payments"]): CancelContext => ({
  ...rctx(overrides),
  reason: "Gabim në porosi",
  ...(payments === undefined ? {} : { payments }),
});
const untouched = { earlierCorrections: [] as EarlierCorrection[] };
const cash = (amountMinor: number) => [{ type: PaymentType.Cash, amountMinor }];

describe("buildCancel", () => {
  it("references the original, covers it in full and repeats its payments", () => {
    const cancel = buildCancel(original, cancelCtx(), untouched);
    expect(cancel.Type).toBe(CouponType.Cancel);
    expect(cancel.ReferenceNo).toBe(1001n);
    expect(cancel.CouponId).toBe(1002n);
    expect(cancel.Total).toBe(original.Total);
    expect(cancel.TotalTax).toBe(original.TotalTax);
    expect(cancel.TotalNoTax).toBe(original.TotalNoTax);
    expect(cancel.TaxGroups).toEqual(original.TaxGroups);
    expect(cancel.Items.map((i) => [i.Name, i.Quantity, i.Price, i.Total, i.TaxRate])).toEqual(
      original.Items.map((i) => [i.Name, i.Quantity, i.Price, i.Total, i.TaxRate]),
    );
    expect(cancel.Payments.map((p) => [p.Type, p.Amount])).toEqual(original.Payments.map((p) => [p.Type, p.Amount]));
  });

  it("totals are positive", () => {
    const cancel = buildCancel(original, cancelCtx(), untouched);
    expect(cancel.Total > 0n && cancel.TotalTax > 0n && cancel.Items.every((i) => i.Total > 0n)).toBe(true);
  });

  it("can pay back differently, as long as it adds up", () => {
    const cancel = buildCancel(original, cancelCtx({}, cash(1820)), untouched);
    expect(cancel.Payments.map((p) => p.Amount)).toEqual([1820n]);
    expect(() => buildCancel(original, cancelCtx({}, cash(1000)), untouched)).toThrow(/payments total/);
  });

  it("refuses to cancel a cancel or a return, another business's sale, or under the same id", () => {
    const cancel = buildCancel(original, cancelCtx(), untouched);
    expect(() => buildCancel(cancel, cancelCtx({ couponId: 1003 }), untouched)).toThrow(/only a sale/);
    expect(() => buildCancel(original, cancelCtx({ businessId: 1 }), untouched)).toThrow(/another business/);
    expect(() => buildCancel(original, cancelCtx({ couponId: 1001 }), untouched)).toThrow(/own CouponId/);
  });

  it("needs a reason", () => {
    for (const reason of ["", "   "]) {
      expect(() => buildCancel(original, { ...cancelCtx(), reason }, untouched)).toThrow(/needs a reason/);
    }
  });

  it("refuses a second cancel, and a cancel when everything was already returned", () => {
    const all = original.Items.map((i, itemIndex) => ({ itemIndex, quantity: Number(i.Quantity) }));
    const fullReturn = buildReturn(original, all, { ...rctx({ couponId: 1002 }), payments: original.Payments.map((p) => ({ type: p.Type, amountMinor: Number(p.Amount) })) }, { earlierCorrections: [] });
    expect(() => buildCancel(original, cancelCtx({ couponId: 1003 }, cash(1)), { earlierCorrections: returns(fullReturn.lines) })).toThrow(/nothing left to cancel/);
    expect(() => buildCancel(original, cancelCtx({ couponId: 1003 }), { earlierCorrections: [{ type: "cancel" }] })).toThrow(/already cancelled/);
  });

  it("after a partial return, cancels only what is left and needs the payments", () => {
    const partial = buildReturn(original, [{ itemIndex: 0, quantity: 1 }, { itemIndex: 1, quantity: 2 }], { ...rctx({ couponId: 1002 }), payments: cash(750) }, { earlierCorrections: [] });
    const earlier = returns(partial.lines);
    expect(() => buildCancel(original, cancelCtx({ couponId: 1003 }), { earlierCorrections: earlier })).toThrow(/needs the payments/);
    const cancel = buildCancel(original, cancelCtx({ couponId: 1003 }, cash(1070)), { earlierCorrections: earlier });
    expect(cancel.Type).toBe(CouponType.Cancel);
    expect(cancel.ReferenceNo).toBe(1001n);
    expect(cancel.Total).toBe(original.Total - partial.coupon.Total);
    expect(cancel.TotalTax).toBe(original.TotalTax - partial.coupon.TotalTax);
    expect(cancel.Items.map((i) => [i.Name, i.Quantity])).toEqual([["Item 1", 2], ["Item 3", 4], ["Item 4", 3]]);
    // the sale is closed: another cancel or a return is refused
    expect(() => buildCancel(original, cancelCtx({ couponId: 1004 }, cash(1)), { earlierCorrections: [...earlier, { type: "cancel" }] })).toThrow(/already cancelled/);
  });
  it("refuses a cancel that cannot reproduce the original's totals (other VAT rounding)", () => {
    const perGroupSale = buildPosCoupon(buildCouponDraft(exampleLines, "perGroup"), context({ payments: cash(1820) }));
    expect(() => buildCancel(perGroupSale, cancelCtx(), untouched)).toThrow(/vatRounding/);
    expect(buildCancel(perGroupSale, cancelCtx(), { ...untouched, vatRounding: "perGroup" }).TotalTax).toBe(perGroupSale.TotalTax);
  });
});


/** A sale paid in cash from the given lines. */
function cashSale(items: CouponLineInput[]) {
  return sale({ payments: cash(computeFiscalTotals(items).totalMinor) }, items);
}

describe("buildReturn", () => {
  const ret = (sold: ReturnType<typeof sale>, req: { itemIndex: number; quantity: number }[], payments: number, already: ReturnedAmount[] = [], id = 2000) =>
    buildReturn(sold, req, { ...rctx({ couponId: id }), payments: cash(payments) }, { earlierCorrections: returns(already) });

  it("returns some units of one item at the original price and letter", () => {
    const { coupon, lines } = ret(original, [{ itemIndex: 1, quantity: 1 }], 300);
    expect(coupon.Type).toBe(CouponType.Return);
    expect(coupon.ReferenceNo).toBe(1001n);
    expect(coupon.Items).toHaveLength(1);
    expect(coupon.Items[0]).toMatchObject({ Name: "Item 2", Quantity: 1, Price: 30000n, Total: 300n, TaxRate: "E" });
    expect(coupon.Total).toBe(300n);
    expect(coupon.TaxGroups.map((g) => [g.TaxRate, g.TotalForTax, g.TotalTax])).toEqual([["E", 254n, 46n]]); // 300 x 18 / 118 = 45.76 -> 46
    expect(lines).toEqual([{ itemIndex: 1, quantity: 1, totalMinor: 300, vatMinor: 46 }]);
  });

  it("returning everything equals the original's totals", () => {
    const all = original.Items.map((_, itemIndex) => ({ itemIndex, quantity: Number(original.Items[itemIndex]!.Quantity) }));
    const { coupon } = ret(original, all, 1820);
    expect(coupon.Total).toBe(original.Total);
    expect(coupon.TaxGroups).toEqual(original.TaxGroups);
  });

  it("merges repeated entries for one item and keeps original order", () => {
    const { coupon } = ret(original, [{ itemIndex: 3, quantity: 1 }, { itemIndex: 0, quantity: 1 }, { itemIndex: 3, quantity: 1 }], 150 + 300);
    expect(coupon.Items.map((i) => [i.Name, i.Quantity])).toEqual([["Item 1", 1], ["Item 4", 2]]);
  });

  it("cannot exceed the original quantities", () => {
    expect(() => ret(original, [{ itemIndex: 1, quantity: 3 }], 1)).toThrow(/cannot return 3 of Item 2.*sold 2/);
    expect(() => ret(original, [{ itemIndex: 1, quantity: 1 }, { itemIndex: 1, quantity: 2 }], 1)).toThrow(/cannot return/);
  });

  it("counts earlier returns against the cap", () => {
    const first = ret(original, [{ itemIndex: 1, quantity: 1 }], 300);
    expect(ret(original, [{ itemIndex: 1, quantity: 1 }], 300, [...first.lines]).coupon.Total).toBe(300n);
    expect(() => ret(original, [{ itemIndex: 1, quantity: 2 }], 600, [...first.lines])).toThrow(/cannot return 3 of Item 2/);
  });

  it("rejects unknown items, bad quantities, no items and no payments", () => {
    expect(() => ret(original, [{ itemIndex: 4, quantity: 1 }], 1)).toThrow(/no item 4/);
    expect(() => ret(original, [{ itemIndex: -1, quantity: 1 }], 1)).toThrow(/no item/);
    expect(() => ret(original, [{ itemIndex: 0, quantity: 0 }], 1)).toThrow(/quantity/);
    expect(() => ret(original, [{ itemIndex: 0, quantity: 1.5 }], 1)).toThrow(/quantity/);
    expect(() => ret(original, [], 1)).toThrow(/at least one item/);
    expect(() => buildReturn(original, [{ itemIndex: 0, quantity: 1 }], rctx(), { earlierCorrections: [] })).toThrow(/payments/);
  });

  it("refuses to return from a cancel", () => {
    const cancel = buildCancel(original, cancelCtx(), untouched);
    expect(() => ret(cancel, [{ itemIndex: 0, quantity: 1 }], 150, [], 1003)).toThrow(/only a sale/);
  });

  it("refuses an original whose VAT is per group: its lines' VAT cannot be split", () => {
    const perGroup = buildPosCoupon(buildCouponDraft(exampleLines, "perGroup"), context({ payments: cash(1820) }));
    expect(() => ret(perGroup, [{ itemIndex: 0, quantity: 1 }], 150)).toThrow(/not per line/);
  });
});

describe("a cancel and a return of the same sale", () => {
  const tea = cashSale([{ name: "Tea", quantity: 2, unitPriceE4: 10_000, vat: "E" }]);
  const full = [{ itemIndex: 0, quantity: 2 }];

  it("cancel 200 c then a full return 200 c is refused: it would refund 400 c on a 200 c sale", () => {
    const cancel = buildCancel(tea, cancelCtx({ couponId: 1002 }), untouched);
    expect(cancel.Total).toBe(200n);
    expect(() => planReturn(tea, full, [{ type: "cancel" }])).toThrow(/already cancelled/);
    expect(() => buildReturn(tea, full, { ...rctx({ couponId: 1003 }), payments: cash(200) }, { earlierCorrections: [{ type: "cancel" }] })).toThrow(/already cancelled/);
    expect(() => buildReturn(tea, [{ itemIndex: 0, quantity: 1 }], { ...rctx({ couponId: 1003 }), payments: cash(100) }, { earlierCorrections: [{ type: "cancel" }] })).toThrow(/already cancelled/);
  });

  it("a full return then a cancel is refused; a partial return then a cancel refunds the rest", () => {
    const back = buildReturn(tea, full, { ...rctx({ couponId: 1002 }), payments: cash(200) }, { earlierCorrections: [] });
    expect(() => buildCancel(tea, cancelCtx({ couponId: 1003 }, cash(200)), { earlierCorrections: returns(back.lines) })).toThrow(/nothing left/);
    const one = buildReturn(tea, [{ itemIndex: 0, quantity: 1 }], { ...rctx({ couponId: 1002 }), payments: cash(100) }, { earlierCorrections: [] });
    const cancel = buildCancel(tea, cancelCtx({ couponId: 1003 }, cash(100)), { earlierCorrections: returns(one.lines) });
    expect(one.coupon.Total + cancel.Total).toBe(tea.Total);
    expect(() => buildCancel(tea, cancelCtx({ couponId: 1003 }, cash(200)), { earlierCorrections: returns(one.lines) })).toThrow(/payments total/);
  });
});

describe("identical lines in a sale", () => {
  const espresso = (quantity: number): CouponLineInput => ({ name: "Espresso", quantity, unitPriceE4: 10_000, vat: "E" });
  const ret = (sold: ReturnType<typeof sale>, itemIndex: number, quantity: number, amount: number, already: ReturnedAmount[], id: number) =>
    buildReturn(sold, [{ itemIndex, quantity }], { ...rctx({ couponId: id }), payments: cash(amount) }, { earlierCorrections: returns(already) });

  for (const order of [[1, 3], [3, 1]]) {
    it(`sold as ${order.join(" + ")}: returns are charged to the line they name, so 1 + 1 + 3 cannot refund 500 on 400`, () => {
      const sold = cashSale(order.map(espresso));
      expect(sold.Total).toBe(400n);
      const big = order.indexOf(3);
      const small = order.indexOf(1);
      let already: ReturnedAmount[] = [];
      for (let n = 0; n < 3; n++) {
        const r = ret(sold, big, 1, 100, already, 2000 + n);
        already = [...already, ...r.lines];
        expect(r.lines[0]!.itemIndex).toBe(big);
      }
      // the three units of the big line are gone; the small line is untouched
      expect(() => ret(sold, big, 1, 100, already, 2010)).toThrow(/cannot return 4 of Espresso/);
      expect(() => ret(sold, big, 3, 300, already, 2011)).toThrow(/cannot return 6/);
      const last = ret(sold, small, 1, 100, already, 2012);
      expect(last.coupon.Total).toBe(100n);
      already = [...already, ...last.lines];
      expect(already.reduce((a, l) => a + l.totalMinor, 0)).toBe(400);
      expect(() => ret(sold, small, 1, 100, already, 2013)).toThrow(/cannot return 2 of Espresso/);
    });
  }
});

describe("earlier returns are validated against the original", () => {
  const sold = cashSale([{ name: "Oddity", quantity: 2, unitPriceE4: 10_200, vat: "E" }, { name: "Tea", quantity: 1, unitPriceE4: 10_000, vat: "D" }]);
  const one = { itemIndex: 0, quantity: 1, totalMinor: 102, vatMinor: 16 };
  const attempt = (already: ReturnedAmount[]) => () => planReturn(sold, [{ itemIndex: 1, quantity: 1 }], returns(already));

  it("accepts what planReturn itself reported", () => {
    const first = planReturn(sold, [{ itemIndex: 0, quantity: 1 }], []);
    expect(first.lines).toEqual([one]);
    expect(planReturn(sold, [{ itemIndex: 0, quantity: 1 }], returns(first.lines)).lines).toEqual([{ itemIndex: 0, quantity: 1, totalMinor: 102, vatMinor: 15 }]);
    expect(attempt([...first.lines])).not.toThrow();
  });

  it("rejects positions that do not exist and non-integer or negative numbers", () => {
    expect(attempt([{ ...one, itemIndex: 2 }])).toThrow(/no item 2/);
    expect(attempt([{ ...one, itemIndex: -1 }])).toThrow(/no item/);
    expect(attempt([{ ...one, quantity: 0 }])).toThrow(/quantity/);
    expect(attempt([{ ...one, totalMinor: -1 }])).toThrow(/totalMinor/);
    expect(attempt([{ ...one, totalMinor: 1.5 }])).toThrow(/totalMinor/);
    expect(attempt([{ ...one, vatMinor: -1 }])).toThrow(/vatMinor/);
  });

  it("rejects more units, more money or more VAT than the sale line had", () => {
    expect(attempt([{ ...one, quantity: 3 }])).toThrow(/3 units, the original sold 2/);
    expect(attempt([one, one, { ...one, totalMinor: 0, vatMinor: 0 }])).toThrow(/units/);
    expect(attempt([{ ...one, totalMinor: 205, vatMinor: 31 }])).toThrow(/more than the sale line/);
    expect(attempt([{ ...one, vatMinor: 99 }])).toThrow(/VAT/);
  });

  it("rejects a line that is complete in units but not in money, or the other way round", () => {
    expect(attempt([{ ...one, quantity: 2, totalMinor: 203, vatMinor: 31 }])).toThrow(/all units returned/);
    expect(attempt([{ ...one, totalMinor: 102, vatMinor: 15 }])).toThrow(/VAT 15 c does not follow from 102 c/);
  });

  it("is checked before the request: a bad ledger fails even for a valid request on another line", () => {
    expect(() => planReturn(sold, [{ itemIndex: 1, quantity: 1 }], returns([{ itemIndex: 9, quantity: 1, totalMinor: 1, vatMinor: 0 }]))).toThrow(/no item 9/);
  });
});

describe("VAT across returns", () => {
  const sold = cashSale([{ name: "Oddity", quantity: 2, unitPriceE4: 10_200, vat: "E" }]);

  it("2 x 1.02 E collects 31 c of VAT; two single-unit returns refund 16 c and 15 c, not 32", () => {
    expect(sold.TotalTax).toBe(31n);
    const a = buildReturn(sold, [{ itemIndex: 0, quantity: 1 }], { ...rctx({ couponId: 2000 }), payments: cash(102) }, { earlierCorrections: [] });
    expect(a.coupon.TotalTax).toBe(16n);
    const b = buildReturn(sold, [{ itemIndex: 0, quantity: 1 }], { ...rctx({ couponId: 2001 }), payments: cash(102) }, { earlierCorrections: returns([...a.lines]) });
    expect(b.coupon.TotalTax).toBe(15n);
    expect(a.coupon.TotalTax + b.coupon.TotalTax).toBe(sold.TotalTax);
    expect(a.coupon.Total + b.coupon.Total).toBe(sold.Total);
    expect(b.coupon.TaxGroups.map((g) => [g.TotalForTax, g.TotalTax])).toEqual([[87n, 15n]]);
  });

  it("the other order of sizes gives the same total VAT", () => {
    const three = cashSale([{ name: "Oddity", quantity: 3, unitPriceE4: 10_200, vat: "E" }]); // 306 c, VAT 47
    expect(three.TotalTax).toBe(47n);
    let already: ReturnedAmount[] = [];
    let vat = 0n;
    for (const [n, q] of [2, 1].entries()) {
      const r = buildReturn(three, [{ itemIndex: 0, quantity: q }], { ...rctx({ couponId: 2000 + n }), payments: cash(planReturn(three, [{ itemIndex: 0, quantity: q }], returns(already)).totalMinor) }, { earlierCorrections: returns(already) });
      already = [...already, ...r.lines];
      vat += r.coupon.TotalTax;
    }
    expect(vat).toBe(47n);
  });
});

describe("units worth less than a cent", () => {
  // 3 x 50 e4 = 150 e4 = 1.5 c -> 2 c: the units refund 1 c, 1 c and 0 c.
  const sold = cashSale([{ name: "Sip", quantity: 3, unitPriceE4: 50, vat: "C" }, { name: "Tea", quantity: 1, unitPriceE4: 10_000, vat: "C" }]);

  it("the last unit can be returned as a 0 c line, together with a line that refunds money", () => {
    expect(sold.Total).toBe(102n);
    let already: ReturnedAmount[] = [];
    for (const [n, expected] of [1, 1].entries()) {
      const r = buildReturn(sold, [{ itemIndex: 0, quantity: 1 }], { ...rctx({ couponId: 2000 + n }), payments: cash(expected) }, { earlierCorrections: returns(already) });
      already = [...already, ...r.lines];
    }
    expect(already.map((l) => l.totalMinor)).toEqual([1, 1]);
    const closing = buildReturn(sold, [{ itemIndex: 0, quantity: 1 }, { itemIndex: 1, quantity: 1 }], { ...rctx({ couponId: 2002 }), payments: cash(100) }, { earlierCorrections: returns(already) });
    expect(closing.coupon.Items.map((i) => [i.Name, i.Quantity, i.Total])).toEqual([["Sip", 1, 0n], ["Tea", 1, 100n]]);
    expect(closing.lines.map((l) => l.totalMinor)).toEqual([0, 100]);
    already = [...already, ...closing.lines];
    expect(() => planReturn(sold, [{ itemIndex: 0, quantity: 1 }], returns(already))).toThrow(/cannot return 4/);
  });

  it("on its own a 0 c return cannot be paid out", () => {
    const already = [{ itemIndex: 0, quantity: 2, totalMinor: 2, vatMinor: 0 }];
    expect(planReturn(sold, [{ itemIndex: 0, quantity: 1 }], returns(already)).totalMinor).toBe(0);
    expect(() => buildReturn(sold, [{ itemIndex: 0, quantity: 1 }], { ...rctx(), payments: cash(1) }, { earlierCorrections: returns(already) })).toThrow(/refunds 0 c/);
  });
});

describe("money across several returns", () => {
  const odd = cashSale([{ name: "Oddity", quantity: 2, unitPriceE4: 1250, vat: "E" }]);

  it("2 x 1250 e4 = 25 c returned 1 then 1 refunds 25 c, not 26", () => {
    expect(odd.Total).toBe(25n);
    const a = buildReturn(odd, [{ itemIndex: 0, quantity: 1 }], { ...rctx({ couponId: 2000 }), payments: cash(13) }, { earlierCorrections: [] });
    const b = buildReturn(odd, [{ itemIndex: 0, quantity: 1 }], { ...rctx({ couponId: 2001 }), payments: cash(12) }, { earlierCorrections: returns([...a.lines]) });
    expect([a.coupon.Total, b.coupon.Total]).toEqual([13n, 12n]);
    expect(b.coupon.Items[0]).toMatchObject({ Quantity: 1, Price: 1250n, Total: 12n });
  });

  it("a partial return is capped by the money left on the line", () => {
    const three = cashSale([{ name: "Thirds", quantity: 3, unitPriceE4: 3333, vat: "C" }]); // 100 c
    const already = [{ itemIndex: 0, quantity: 1, totalMinor: 80, vatMinor: 0 }];
    const capped = buildReturn(three, [{ itemIndex: 0, quantity: 1 }], { ...rctx({ couponId: 2009 }), payments: cash(20) }, { earlierCorrections: returns(already) });
    expect(capped.coupon.Total).toBe(20n);
    expect(() => buildReturn(three, [{ itemIndex: 0, quantity: 1 }], { ...rctx({ couponId: 2009 }), payments: cash(33) }, { earlierCorrections: returns(already) })).toThrow(/payments total/);
  });
});
