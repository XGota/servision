import { describe, expect, it } from "vitest";
import { e4ToMinor, minorToE4 } from "./money.ts";
import { totalsByVatLetter, VAT_RATE_PERCENT, vatFromGross, type BillLine } from "./vat.ts";

describe("VAT letters", () => {
  it("maps A exempt, C 0%, D 8%, E 18%", () => {
    expect(VAT_RATE_PERCENT).toEqual({ A: 0, C: 0, D: 8, E: 18 });
  });
});

describe("vatFromGross (gross * rate / (100 + rate))", () => {
  it("is zero for exempt and 0%", () => {
    expect(vatFromGross(minorToE4(1000), "A")).toBe(0);
    expect(vatFromGross(minorToE4(1000), "C")).toBe(0);
  });

  it("extracts 8% from a gross amount", () => {
    // 1.08 gross contains 0.08 VAT
    expect(vatFromGross(minorToE4(108), "D")).toBe(minorToE4(8));
  });

  it("extracts 18% from a gross amount", () => {
    // 1.18 gross contains 0.18 VAT
    expect(vatFromGross(minorToE4(118), "E")).toBe(minorToE4(18));
    // 10.00 * 18 / 118 = 1.5254... -> 1.5254 in e4
    expect(vatFromGross(100_000, "E")).toBe(15_254);
  });

  it("rounds half away from zero in the unit of the input", () => {
    // 1 * 18 / 118 = 0.15 -> 0; 4 * 18 / 118 = 0.61 -> 1; 3 * 8 / 108 = 0.22 -> 0
    expect(vatFromGross(1, "E")).toBe(0);
    expect(vatFromGross(4, "E")).toBe(1);
    expect(vatFromGross(-4, "E")).toBe(-1);
    // 13 * 8 / 108 = 0.96 -> 1
    expect(vatFromGross(13, "D")).toBe(1);
  });

  it("rejects non-integers", () => {
    expect(() => vatFromGross(1.5, "E")).toThrow(RangeError);
  });
});

describe("totalsByVatLetter", () => {
  const lines: BillLine[] = [
    { quantity: 2, unitPriceE4: 25_000, vat: "E" }, // 2 x 2.50 = 5.00
    { quantity: 1, unitPriceE4: 31_000, vat: "E" }, // 3.10
    { quantity: 3, unitPriceE4: 12_000, vat: "D" }, // 3 x 1.20 = 3.60
    { quantity: 1, unitPriceE4: 5_000, vat: "A" }, // 0.50
  ];

  it("totals gross, VAT and net per letter in letter order", () => {
    const totals = totalsByVatLetter(lines);
    expect(totals.map((t) => t.letter)).toEqual(["A", "D", "E"]);
    const byLetter = Object.fromEntries(totals.map((t) => [t.letter, t]));
    expect(byLetter.A).toEqual({ letter: "A", grossE4: 5_000, vatE4: 0, netE4: 5_000 });
    // D: 3.60 * 8 / 108 = 0.2667
    expect(byLetter.D).toEqual({ letter: "D", grossE4: 36_000, vatE4: 2_667, netE4: 33_333 });
    // E: 8.10 * 18 / 118 = 1.2356
    expect(byLetter.E).toEqual({ letter: "E", grossE4: 81_000, vatE4: 12_356, netE4: 68_644 });
  });

  it("gross equals vat plus net for every letter", () => {
    for (const t of totalsByVatLetter(lines)) {
      expect(t.vatE4 + t.netE4).toBe(t.grossE4);
    }
  });

  it("gross across letters equals the bill total", () => {
    const sum = totalsByVatLetter(lines).reduce((acc, t) => acc + t.grossE4, 0);
    expect(sum).toBe(5_000 + 36_000 + 81_000);
    expect(e4ToMinor(sum)).toBe(1220);
  });

  it("returns nothing for no lines and omits unused letters", () => {
    expect(totalsByVatLetter([])).toEqual([]);
    expect(totalsByVatLetter([{ quantity: 1, unitPriceE4: 1000, vat: "C" }]).map((t) => t.letter)).toEqual(["C"]);
  });

  it("perGroup and perLine can differ (open question Q7)", () => {
    // three tiny lines whose per-line VAT rounds up
    const small: BillLine[] = Array.from({ length: 3 }, () => ({ quantity: 1, unitPriceE4: 4, vat: "E" as const }));
    // per line: 4*18/118 = 0.61 -> 1 each -> 3; per group: 12*18/118 = 1.83 -> 2
    expect(totalsByVatLetter(small, "perLine")[0]?.vatE4).toBe(3);
    expect(totalsByVatLetter(small, "perGroup")[0]?.vatE4).toBe(2);
  });

  it("rejects fractional quantity", () => {
    expect(() => totalsByVatLetter([{ quantity: 1.5, unitPriceE4: 1000, vat: "E" }])).toThrow(RangeError);
  });
});
