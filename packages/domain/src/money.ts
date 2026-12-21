/**
 * Money is always an integer `number` (checked with Number.isSafeInteger), never a float.
 *
 * - `e4`: units of EUR 0.0001, the precision ATK's fiscal API uses for unit prices.
 * - `minor`: cents (EUR 0.01), the unit amounts are totalled, split and printed in.
 *
 * 1 minor = 100 e4.
 *
 * PROVISIONAL: rounding half away from zero to the cent is an assumption. Where ATK
 * rounds (per line or per tax group, and in which direction) is an open question (Q7, to
 * be answered by ATK). Revisit `e4ToMinor` and `vat.ts` once Q7 is answered.
 */

export const E4_PER_MINOR = 100;

/** Throws unless `value` is a safe integer. Returns it, so it can wrap expressions. */
export function assertSafeInt(value: number, what = "amount"): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${what} must be a safe integer, got ${value}`);
  }
  return value;
}

/**
 * Integer division rounded half away from zero (2.5 -> 3, -2.5 -> -3).
 * `denominator` must be a positive integer.
 */
export function divRoundHalfAwayFromZero(numerator: number, denominator: number): number {
  assertSafeInt(numerator, "numerator");
  assertSafeInt(denominator, "denominator");
  if (denominator <= 0) {
    throw new RangeError(`denominator must be positive, got ${denominator}`);
  }
  const abs = Math.abs(numerator);
  // Rounding half up on the magnitude is half away from zero once the sign is restored.
  const doubled = assertSafeInt(2 * abs + denominator, "rounding intermediate");
  const quotient = Math.floor(doubled / (2 * denominator));
  // `quotient === 0` check avoids returning -0, which Object.is distinguishes from 0.
  return numerator < 0 && quotient !== 0 ? -quotient : quotient;
}

/** Cents to e4. Exact. */
export function minorToE4(minor: number): number {
  assertSafeInt(minor, "minor");
  return assertSafeInt(minor * E4_PER_MINOR, "e4");
}

/** e4 to cents, rounding half away from zero to the cent. PROVISIONAL (Q7). */
export function e4ToMinor(e4: number): number {
  return divRoundHalfAwayFromZero(e4, E4_PER_MINOR);
}

/** Splits a minor amount into signed euros and cents text, e.g. 334 -> "3.34". For display and tests. */
export function formatMinor(minor: number): string {
  assertSafeInt(minor, "minor");
  const abs = Math.abs(minor);
  const euros = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, "0");
  return `${minor < 0 ? "-" : ""}${euros}.${cents}`;
}
