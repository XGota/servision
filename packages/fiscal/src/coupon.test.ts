import { describe, expect, it } from "vitest";
import { minorToE4 } from "@servision/domain";
import { buildPosCoupon, CouponType, PaymentType, type CouponContext } from "./atk-coupon.ts";
import { buildCouponDraft, type CouponLineInput } from "./coupon.ts";
import { computeFiscalTotals } from "./totals.ts";

const lines: CouponLineInput[] = [
  { name: "Espresso", quantity: 2, unitPriceE4: minorToE4(120), vat: "E" },
  { name: "Bread", quantity: 1, unitPriceE4: minorToE4(50), vat: "D" },
  { name: "Cola", quantity: 3, unitPriceE4: minorToE4(200), vat: "E" },
];

function ctx(totalMinor: number): CouponContext {
  return {
    businessId: 811234567,
    branchId: 1,
    posId: 2,
    applicationId: 77,
    couponId: 1001,
    verificationNo: "NUIKF-1",
    type: CouponType.Sale,
    operatorId: "op1",
    location: "Prishtine",
    payments: [{ type: PaymentType.Cash, amountMinor: totalMinor }],
    clock: () => 1_700_000_000_000,
  };
}

/** The draft's totals as the PosCoupon states them. */
function couponFigures(draft: ReturnType<typeof buildCouponDraft>) {
  const pos = buildPosCoupon(draft, ctx(draft.totals.totalMinor));
  return {
    total: Number(pos.Total),
    totalTax: Number(pos.TotalTax),
    totalNoTax: Number(pos.TotalNoTax),
    groups: pos.TaxGroups.map((g) => ({ letter: g.TaxRate, net: Number(g.TotalForTax), vat: Number(g.TotalTax) })),
    items: pos.Items.map((i) => Number(i.Total)),
  };
}

function expectDraftEqualsCoupon(draft: ReturnType<typeof buildCouponDraft>): void {
  const c = couponFigures(draft);
  expect(draft.totals.totalMinor).toBe(c.total);
  expect(draft.totals.totalTaxMinor).toBe(c.totalTax);
  expect(draft.totals.totalNoTaxMinor).toBe(c.totalNoTax);
  expect(draft.totals.groups.map((g) => ({ letter: g.letter, net: g.netMinor, vat: g.vatMinor }))).toEqual(c.groups);
  expect([...draft.totals.lineTotalsMinor]).toEqual(c.items);
}

describe("buildCouponDraft", () => {
  it("defaults to per-line VAT and has cents-level totals", () => {
    const draft = buildCouponDraft(lines);
    expect(draft.vatRounding).toBe("perLine");
    // E: 2*1.20 + 3*2.00 = 8.40 gross; D: 0.50
    expect(draft.totals.groups.map((g) => [g.letter, g.grossMinor])).toEqual([
      ["D", 50],
      ["E", 840],
    ]);
    expect(draft.totals.totalMinor).toBe(890);
    expect([...draft.totals.lineTotalsMinor]).toEqual([240, 50, 600]);
  });

  it("keeps net = gross - vat per letter and sums them to the totals", () => {
    const { totals } = buildCouponDraft(lines);
    for (const g of totals.groups) expect(g.netMinor).toBe(g.grossMinor - g.vatMinor);
    expect(totals.totalTaxMinor).toBe(totals.groups.reduce((a, g) => a + g.vatMinor, 0));
    expect(totals.totalNoTaxMinor).toBe(totals.totalMinor - totals.totalTaxMinor);
  });

  it("totals equal the PosCoupon's in both rounding modes", () => {
    expectDraftEqualsCoupon(buildCouponDraft(lines));
    expectDraftEqualsCoupon(buildCouponDraft(lines, "perGroup"));
  });

  it("exposes and applies the chosen VAT rounding mode", () => {
    const three: CouponLineInput[] = [1, 2, 3].map((i) => ({ name: `Item ${i}`, quantity: 1, unitPriceE4: 10_000, vat: "E" }));
    const perLine = buildCouponDraft(three, "perLine");
    const perGroup = buildCouponDraft(three, "perGroup");
    expect(perLine.vatRounding).toBe("perLine");
    expect(perGroup.vatRounding).toBe("perGroup");
    expect(perLine.totals.totalTaxMinor).toBe(45); // 3 x round(15.25)
    expect(perGroup.totals.totalTaxMinor).toBe(46); // round(45.76)
    expect(perLine.totals.totalMinor).toBe(perGroup.totals.totalMinor);
    expectDraftEqualsCoupon(perLine);
    expectDraftEqualsCoupon(perGroup);
  });

  // The two divergences the old e4-level totals had.
  it("VAT: ATK's example gives 1.61 (per line), not the e4-level 1.60", () => {
    const example: CouponLineInput[] = [
      { name: "Item 2", quantity: 2, unitPriceE4: 30000, vat: "E" }, // 600
      { name: "Item 4", quantity: 3, unitPriceE4: 15000, vat: "E" }, // 450
    ];
    const draft = buildCouponDraft(example);
    expect(draft.totals.groups[0]).toMatchObject({ letter: "E", grossMinor: 1050, vatMinor: 161, netMinor: 889 });
    expect(couponFigures(draft).groups).toEqual([{ letter: "E", net: 889, vat: 161 }]);
    expect(buildCouponDraft(example, "perGroup").totals.groups[0]?.vatMinor).toBe(160);
  });

  it("3 x 3333 e4 is 1.00 on one line and 0.99 on three, as on the coupon", () => {
    const one = buildCouponDraft([{ name: "x", quantity: 3, unitPriceE4: 3333, vat: "E" }]);
    expect(one.totals.totalMinor).toBe(100);
    expectDraftEqualsCoupon(one);
    const three = buildCouponDraft([1, 2, 3].map((i) => ({ name: `x${i}`, quantity: 1, unitPriceE4: 3333, vat: "E" as const })));
    expect(three.totals.totalMinor).toBe(99);
    expectDraftEqualsCoupon(three);
  });

  it("buildPosCoupon ignores a tampered draft.totals", () => {
    const draft = buildCouponDraft(lines);
    const forged = { ...draft, totals: { ...draft.totals, totalMinor: 1, totalTaxMinor: 0, totalNoTaxMinor: 1 } };
    expect(buildPosCoupon(forged, ctx(890)).Total).toBe(890n);
  });

  it("computeFiscalTotals is what the draft holds", () => {
    expect(buildCouponDraft(lines).totals).toEqual(computeFiscalTotals(lines, "perLine"));
  });

  it("a line may state its own total and VAT (the closing line of a return); the groups follow", () => {
    const draft = buildCouponDraft([{ name: "x", quantity: 1, unitPriceE4: 10_200, vat: "E", totalMinor: 90, vatMinor: 13 }]);
    expect(draft.totals).toMatchObject({ totalMinor: 90, totalTaxMinor: 13, totalNoTaxMinor: 77 });
    expect(draft.totals.groups[0]).toMatchObject({ grossMinor: 90, vatMinor: 13, netMinor: 77 });
    expectDraftEqualsCoupon(draft);
    const base = { name: "x", quantity: 1, unitPriceE4: 10_200, vat: "E" } as const;
    expect(() => buildCouponDraft([{ ...base, totalMinor: -1 }])).toThrow(RangeError);
    expect(() => buildCouponDraft([{ ...base, vatMinor: -1 }])).toThrow(RangeError);
    expect(() => buildCouponDraft([{ ...base, totalMinor: 10, vatMinor: 11 }])).toThrow(RangeError);
  });

  it("copies the lines, so later edits to the input do not change the draft", () => {
    const input = lines.map((l) => ({ ...l }));
    const draft = buildCouponDraft(input);
    input[0]!.quantity = 99;
    expect(draft.lines[0]?.quantity).toBe(2);
  });

  it("rejects empty bills and bad lines", () => {
    const ok = lines[0]!;
    expect(() => buildCouponDraft([])).toThrow(RangeError);
    expect(() => buildCouponDraft([{ ...ok, name: " " }])).toThrow(RangeError);
    expect(() => buildCouponDraft([{ ...ok, quantity: 0 }])).toThrow(RangeError);
    expect(() => buildCouponDraft([{ ...ok, quantity: 1.5 }])).toThrow(RangeError);
    expect(() => buildCouponDraft([{ ...ok, unitPriceE4: -1 }])).toThrow(RangeError);
    expect(() => buildCouponDraft([{ ...ok, unitPriceE4: 0.5 }])).toThrow(RangeError);
    expect(() => buildCouponDraft([{ ...ok, vat: "B" as never }])).toThrow(RangeError);
  });
});
