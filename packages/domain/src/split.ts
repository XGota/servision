import { assertSafeInt } from "./money.ts";

/**
 * Splits `totalMinor` (cents) into `parts` parts that sum exactly to the total.
 * Leftover cents go one each to the first parts: 1000 in 3 -> [334, 333, 333].
 * A negative total (a refund) splits symmetrically: -1000 in 3 -> [-334, -333, -333].
 */
export function splitEqual(totalMinor: number, parts: number): number[] {
  assertSafeInt(totalMinor, "total");
  assertSafeInt(parts, "parts");
  if (parts < 1) throw new RangeError(`parts must be at least 1, got ${parts}`);
  const sign = totalMinor < 0 ? -1 : 1;
  const abs = Math.abs(totalMinor);
  const base = Math.floor(abs / parts);
  const leftover = abs % parts;
  // `|| 0` normalises -0 (a zero part of a negative total) to 0.
  return Array.from({ length: parts }, (_, i) => sign * (base + (i < leftover ? 1 : 0)) || 0);
}
