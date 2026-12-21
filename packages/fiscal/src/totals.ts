import { assertSafeInt, e4ToMinor, VAT_LETTERS, vatFromGross, VAT_RATE_PERCENT, type VatLetter, type VatRounding } from "@servision/domain";

/**
 * The one place fiscal totals are computed, in cents. `CouponDraft.totals`, the PosCoupon /
 * CitizenCoupon and the printed receipt all come from here, so they cannot disagree.
 *
 * Each line's total is `quantity x unitPriceE4` rounded to the cent (half away from zero): the
 * line is the unit of rounding, as on the PosCoupon (`CouponItem.Total`). Summing e4 first and
 * rounding at the end gives other cents (3 x 3333 e4 on one line is 1.00, three single lines
 * of 3333 e4 are 3 x 0.33 = 0.99), and that is not what ATK is sent.
 */

export interface FiscalLineInput {
  name: string;
  /** Whole units, at least 1. */
  quantity: number;
  /** Gross (VAT-inclusive) unit price in e4. */
  unitPriceE4: number;
  vat: VatLetter;
  /**
   * The line's total in cents when it is not `quantity x unitPriceE4` rounded: the closing
   * return of a partly refunded line, which refunds what is left of the sale line's total
   * (see reversal.ts). Omit it for everything else.
   */
  totalMinor?: number;
  /**
   * The line's VAT in cents when it is not `vatFromGross(line total)`: a return refunds VAT by the
   * same remainder rule as gross, so that the returns of a line never refund more VAT than the
   * sale collected. Used by `perLine` only; omit it for everything else.
   */
  vatMinor?: number;
}

export interface VatGroupTotal {
  letter: VatLetter;
  /** Percent, from @servision/domain. */
  ratePercent: number;
  /** Sum of the line totals of this letter, cents. */
  grossMinor: number;
  /** VAT contained in the gross, cents. */
  vatMinor: number;
  /** grossMinor - vatMinor: the PosCoupon's `TotalForTax`. */
  netMinor: number;
}

export interface FiscalTotals {
  vatRounding: VatRounding;
  /** Per input line, in order: quantity x unit price in cents. */
  lineTotalsMinor: readonly number[];
  /** Per VAT letter, only letters that occur, in letter order. */
  groups: readonly VatGroupTotal[];
  /** Sum of all lines, cents: the PosCoupon's `Total`. */
  totalMinor: number;
  /** `TotalTax`. */
  totalTaxMinor: number;
  /** `TotalNoTax` == totalMinor - totalTaxMinor. */
  totalNoTaxMinor: number;
}

/**
 * PROVISIONAL (Q7): `perLine` rounds each line's VAT and sums per letter, and
 * reproduces ATK's example coupon exactly; `perGroup` computes VAT once per letter.
 */
export function computeFiscalTotals(lines: readonly FiscalLineInput[], vatRounding: VatRounding = "perLine"): FiscalTotals {
  const gross = new Map<VatLetter, number>();
  const vat = new Map<VatLetter, number>();
  const lineTotalsMinor = lines.map((line) => {
    const total =
      line.totalMinor ?? e4ToMinor(assertSafeInt(line.quantity * line.unitPriceE4, `line total of ${line.name}`));
    assertSafeInt(total, `line total of ${line.name}`);
    gross.set(line.vat, assertSafeInt((gross.get(line.vat) ?? 0) + total, "group gross"));
    if (vatRounding === "perLine") {
      const lineVat = line.vatMinor ?? vatFromGross(total, line.vat);
      assertSafeInt(lineVat, `vat of ${line.name}`);
      if (lineVat < 0 || lineVat > total) throw new RangeError(`vat of ${line.name} must be between 0 and its total`);
      vat.set(line.vat, (vat.get(line.vat) ?? 0) + lineVat);
    }
    return total;
  });
  const groups: VatGroupTotal[] = [];
  let totalMinor = 0;
  let totalTaxMinor = 0;
  for (const letter of VAT_LETTERS) {
    const grossMinor = gross.get(letter);
    if (grossMinor === undefined) continue;
    const vatMinor = vatRounding === "perLine" ? (vat.get(letter) ?? 0) : vatFromGross(grossMinor, letter);
    groups.push({ letter, ratePercent: VAT_RATE_PERCENT[letter], grossMinor, vatMinor, netMinor: grossMinor - vatMinor });
    totalMinor += grossMinor;
    totalTaxMinor += vatMinor;
  }
  return { vatRounding, lineTotalsMinor, groups, totalMinor, totalTaxMinor, totalNoTaxMinor: totalMinor - totalTaxMinor };
}
