import { vatFromGross, VAT_LETTERS } from "@servision/domain";
import { describe, expect, it } from "vitest";
import { PaymentType, type PosCoupon } from "./atk-coupon.ts";
import type { CouponLineInput } from "./coupon.ts";
import { context, returns, sale } from "./receipt-fixtures.ts";
import { buildCancel, buildReturn, planReturn, type ReturnedAmount } from "./reversal.ts";
import { computeFiscalTotals } from "./totals.ts";

/** Small seeded PRNG, so a failure can be reproduced from the seed in the test name. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = ["Espresso", "Espresso", "Cola", "Bread"]; // repeats on purpose: identical lines
const PRICES = [0, 1, 7, 50, 99, 100, 1250, 3333, 10_000, 10_200, 12_345, 30_001];

function randomLines(rnd: () => number): CouponLineInput[] {
  const int = (n: number) => Math.floor(rnd() * n);
  const count = 1 + int(5);
  return Array.from({ length: count }, () => ({
    name: NAMES[int(NAMES.length)]!,
    quantity: 1 + int(5),
    unitPriceE4: PRICES[int(PRICES.length)]!,
    vat: VAT_LETTERS[int(VAT_LETTERS.length)]!,
  }));
}

function rctx(couponId: number) {
  const { type: _t, referenceNo: _r, payments: _p, ...rest } = context({ couponId });
  return rest;
}

describe("returns of a random sale never refund more than it collected, and exactly it at full return", () => {
  for (let seed = 1; seed <= 300; seed++) {
    it(`seed ${seed}`, () => {
      const rnd = mulberry32(seed);
      const int = (n: number) => Math.floor(rnd() * n);
      const lines = randomLines(rnd);
      const totalMinor = computeFiscalTotals(lines).totalMinor;
      if (totalMinor === 0) return; // a sale needs money to be paid
      const sold = sale({ payments: [{ type: PaymentType.Cash, amountMinor: totalMinor }] }, lines);

      // Sale figures per line.
      const lineTotal = sold.Items.map((i) => Number(i.Total));
      const lineVat = sold.Items.map((i, k) => vatFromGross(lineTotal[k]!, lines[k]!.vat));
      const left = lines.map((l) => l.quantity);

      let already: ReturnedAmount[] = [];
      const coupons: PosCoupon[] = [];
      for (let step = 0; step < 14 && left.some((u) => u > 0); step++) {
        // a random non-empty request
        const request = left.flatMap((u, itemIndex) => (u > 0 && rnd() < 0.6 ? [{ itemIndex, quantity: 1 + int(u) }] : []));
        if (request.length === 0) continue;
        const plan = planReturn(sold, request, returns(already));
        if (plan.totalMinor === 0) {
          expect(() => buildReturn(sold, request, { ...rctx(3000 + step), payments: [{ type: PaymentType.Cash, amountMinor: 1 }] }, { earlierCorrections: returns(already) })).toThrow(/refunds 0 c/);
          continue;
        }
        const result = buildReturn(
          sold,
          request,
          { ...rctx(3000 + step), payments: [{ type: PaymentType.Cash, amountMinor: plan.totalMinor }] },
          { earlierCorrections: returns(already) },
        );
        // the coupon says what the plan says, and is consistent (buildPosCoupon asserts the sums)
        expect(result.lines).toEqual(plan.lines);
        expect(Number(result.coupon.Total)).toBe(plan.totalMinor);
        expect(Number(result.coupon.TotalTax)).toBe(plan.totalVatMinor);
        for (const g of result.coupon.TaxGroups) expect(g.TotalForTax >= 0n && g.TotalTax >= 0n).toBe(true);
        result.coupon.Items.forEach((item, k) => {
          const l = result.lines[k]!;
          expect([Number(item.Quantity), Number(item.Total)]).toEqual([l.quantity, l.totalMinor]);
          expect(l.vatMinor).toBeLessThanOrEqual(l.totalMinor);
        });
        coupons.push(result.coupon);
        already = [...already, ...result.lines];
        for (const l of result.lines) left[l.itemIndex]! -= l.quantity;

        // Invariant after every return, per sale line: cumulative units, gross and VAT within the sale line.
        sold.Items.forEach((item, k) => {
          const mine = already.filter((a) => a.itemIndex === k);
          const units = mine.reduce((a, b) => a + b.quantity, 0);
          const gross = mine.reduce((a, b) => a + b.totalMinor, 0);
          const vat = mine.reduce((a, b) => a + b.vatMinor, 0);
          expect(units).toBeLessThanOrEqual(item.Quantity);
          expect(gross).toBeLessThanOrEqual(lineTotal[k]!);
          expect(vat).toBeLessThanOrEqual(lineVat[k]!);
          if (units === item.Quantity) {
            expect(gross).toBe(lineTotal[k]);
            expect(vat).toBe(lineVat[k]);
          }
        });
        // ... and for the whole sale.
        expect(coupons.reduce((a, c) => a + c.Total, 0n)).toBeLessThanOrEqual(sold.Total);
        expect(coupons.reduce((a, c) => a + c.TotalTax, 0n)).toBeLessThanOrEqual(sold.TotalTax);
      }

      // Finish: return whatever is left. Lines worth 0 c ride along with a line that refunds money.
      const rest = left.flatMap((u, itemIndex) => (u > 0 ? [{ itemIndex, quantity: u }] : []));
      if (rest.length > 0) {
        const plan = planReturn(sold, rest, returns(already));
        if (plan.totalMinor > 0) {
          const result = buildReturn(sold, rest, { ...rctx(3999), payments: [{ type: PaymentType.Cash, amountMinor: plan.totalMinor }] }, { earlierCorrections: returns(already) });
          coupons.push(result.coupon);
          already = [...already, ...result.lines];
          for (const l of rest) left[l.itemIndex] = 0;
        }
      }
      if (left.every((u) => u === 0)) {
        // Full return: gross and VAT equal the sale's, in total and per VAT letter.
        expect(coupons.reduce((a, c) => a + c.Total, 0n)).toBe(sold.Total);
        expect(coupons.reduce((a, c) => a + c.TotalTax, 0n)).toBe(sold.TotalTax);
        expect(coupons.reduce((a, c) => a + c.TotalNoTax, 0n)).toBe(sold.TotalNoTax);
        for (const g of sold.TaxGroups) {
          const mine = coupons.flatMap((c) => c.TaxGroups).filter((x) => x.TaxRate === g.TaxRate);
          expect(mine.reduce((a, x) => a + x.TotalForTax, 0n)).toBe(g.TotalForTax);
          expect(mine.reduce((a, x) => a + x.TotalTax, 0n)).toBe(g.TotalTax);
        }
        // and nothing more can come back
        expect(() => planReturn(sold, [{ itemIndex: 0, quantity: 1 }], returns(already))).toThrow(/cannot return/);
      }
    });
  }

  it("a cancel after returns refunds exactly what is left; a return after a cancel is refused (random sales)", () => {
    let checked = 0;
    for (let seed = 2000; seed < 2300; seed++) {
      const rnd = mulberry32(seed);
      const lines = randomLines(rnd);
      const totalMinor = computeFiscalTotals(lines).totalMinor;
      if (totalMinor === 0) continue;
      const sold = sale({ payments: [{ type: PaymentType.Cash, amountMinor: totalMinor }] }, lines);
      // one random partial return (the first line with money, some units), then cancel
      const k = lines.findIndex((_, i) => Number(sold.Items[i]!.Total) > 0);
      const request = [{ itemIndex: k, quantity: 1 + Math.floor(rnd() * lines[k]!.quantity) }];
      const plan = planReturn(sold, request, []);
      if (plan.totalMinor === 0) continue;
      const back = buildReturn(sold, request, { ...rctx(5000), payments: [{ type: PaymentType.Cash, amountMinor: plan.totalMinor }] }, { earlierCorrections: [] });
      const earlier = returns(back.lines);
      const ctx = { ...rctx(5001), reason: "x", payments: [{ type: PaymentType.Cash, amountMinor: Number(sold.Total) - plan.totalMinor }] };
      if (plan.totalMinor === Number(sold.Total)) {
        expect(() => buildCancel(sold, ctx, { earlierCorrections: earlier })).toThrow(/nothing left|0 c/);
        continue;
      }
      let cancel: PosCoupon;
      try {
        cancel = buildCancel(sold, ctx, { earlierCorrections: earlier });
      } catch (e) {
        expect((e as Error).message).toMatch(/0 c/); // what is left is only 0 c units
        continue;
      }
      checked++;
      // return + cancel = the sale, in gross, VAT and net
      expect(back.coupon.Total + cancel.Total).toBe(sold.Total);
      expect(back.coupon.TotalTax + cancel.TotalTax).toBe(sold.TotalTax);
      expect(back.coupon.TotalNoTax + cancel.TotalNoTax).toBe(sold.TotalNoTax);
      // the sale is closed
      const closed = [...earlier, { type: "cancel" as const }];
      expect(() => planReturn(sold, [{ itemIndex: k, quantity: 1 }], closed)).toThrow(/already cancelled/);
      expect(() => buildCancel(sold, ctx, { earlierCorrections: closed })).toThrow(/already cancelled/);
    }
    expect(checked).toBeGreaterThan(50);
  });

  it("cancel first, then any return is refused; a full return first, then a cancel is refused (random sales)", () => {
    for (let seed = 3000; seed < 3200; seed++) {
      const rnd = mulberry32(seed);
      const lines = randomLines(rnd);
      const totalMinor = computeFiscalTotals(lines).totalMinor;
      if (totalMinor === 0) continue;
      const sold = sale({ payments: [{ type: PaymentType.Cash, amountMinor: totalMinor }] }, lines);
      const all = lines.map((l, itemIndex) => ({ itemIndex, quantity: l.quantity }));
      buildCancel(sold, { ...rctx(5001), reason: "x" }, { earlierCorrections: [] });
      expect(() => planReturn(sold, all, [{ type: "cancel" }])).toThrow(/already cancelled/);
      const full = buildReturn(sold, all, { ...rctx(5000), payments: [{ type: PaymentType.Cash, amountMinor: totalMinor }] }, { earlierCorrections: [] });
      expect(() => buildCancel(sold, { ...rctx(5002), reason: "x", payments: [{ type: PaymentType.Cash, amountMinor: totalMinor }] }, { earlierCorrections: returns(full.lines) })).toThrow(/nothing left/);
    }
  });

  it("a return of everything in one go, and a cancel, reproduce the sale for random sales", () => {
    for (let seed = 1000; seed < 1200; seed++) {
      const rnd = mulberry32(seed);
      const lines = randomLines(rnd);
      const totalMinor = computeFiscalTotals(lines).totalMinor;
      if (totalMinor === 0) continue;
      const sold = sale({ payments: [{ type: PaymentType.Cash, amountMinor: totalMinor }] }, lines);
      const all = lines.map((l, itemIndex) => ({ itemIndex, quantity: l.quantity }));
      const full = buildReturn(sold, all, { ...rctx(4000), payments: [{ type: PaymentType.Cash, amountMinor: totalMinor }] }, { earlierCorrections: [] }).coupon;
      expect([full.Total, full.TotalTax, full.TotalNoTax]).toEqual([sold.Total, sold.TotalTax, sold.TotalNoTax]);
      expect(full.TaxGroups).toEqual(sold.TaxGroups);
      const cancel = buildCancel(sold, { ...rctx(4001), reason: "x" }, { earlierCorrections: [] });
      expect([cancel.Total, cancel.TotalTax]).toEqual([sold.Total, sold.TotalTax]);
    }
  });
});
