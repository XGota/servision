import { create } from "@bufbuild/protobuf";
import { assertSafeInt, VAT_LETTERS, type VatLetter } from "@servision/domain";
import type { Clock } from "./clock.ts";
import type { CouponDraft } from "./coupon.ts";
import { computeFiscalTotals } from "./totals.ts";
import {
  CitizenCouponSchema,
  CouponItemSchema,
  CouponType,
  PaymentSchema,
  PaymentType,
  PosCouponSchema,
  TaxGroupSchema,
  type CitizenCoupon,
  type PosCoupon,
} from "./gen/models_pb.js";

export { CitizenCouponSchema, CouponType, PaymentType, PosCouponSchema, type CitizenCoupon, type PosCoupon };

/**
 * Builds ATK's PosCoupon and CitizenCoupon (proto/models.proto) from a CouponDraft.
 *
 * UNITS (PROVISIONAL, open question Q7), as in pos-golang's model_builder.go:
 * - `CouponItem.Price` is in e4 (EUR 0.0001; 15000 = EUR 1.50);
 * - every other money field (item Total, Payment.Amount, TaxGroup.*, Total, TotalTax,
 *   TotalNoTax) is in cents. Price 15000 x quantity 3 gives Total 450.
 * The upstream README contradicts itself on this; settle it on ATK TEST.
 *
 * TaxGroup: `TotalForTax` is the net (tax-exclusive) amount of the group and `TotalTax` its VAT,
 * so TotalForTax + TotalTax is the group's gross. This is read off the upstream example
 * (D 296 + 24 = 320 cents).
 */

/**
 * PROVISIONAL: the draft carries no unit of measure. "cope" (ASCII, Albanian "copë", piece) and
 * item type "TT" are both copied from pos-golang's model_builder.go, which uses them for every
 * item. Neither is explained there (README, open questions).
 */
export const DEFAULT_UNIT = "cope";
export const DEFAULT_ITEM_TYPE = "TT";

/** `Quantity` is a protobuf float; whole numbers are exact up to 2^24. */
const MAX_QUANTITY = 1 << 24;

export interface PaymentInput {
  type: PaymentType;
  /** Cents, positive. */
  amountMinor: number;
}

export interface CouponContext {
  /** NUI. */
  businessId: number;
  branchId: number;
  posId: number;
  /** ATK's code for the certified software. */
  applicationId: number;
  /** Unique across the business. */
  couponId: number;
  /** The NUIKF. */
  verificationNo: string;
  type: CouponType;
  /** The CouponId of the sale being cancelled or returned. Required for Cancel and Return, forbidden for Sale. */
  referenceNo?: number;
  operatorId: string;
  location: string;
  payments: readonly PaymentInput[];
  /** Epoch milliseconds; the coupon's Time is this in Unix seconds. */
  clock: Clock;
}

function uint(value: number, what: string): bigint {
  assertSafeInt(value, what);
  if (value < 0) throw new RangeError(`${what} must not be negative`);
  return BigInt(value);
}

function vatLetterOf(taxRate: string): VatLetter {
  const letter = VAT_LETTERS.find((l) => l === taxRate);
  if (letter === undefined) throw new RangeError(`unknown tax rate ${JSON.stringify(taxRate)}`);
  return letter;
}

/**
 * Builds the PosCoupon. Throws RangeError unless: Cancel/Return carry a ReferenceNo and Sale
 * does not; the payments add up to exactly the total (change is the caller's business, not
 * ATK's); and the tax groups are consistent (see `assertPosCouponConsistent`).
 */
export function buildPosCoupon(draft: CouponDraft, ctx: CouponContext): PosCoupon {
  if (draft.lines.length === 0) throw new RangeError("a coupon needs at least one line");
  if (ctx.type === CouponType.UnknownType) throw new RangeError("coupon type must be Sale, Cancel or Return");
  const referenceNo = ctx.referenceNo ?? 0;
  if (ctx.type === CouponType.Sale) {
    if (referenceNo !== 0) throw new RangeError("a sale must not carry a ReferenceNo");
  } else if (!Number.isSafeInteger(referenceNo) || referenceNo <= 0) {
    throw new RangeError("a cancel or return needs the ReferenceNo of the original coupon");
  }
  if (ctx.verificationNo === "") throw new RangeError("verificationNo must not be empty");
  if (ctx.payments.length === 0) throw new RangeError("a coupon needs at least one payment");

  for (const line of draft.lines) {
    if (line.quantity > MAX_QUANTITY) throw new RangeError(`quantity of ${line.name} exceeds ${MAX_QUANTITY}`);
  }
  // The draft's own totals are not trusted: they are recomputed from its lines by the one
  // function that defines fiscal totals, with the draft's rounding mode.
  const totals = computeFiscalTotals(draft.lines, draft.vatRounding);
  const items = draft.lines.map((line, i) =>
    create(CouponItemSchema, {
      Name: line.name,
      Price: BigInt(line.unitPriceE4),
      Unit: DEFAULT_UNIT,
      Quantity: line.quantity,
      Total: BigInt(totals.lineTotalsMinor[i] ?? 0),
      TaxRate: line.vat,
      Type: DEFAULT_ITEM_TYPE,
    }),
  );
  const taxGroups = totals.groups.map((g) =>
    create(TaxGroupSchema, { TaxRate: g.letter, TotalForTax: BigInt(g.netMinor), TotalTax: BigInt(g.vatMinor) }),
  );

  const payments = ctx.payments.map((p) => {
    if (p.type === PaymentType.UnknownPayment) throw new RangeError("payment type must be known");
    assertSafeInt(p.amountMinor, "payment amount");
    if (p.amountMinor <= 0) throw new RangeError("payment amount must be positive");
    return create(PaymentSchema, { Type: p.type, Amount: BigInt(p.amountMinor) });
  });

  const coupon = create(PosCouponSchema, {
    BusinessId: uint(ctx.businessId, "businessId"),
    CouponId: uint(ctx.couponId, "couponId"),
    BranchId: uint(ctx.branchId, "branchId"),
    Location: ctx.location,
    OperatorId: ctx.operatorId,
    PosId: uint(ctx.posId, "posId"),
    ApplicationId: uint(ctx.applicationId, "applicationId"),
    VerificationNo: ctx.verificationNo,
    Type: ctx.type,
    Time: BigInt(Math.floor(assertSafeInt(ctx.clock(), "clock") / 1000)),
    Items: items,
    Payments: payments,
    Total: BigInt(totals.totalMinor),
    TaxGroups: taxGroups,
    TotalTax: BigInt(totals.totalTaxMinor),
    TotalNoTax: BigInt(totals.totalNoTaxMinor),
    ReferenceNo: uint(referenceNo, "referenceNo"),
  });
  assertPosCouponConsistent(coupon);
  return coupon;
}

/**
 * The checks ATK is documented to make on the totals (a mismatch comes back as a 400):
 * item totals == payments == Total; per group, TotalForTax + TotalTax == the gross of that
 * group's items; TotalTax is the sum over groups; TotalNoTax == Total - TotalTax.
 */
export function assertPosCouponConsistent(coupon: PosCoupon): void {
  const sum = (values: readonly bigint[]): bigint => values.reduce((a, b) => a + b, 0n);
  const itemsTotal = sum(coupon.Items.map((i) => i.Total));
  if (itemsTotal !== coupon.Total) throw new RangeError(`items total ${itemsTotal} != Total ${coupon.Total}`);
  const paid = sum(coupon.Payments.map((p) => p.Amount));
  if (paid !== coupon.Total) throw new RangeError(`payments total ${paid} != Total ${coupon.Total}`);
  for (const group of coupon.TaxGroups) {
    const letter = vatLetterOf(group.TaxRate);
    const gross = sum(coupon.Items.filter((i) => i.TaxRate === letter).map((i) => i.Total));
    if (group.TotalForTax + group.TotalTax !== gross) {
      throw new RangeError(`tax group ${letter}: ${group.TotalForTax} + ${group.TotalTax} != ${gross}`);
    }
  }
  if (new Set(coupon.TaxGroups.map((g) => g.TaxRate)).size !== coupon.TaxGroups.length) {
    throw new RangeError("duplicate tax group");
  }
  if (coupon.Items.some((i) => !coupon.TaxGroups.some((g) => g.TaxRate === i.TaxRate))) {
    throw new RangeError("an item has no tax group");
  }
  const tax = sum(coupon.TaxGroups.map((g) => g.TotalTax));
  if (tax !== coupon.TotalTax) throw new RangeError(`tax groups' tax ${tax} != TotalTax ${coupon.TotalTax}`);
  if (coupon.Total - coupon.TotalTax !== coupon.TotalNoTax) {
    throw new RangeError(`Total - TotalTax != TotalNoTax (${coupon.Total} - ${coupon.TotalTax} vs ${coupon.TotalNoTax})`);
  }
}

/** The citizen summary of a PosCoupon: the same identity, total and tax groups, no items or payments. */
export function citizenCouponFrom(pos: PosCoupon): CitizenCoupon {
  return create(CitizenCouponSchema, {
    BusinessId: pos.BusinessId,
    CouponId: pos.CouponId,
    BranchId: pos.BranchId,
    PosId: pos.PosId,
    VerificationNo: pos.VerificationNo,
    Type: pos.Type,
    Time: pos.Time,
    Total: pos.Total,
    TaxGroups: pos.TaxGroups.map((g) => create(TaxGroupSchema, g)),
    TotalTax: pos.TotalTax,
    TotalNoTax: pos.TotalNoTax,
  });
}

export function buildCitizenCoupon(draft: CouponDraft, ctx: CouponContext): CitizenCoupon {
  return citizenCouponFrom(buildPosCoupon(draft, ctx));
}
