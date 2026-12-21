import { e4ToMinor, VAT_LETTERS, vatFromGross, type VatLetter, type VatRounding } from "@servision/domain";
import { buildPosCoupon, CouponType, type CouponContext, type PaymentInput, type PosCoupon } from "./atk-coupon.ts";
import { buildCouponDraft, type CouponLineInput } from "./coupon.ts";

/**
 * Cancel and Return coupons Both reference the original sale (`ReferenceNo` = its
 * CouponId, `Type` Cancel or Return), carry positive totals, and are checked against the
 * original's items, so a correction cannot say more than the sale did.
 */

/** Everything a `CouponContext` has except what the builder decides. */
export type ReversalContext = Omit<CouponContext, "type" | "referenceNo" | "payments"> & {
  /**
   * What is paid back. Optional for a cancel (the original payments are repeated); required for
   * a return. Must add up to the coupon total.
   */
  payments?: readonly PaymentInput[];
};

/** A cancel needs the reason (spec 25.11); it is printed on the receipt and kept in the journal entry. */
export type CancelContext = ReversalContext & { reason: string };

/**
 * A correction already issued against the original: every one recorded in the station's signed
 * journal counts, whatever its ATK status (queued, sent or rejected), because the money was paid out
 * when it was issued. A rejected correction stays in the list (it is to be fixed and resubmitted,
 * never dropped); only a correction that was never issued is absent. The station's own hash-chained
 * journal is the authority on which exist; the cloud copy is only a mirror. A return brings the
 * lines it refunded (`ReceiptJournalEntry.returned`, from `ReturnResult.lines`).
 */
export type EarlierCorrection = { type: "cancel" } | { type: "return"; lines: readonly ReturnedAmount[] };

export interface CancelOptions {
  /**
   * Every cancel and return already issued against this original. A cancel after a return refunds
   * only what is left; after a cancel, or after everything was returned, it throws. Required, so
   * that the caller has to look.
   */
  earlierCorrections: readonly EarlierCorrection[];
  /** Default `perLine`. */
  vatRounding?: VatRounding;
}

/** Part of an original item that is handed back. */
export interface ReturnedItem {
  /** Position in `original.Items`. */
  itemIndex: number;
  /** Whole units, at least 1. */
  quantity: number;
}

/**
 * What a Return refunded on one sale line, kept by the station (in the journal entry of the return,
 * see `ReceiptJournalEntry.returned`) and fed back in `earlierCorrections`. The line is named by its
 * position in the original, never matched by name: a sale may hold identical lines.
 */
export interface ReturnedAmount extends ReturnedItem {
  /** Gross cents refunded for those units. */
  totalMinor: number;
  /** VAT cents inside `totalMinor`. */
  vatMinor: number;
}

export interface ReturnOptions {
  /**
   * Required, so that the caller has to look. Every cancel and return already issued against the
   * same original, whatever its ATK status (a rejected one still counts); the lines of the returns are
   * as `buildReturn`/`planReturn` reported them. The returns' lines are validated against the
   * original first: units, gross and VAT per line must be possible for that sale line. After a
   * cancel nothing can be returned.
   */
  earlierCorrections: readonly EarlierCorrection[];
}

export interface ReturnPlan {
  /** One per returned sale line, in item order: what this return refunds. */
  lines: readonly ReturnedAmount[];
  /** Sum of the lines' gross: the coupon's Total, and what the payments must add up to. */
  totalMinor: number;
  /** Sum of the lines' VAT: the coupon's TotalTax. */
  totalVatMinor: number;
}

function saleLines(original: PosCoupon): CouponLineInput[] {
  if (original.Type !== CouponType.Sale) throw new RangeError("only a sale can be cancelled or returned");
  if (original.CouponId <= 0n) throw new RangeError("the original has no CouponId");
  return original.Items.map((item) => {
    if (!Number.isInteger(item.Quantity) || item.Quantity < 1) {
      throw new RangeError(`original item ${item.Name} has quantity ${item.Quantity}, expected a whole number`);
    }
    const vat = VAT_LETTERS.find((l): l is VatLetter => l === item.TaxRate);
    if (vat === undefined) throw new RangeError(`original item ${item.Name} has unknown tax rate ${JSON.stringify(item.TaxRate)}`);
    return { name: item.Name, quantity: item.Quantity, unitPriceE4: Number(item.Price), vat };
  });
}

function originalLines(original: PosCoupon, ctx: ReversalContext): CouponLineInput[] {
  const lines = saleLines(original);
  if (BigInt(ctx.businessId) !== original.BusinessId) throw new RangeError("the original belongs to another business");
  if (BigInt(ctx.couponId) === original.CouponId) throw new RangeError("a correction needs its own CouponId");
  return lines;
}

function requireReason(reason: string): void {
  if (typeof reason !== "string" || reason.trim() === "") throw new RangeError("a cancel needs a reason");
}

/**
 * Cancels the original sale. For an untouched sale that is the whole sale: the same items, so the
 * same total and tax groups. After partial returns it covers only what is left (the remaining units
 * and their money, worked out as in `planReturn`), and then needs `payments`. Throws if the reason is
 * empty, if the sale was already cancelled or has nothing left to give back, or if the original's
 * totals cannot be reproduced exactly, for example when it was built with another `vatRounding` than
 * the one given here (untouched sale only).
 * The reason is not part of ATK's PosCoupon: pass it on to `buildReceipt` and
 * `createReceiptJournalEntry`.
 */
export function buildCancel(original: PosCoupon, ctx: CancelContext, options: CancelOptions): PosCoupon {
  requireReason(ctx.reason);
  const { reason: _reason, ...base } = ctx;
  const lines = originalLines(original, base);
  const earlier = options.earlierCorrections;
  if (earlier.some((c) => c.type === "cancel")) throw new RangeError("the original is already cancelled");
  if (earlier.length > 0) {
    // After returns: cancel what is left.
    const left = unitsLeft(original, earlier);
    if (left.length === 0) throw new RangeError("everything was already returned; there is nothing left to cancel");
    const plan = planReturn(original, left, earlier);
    if (base.payments === undefined || base.payments.length === 0) throw new RangeError("a cancel after a return needs the payments being paid back");
    if (plan.totalMinor === 0) throw new RangeError("what is left refunds 0 c; there is nothing to cancel");
    return buildFromPlan(CouponType.Cancel, original, lines, plan, { ...base, payments: base.payments });
  }
  const payments = base.payments ?? original.Payments.map((p) => ({ type: p.Type, amountMinor: Number(p.Amount) }));
  const cancel = buildPosCoupon(buildCouponDraft(lines, options.vatRounding ?? "perLine"), {
    ...base,
    type: CouponType.Cancel,
    referenceNo: Number(original.CouponId),
    payments,
  });
  const same =
    cancel.Total === original.Total &&
    cancel.TotalTax === original.TotalTax &&
    cancel.TaxGroups.length === original.TaxGroups.length &&
    cancel.TaxGroups.every((g, i) => {
      const o = original.TaxGroups[i];
      return o !== undefined && o.TaxRate === g.TaxRate && o.TotalForTax === g.TotalForTax && o.TotalTax === g.TotalTax;
    });
  if (!same) throw new RangeError("the cancel does not reproduce the original's totals; check vatRounding");
  return cancel;
}

function buildFromPlan(type: CouponType.Cancel | CouponType.Return, original: PosCoupon, base: readonly CouponLineInput[], plan: ReturnPlan, ctx: ReversalContext & { payments: readonly PaymentInput[] }): PosCoupon {
  const lines: CouponLineInput[] = plan.lines.map((l) => ({
    ...base[l.itemIndex]!,
    quantity: l.quantity,
    totalMinor: l.totalMinor,
    vatMinor: l.vatMinor,
  }));
  return buildPosCoupon(buildCouponDraft(lines, "perLine"), { ...ctx, type, referenceNo: Number(original.CouponId), payments: ctx.payments });
}

/**
 * What the earlier returns took from each sale line, validated against the original: valid item
 * positions, whole non-negative numbers, per line units, gross and VAT within what that sale line
 * sold and consistent with each other. Cancels in the list take nothing here.
 */
function returnedSoFar(original: PosCoupon, base: readonly CouponLineInput[], earlier: readonly EarlierCorrection[]): { units: number; gross: number; vat: number }[] {
  const totalOf = (i: number): number => Number(original.Items[i]!.Total);
  const done = base.map(() => ({ units: 0, gross: 0, vat: 0 }));
  for (const c of earlier) {
    if (c.type !== "return") continue;
    if (c.lines.length === 0) throw new RangeError("earlierCorrections: a return without lines");
    for (const r of c.lines) {
      const i = checkItem(r, base.length, "earlierCorrections");
      for (const [k, v] of [["totalMinor", r.totalMinor], ["vatMinor", r.vatMinor]] as const) {
        if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`earlierCorrections: ${k} must be a non-negative integer`);
      }
      const d = done[i]!;
      d.units += r.quantity;
      d.gross += r.totalMinor;
      d.vat += r.vatMinor;
    }
  }
  done.forEach((d, i) => {
    const line = base[i]!;
    const what = `earlier returns of ${line.name} (item ${i})`;
    if (d.units > line.quantity) throw new RangeError(`${what}: ${d.units} units, the original sold ${line.quantity}`);
    if (d.gross > totalOf(i)) throw new RangeError(`${what}: refund ${d.gross} c, more than the sale line's ${totalOf(i)} c`);
    if (d.units === line.quantity && d.gross !== totalOf(i)) throw new RangeError(`${what}: all units returned but ${d.gross} c of ${totalOf(i)} c`);
    if (d.vat !== vatFromGross(d.gross, line.vat)) throw new RangeError(`${what}: VAT ${d.vat} c does not follow from ${d.gross} c`);
  });
  return done;
}

function checkItem(r: ReturnedItem, count: number, what: string): number {
  if (!Number.isInteger(r.itemIndex) || r.itemIndex < 0 || r.itemIndex >= count) {
    throw new RangeError(`${what}: the original has no item ${r.itemIndex}`);
  }
  if (!Number.isInteger(r.quantity) || r.quantity < 1) throw new RangeError(`${what}: quantity must be a whole number, at least 1`);
  return r.itemIndex;
}

/** The units of each sale line that no earlier return took, as a return request. */
function unitsLeft(original: PosCoupon, earlier: readonly EarlierCorrection[]): ReturnedItem[] {
  const base = saleLines(original);
  return returnedSoFar(original, base, earlier).flatMap((d, itemIndex) => {
    const quantity = base[itemIndex]!.quantity - d.units;
    return quantity > 0 ? [{ itemIndex, quantity }] : [];
  });
}

/**
 * The refund of a return, without building the coupon: what each line gives back in gross and VAT,
 * and the total the payments must add up to. Throws if the sale was cancelled. Validates the
 * earlier returns against the original first (valid item positions, whole non-negative numbers, per
 * line units, gross and VAT within what that sale line sold and consistent with each other), then
 * the request.
 *
 * Gross: a partial return refunds quantity x price rounded to the cent, but at most what is left
 * of the sale line's total; the return that completes the sold quantity refunds exactly what is
 * left (2 x 12.50 e4 = 25 c: returns of 1 and 1 refund 13 c and 12 c). A unit worth 0 c is a line
 * of 0 c.
 *
 * VAT: the sale collected `vatFromGross(line total)` per line. A return refunds the VAT of the
 * line's cumulative refund after it minus before it, so the parts add up to the sale line's VAT
 * exactly at full return and never exceed it before (2 x 1.02 E collects 31 c; returns of 1 and 1
 * refund 16 c and 15 c, not 16 and 16). This needs the original to carry per-line VAT (the
 * default); a per-group original throws.
 */
export function planReturn(original: PosCoupon, returned: readonly ReturnedItem[], earlierCorrections: readonly EarlierCorrection[]): ReturnPlan {
  const base = saleLines(original);
  if (earlierCorrections.some((c) => c.type === "cancel")) throw new RangeError("the original is already cancelled; nothing can be returned");
  const totalOf = (i: number): number => Number(original.Items[i]!.Total);
  for (const g of original.TaxGroups) {
    const vat = base.reduce((sum, line, i) => (line.vat === g.TaxRate ? sum + vatFromGross(totalOf(i), line.vat) : sum), 0);
    if (BigInt(vat) !== g.TotalTax) throw new RangeError("the original's VAT is not per line; its returns cannot split the VAT");
  }
  if (returned.length === 0) throw new RangeError("a return needs at least one item");

  const done = returnedSoFar(original, base, earlierCorrections);

  const wanted = new Map<number, number>();
  for (const r of returned) {
    const i = checkItem(r, base.length, "returned");
    wanted.set(i, (wanted.get(i) ?? 0) + r.quantity);
  }
  const lines: ReturnedAmount[] = [];
  for (const [i, quantity] of [...wanted].sort(([a], [b]) => a - b)) {
    const line = base[i]!;
    const d = done[i]!;
    const units = d.units + quantity;
    if (units > line.quantity) {
      throw new RangeError(`cannot return ${units} of ${line.name} (item ${i}): the original sold ${line.quantity}`);
    }
    const left = totalOf(i) - d.gross;
    const totalMinor = units === line.quantity ? left : Math.min(left, e4ToMinor(quantity * line.unitPriceE4));
    const vatMinor = vatFromGross(d.gross + totalMinor, line.vat) - d.vat;
    lines.push({ itemIndex: i, quantity, totalMinor, vatMinor });
  }
  return {
    lines,
    totalMinor: lines.reduce((a, l) => a + l.totalMinor, 0),
    totalVatMinor: lines.reduce((a, l) => a + l.vatMinor, 0),
  };
}

export interface ReturnResult {
  coupon: PosCoupon;
  /** Per returned sale line (`ReturnedAmount`): store with the receipt, pass back in `earlierCorrections`. */
  lines: readonly ReturnedAmount[];
}

/**
 * Returns part of the original sale (not after a cancel): the given quantities of the given items, at the original prices
 * and VAT letters, refunding gross and VAT as `planReturn` works out. Throws if an item does not
 * exist, if the units or the money (with the earlier returns) exceed what the original sold or the sale was cancelled, if the
 * payments do not add up to the refund, or if the refund is 0 c (a coupon needs money to pay back; a
 * unit worth 0 c can only be returned together with a line that refunds money). The closing line of a
 * sale line carries the remainder as its `Total`, so that Total is not Price x Quantity.
 */
export function buildReturn(original: PosCoupon, returned: readonly ReturnedItem[], ctx: ReversalContext, options: ReturnOptions): ReturnResult {
  const base = originalLines(original, ctx);
  const plan = planReturn(original, returned, options.earlierCorrections);
  if (ctx.payments === undefined || ctx.payments.length === 0) throw new RangeError("a return needs the payments being paid back");
  if (plan.totalMinor === 0) throw new RangeError("this return refunds 0 c; return those units together with a line that refunds money");
  const coupon = buildFromPlan(CouponType.Return, original, base, plan, { ...ctx, payments: ctx.payments });
  return { coupon, lines: plan.lines };
}
