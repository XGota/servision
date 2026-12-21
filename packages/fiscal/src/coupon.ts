import { assertSafeInt, VAT_LETTERS, type VatRounding } from "@servision/domain";
import { computeFiscalTotals, type FiscalLineInput, type FiscalTotals } from "./totals.ts";

/** Name, whole quantity, gross unit price in e4 (as in @servision/domain's BillLine) and VAT letter. */
export type CouponLineInput = FiscalLineInput;

/**
 * What goes into a receipt before it is numbered, journalled and signed. Not the protobuf
 * PosCoupon: that is `buildPosCoupon`, which takes these lines and totals.
 */
export interface CouponDraft {
  lines: readonly CouponLineInput[];
  /** VAT rounding mode the totals were computed with. PROVISIONAL, open question Q7. */
  vatRounding: VatRounding;
  /** Cents. Exactly the totals of the PosCoupon built from this draft (`computeFiscalTotals`). */
  totals: FiscalTotals;
}

/**
 * Builds a draft from bill lines. Totals come from `computeFiscalTotals` (cents, per-line
 * VAT unless `vatRounding` says otherwise); `buildPosCoupon` uses the same function.
 */
export function buildCouponDraft(lines: readonly CouponLineInput[], vatRounding: VatRounding = "perLine"): CouponDraft {
  if (lines.length === 0) throw new RangeError("a coupon needs at least one line");
  for (const line of lines) {
    if (line.name.trim() === "") throw new RangeError("line name must not be empty");
    assertSafeInt(line.quantity, `quantity of ${line.name}`);
    if (line.quantity < 1) throw new RangeError(`quantity of ${line.name} must be at least 1`);
    assertSafeInt(line.unitPriceE4, `unitPriceE4 of ${line.name}`);
    if (line.unitPriceE4 < 0) throw new RangeError(`unitPriceE4 of ${line.name} must not be negative`);
    if (line.totalMinor !== undefined) {
      assertSafeInt(line.totalMinor, `totalMinor of ${line.name}`);
      if (line.totalMinor < 0) throw new RangeError(`totalMinor of ${line.name} must not be negative`);
    }
    if (line.vatMinor !== undefined) {
      assertSafeInt(line.vatMinor, `vatMinor of ${line.name}`);
      if (line.vatMinor < 0) throw new RangeError(`vatMinor of ${line.name} must not be negative`);
    }
    if (!VAT_LETTERS.includes(line.vat)) throw new RangeError(`unknown VAT letter ${String(line.vat)} on ${line.name}`);
  }
  const frozen = lines.map((l) =>
    Object.freeze({
      name: l.name,
      quantity: l.quantity,
      unitPriceE4: l.unitPriceE4,
      vat: l.vat,
      ...(l.totalMinor === undefined ? {} : { totalMinor: l.totalMinor }),
      ...(l.vatMinor === undefined ? {} : { vatMinor: l.vatMinor }),
    }),
  );
  return { lines: frozen, vatRounding, totals: computeFiscalTotals(frozen, vatRounding) };
}
