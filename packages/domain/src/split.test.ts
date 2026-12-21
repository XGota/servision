import { describe, expect, it } from "vitest";
import { splitEqual } from "./split.ts";

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("splitEqual", () => {
  it("splits EUR 10.00 in 3 as 3.34, 3.33, 3.33", () => {
    expect(splitEqual(1000, 3)).toEqual([334, 333, 333]);
  });

  it("gives leftover cents to the first parts", () => {
    expect(splitEqual(1001, 3)).toEqual([334, 334, 333]);
    expect(splitEqual(2, 5)).toEqual([1, 1, 0, 0, 0]);
  });

  it("splits evenly when it divides", () => {
    expect(splitEqual(900, 3)).toEqual([300, 300, 300]);
    expect(splitEqual(500, 1)).toEqual([500]);
    expect(splitEqual(0, 4)).toEqual([0, 0, 0, 0]);
  });

  it("always sums exactly to the total and parts differ by at most one cent", () => {
    for (const total of [0, 1, 7, 99, 1000, 12_345, 999_999]) {
      for (let n = 1; n <= 13; n++) {
        const parts = splitEqual(total, n);
        expect(parts).toHaveLength(n);
        expect(sum(parts)).toBe(total);
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
        expect(parts).toEqual([...parts].sort((a, b) => b - a));
      }
    }
  });

  it("splits a negative total (refund) symmetrically", () => {
    expect(splitEqual(-1000, 3)).toEqual([-334, -333, -333]);
    expect(sum(splitEqual(-1000, 3))).toBe(-1000);
    expect(splitEqual(-2, 4)).toEqual([-1, -1, 0, 0]); // toEqual treats -0 as unequal to 0
  });

  it("rejects zero or fractional parts and non-integer totals", () => {
    expect(() => splitEqual(1000, 0)).toThrow(RangeError);
    expect(() => splitEqual(1000, -2)).toThrow(RangeError);
    expect(() => splitEqual(1000, 2.5)).toThrow(RangeError);
    expect(() => splitEqual(10.5, 2)).toThrow(RangeError);
  });
});
