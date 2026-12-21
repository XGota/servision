import { describe, expect, it } from "vitest";
import { assertSafeInt, e4ToMinor, formatMinor, minorToE4 } from "./money.ts";

describe("money e4 <-> minor (rounding is provisional, Q7)", () => {
  it("converts cents to e4 exactly", () => {
    expect(minorToE4(1000)).toBe(100_000);
    expect(minorToE4(-1)).toBe(-100);
    expect(minorToE4(0)).toBe(0);
  });

  it("converts exact e4 to cents", () => {
    expect(e4ToMinor(100_000)).toBe(1000);
    expect(e4ToMinor(0)).toBe(0);
  });

  it("rounds half away from zero to the cent", () => {
    expect(e4ToMinor(49)).toBe(0);
    expect(e4ToMinor(50)).toBe(1);
    expect(e4ToMinor(149)).toBe(1);
    expect(e4ToMinor(150)).toBe(2);
    expect(e4ToMinor(-49)).toBe(0);
    expect(e4ToMinor(-50)).toBe(-1);
    expect(e4ToMinor(-150)).toBe(-2);
    expect(e4ToMinor(-151)).toBe(-2);
  });

  it("round-trips cents through e4", () => {
    for (const minor of [0, 1, 99, 100, 12345, -7, -12345]) {
      expect(e4ToMinor(minorToE4(minor))).toBe(minor);
    }
  });

  it("rejects non-integers and unsafe integers", () => {
    expect(() => e4ToMinor(1.5)).toThrow(RangeError);
    expect(() => minorToE4(0.1)).toThrow(RangeError);
    expect(() => e4ToMinor(Number.NaN)).toThrow(RangeError);
    expect(() => e4ToMinor(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
    expect(() => minorToE4(Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
    expect(() => assertSafeInt(Infinity)).toThrow(RangeError);
  });

  it("formats cents as euros", () => {
    expect(formatMinor(334)).toBe("3.34");
    expect(formatMinor(5)).toBe("0.05");
    expect(formatMinor(-1050)).toBe("-10.50");
  });
});
