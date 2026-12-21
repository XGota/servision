import type { EarlierCorrection, ReturnedAmount } from "./reversal.ts";
import { buildCitizenCoupon, buildPosCoupon, CouponType, PaymentType, type CouponContext, type PosCoupon } from "./atk-coupon.ts";
import { encodePosCoupon, qrPayload, signCoupon, type SignedCoupon } from "./atk-signing.ts";
import { buildCouponDraft, type CouponLineInput } from "./coupon.ts";
import { generateTillKeyPair } from "./keys.ts";

/** Test fixtures shared by the receipt, reversal and receipt-journal tests. */

export const keys = generateTillKeyPair();

/** ATK's upstream example (pos-golang GetPosCoupon): C 450/0, D 296/24, E 889/161, Total 1820. */
export const exampleLines: CouponLineInput[] = [
  { name: "Item 1", quantity: 3, unitPriceE4: 15000, vat: "C" },
  { name: "Item 2", quantity: 2, unitPriceE4: 30000, vat: "E" },
  { name: "Item 3", quantity: 4, unitPriceE4: 8000, vat: "D" },
  { name: "Item 4", quantity: 3, unitPriceE4: 15000, vat: "E" },
];
export const examplePayments = [
  { type: PaymentType.Cash, amountMinor: 500 },
  { type: PaymentType.CreditCard, amountMinor: 1000 },
  { type: PaymentType.Voucher, amountMinor: 320 },
];

/** 2023-11-14 22:13:20 UTC = 23:13:20 in Kosovo (CET). */
export const NOW_MS = 1_700_000_000_000;

export function context(overrides: Partial<CouponContext> = {}): CouponContext {
  return {
    businessId: 811234567,
    branchId: 1,
    posId: 2,
    applicationId: 77,
    couponId: 1001,
    verificationNo: "NUIKF-1",
    type: CouponType.Sale,
    operatorId: "op1",
    location: "Prishtine",
    payments: examplePayments,
    clock: () => NOW_MS,
    ...overrides,
  };
}

export function sale(overrides: Partial<CouponContext> = {}, lines: CouponLineInput[] = exampleLines): PosCoupon {
  return buildPosCoupon(buildCouponDraft(lines), context(overrides));
}

export function qrFor(lines: CouponLineInput[], overrides: Partial<CouponContext> = {}): string {
  return qrPayload(buildCitizenCoupon(buildCouponDraft(lines), context(overrides)), keys.privateKey);
}

export function signed(pos: PosCoupon): SignedCoupon {
  return signCoupon(encodePosCoupon(pos), keys.privateKey);
}

/** The earlier corrections of a sale that has had these return lines refunded (none if empty). */
export function returns(lines: readonly ReturnedAmount[]): EarlierCorrection[] {
  return lines.length === 0 ? [] : [{ type: "return", lines }];
}
