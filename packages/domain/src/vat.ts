import { assertSafeInt, divRoundHalfAwayFromZero } from "./money.ts";

/**
 * Kosovo VAT letters on a fiscal receipt. Prices include VAT.
 * A exempt, C 0 %, D 8 %, E 18 %. (B is not used here.)
 */
export const VAT_LETTERS = ["A", "C", "D", "E"] as const;
export type VatLetter = (typeof VAT_LETTERS)[number];

/** Rate in whole percent per letter. */
export const VAT_RATE_PERCENT: Readonly<Record<VatLetter, number>> = {
  A: 0,
  C: 0,
  D: 8,
  E: 18,
};

/**
 * VAT contained in a gross (VAT-inclusive) amount: gross * rate / (100 + rate),
 * rounded half away from zero to the unit of `gross`. Works for e4 or minor alike.
 */
export function vatFromGross(gross: number, letter: VatLetter): number {
  assertSafeInt(gross, "gross");
  const rate = VAT_RATE_PERCENT[letter];
  if (rate === undefined) throw new RangeError(`unknown VAT letter ${String(letter)}`);
  return divRoundHalfAwayFromZero(assertSafeInt(gross * rate, "gross * rate"), 100 + rate);
}

export interface BillLine {
  /** Whole units only. */
  quantity: number;
  /** Gross (VAT-inclusive) unit price in e4. */
  unitPriceE4: number;
  vat: VatLetter;
}

export interface VatTotal {
  letter: VatLetter;
  /** Sum of line gross amounts, e4. */
  grossE4: number;
  /** VAT contained in the gross, e4. */
  vatE4: number;
  /** grossE4 - vatE4. */
  netE4: number;
}

export type VatRounding = "perGroup" | "perLine";

export function lineGrossE4(line: BillLine): number {
  assertSafeInt(line.quantity, "quantity");
  assertSafeInt(line.unitPriceE4, "unitPriceE4");
  return assertSafeInt(line.quantity * line.unitPriceE4, "line gross");
}

/**
 * Totals per VAT letter for a list of lines, in letter order, only letters that occur.
 *
 * PROVISIONAL (open question Q7 for ATK): whether ATK rounds VAT per line or per
 * tax group is unknown. `perGroup` (default) computes VAT once on each letter's gross
 * total; `perLine` rounds each line's VAT and sums them. They can differ by a few e4.
 */
export function totalsByVatLetter(lines: readonly BillLine[], rounding: VatRounding = "perGroup"): VatTotal[] {
  const gross = new Map<VatLetter, number>();
  const vat = new Map<VatLetter, number>();
  for (const line of lines) {
    const g = lineGrossE4(line);
    gross.set(line.vat, assertSafeInt((gross.get(line.vat) ?? 0) + g, "group gross"));
    if (rounding === "perLine") {
      vat.set(line.vat, assertSafeInt((vat.get(line.vat) ?? 0) + vatFromGross(g, line.vat), "group vat"));
    }
  }
  const totals: VatTotal[] = [];
  for (const letter of VAT_LETTERS) {
    const grossE4 = gross.get(letter);
    if (grossE4 === undefined) continue;
    const vatE4 = rounding === "perLine" ? (vat.get(letter) ?? 0) : vatFromGross(grossE4, letter);
    totals.push({ letter, grossE4, vatE4, netE4: grossE4 - vatE4 });
  }
  return totals;
}
