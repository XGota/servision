import { clone, create, fromBinary } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import {
  assertPosCouponConsistent,
  buildCitizenCoupon,
  buildPosCoupon,
  CitizenCouponSchema,
  CouponType,
  PaymentType,
  PosCouponSchema,
  type CouponContext,
  type PosCoupon,
} from "./atk-coupon.ts";
import { encodeCitizenCoupon, encodePosCoupon } from "./atk-signing.ts";
import { buildCouponDraft, type CouponLineInput } from "./coupon.ts";
import { TaxGroupSchema } from "./gen/models_pb.js";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

const NOW_MS = 1_700_000_000_123;

function ctx(overrides: Partial<CouponContext> & Pick<CouponContext, "payments">): CouponContext {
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
    clock: () => NOW_MS,
    ...overrides,
  };
}

describe("protobuf encoding, known answer derived by hand", () => {
  it("encodes a CitizenCoupon to the bytes worked out field by field", () => {
    const citizen = create(CitizenCouponSchema, {
      BusinessId: 300n,
      CouponId: 5n,
      VerificationNo: "AB1",
      Type: CouponType.Sale,
      Time: 1_700_000_000n,
      Total: 1820n,
      TaxGroups: [create(TaxGroupSchema, { TaxRate: "E", TotalForTax: 889n, TotalTax: 161n })],
      TotalTax: 185n,
      TotalNoTax: 1635n,
    });
    // Tag byte = (field number << 3) | wire type; wire type 0 = varint, 2 = length-delimited.
    // Varints are little-endian groups of 7 bits, high bit set on every byte but the last.
    const expected = [
      "08 ac02", // field 1 BusinessId: tag 0x08; 300 = 0b10_0101100 -> 0xAC 0x02
      "10 05", //   field 2 CouponId: tag 0x10; 5
      //            field 3 BranchId and 4 PosId are 0, so proto3 omits them
      "2a 03 414231", // field 5 VerificationNo: tag 0x2A, length 3, "AB1" = 41 42 31
      "30 01", //   field 6 Type: tag 0x30; Sale = 1
      "38 80e2cfaa06", // field 7 Time: tag 0x38; 1700000000 -> 80 E2 CF AA 06
      "40 9c0e", //  field 8 Total: tag 0x40; 1820 = 14*128 + 28 -> 0x9C 0x0E
      // field 9 TaxGroups: tag 0x4A, length 9, then the TaxGroup message:
      "4a 09",
      "0a 01 45", //   TaxRate (1): tag 0x0A, length 1, "E" = 0x45
      "10 f906", //    TotalForTax (2): tag 0x10; 889 = 6*128 + 121 -> 0xF9 0x06
      "18 a101", //    TotalTax (3): tag 0x18; 161 = 1*128 + 33 -> 0xA1 0x01
      "50 b901", // field 10 TotalTax: tag 0x50; 185 = 1*128 + 57 -> 0xB9 0x01
      "58 e30c", // field 11 TotalNoTax: tag 0x58; 1635 = 12*128 + 99 -> 0xE3 0x0C
    ]
      .join(" ")
      .replace(/ /g, "");
    expect(hex(encodeCitizenCoupon(citizen))).toBe(expected);
  });

  it("encodes the float Quantity as 4 bytes little-endian IEEE 754", () => {
    const pos = create(PosCouponSchema, { Items: [{ Quantity: 3 }] });
    // field 11 Items: tag 0x5A, length 5; inside, field 4 Quantity: tag 0x25 (wire type 5), 3.0f = 00 00 40 40
    expect(hex(encodePosCoupon(pos))).toBe("5a05250000" + "4040");
  });
});

// Upstream example (pos-golang GetPosCoupon): four items, payments 500 + 1000 + 320, giving
// C 450/0, D 296/24, E 889/161, Total 1820, TotalTax 185, TotalNoTax 1635. Prices are in e4.
const UPSTREAM = { total: 1820n, c: [450n, 0n], d: [296n, 24n], e: [889n, 161n], totalTax: 185n, totalNoTax: 1635n } as const;
const exampleLines: CouponLineInput[] = [
  { name: "Item 1", quantity: 3, unitPriceE4: 15000, vat: "C" }, // 450
  { name: "Item 2", quantity: 2, unitPriceE4: 30000, vat: "E" }, // 600
  { name: "Item 3", quantity: 4, unitPriceE4: 8000, vat: "D" }, // 320
  { name: "Item 4", quantity: 3, unitPriceE4: 15000, vat: "E" }, // 450
];
const examplePayments = [
  { type: PaymentType.Cash, amountMinor: 500 },
  { type: PaymentType.CreditCard, amountMinor: 1000 },
  { type: PaymentType.Voucher, amountMinor: 320 },
];
const taxGroup = (pos: PosCoupon, rate: string) => {
  const g = pos.TaxGroups.find((x) => x.TaxRate === rate);
  return [g?.TotalForTax, g?.TotalTax];
};

describe("the upstream example coupon", () => {
  // The default for ATK coupons is per-line VAT rounding (half away from zero).
  const pos = buildPosCoupon(buildCouponDraft(exampleLines), ctx({ payments: examplePayments }));

  it("reproduces every upstream number with per-line VAT rounding", () => {
    expect(pos.Items.map((i) => i.Total)).toEqual([450n, 600n, 320n, 450n]);
    expect(pos.Total).toBe(UPSTREAM.total);
    expect(taxGroup(pos, "C")).toEqual(UPSTREAM.c);
    expect(taxGroup(pos, "D")).toEqual(UPSTREAM.d);
    // E: 600 * 18 / 118 = 91.53 -> 92 and 450 * 18 / 118 = 68.64 -> 69, so VAT 161, net 889
    expect(taxGroup(pos, "E")).toEqual(UPSTREAM.e);
    expect(pos.TotalTax).toBe(UPSTREAM.totalTax);
    expect(pos.TotalNoTax).toBe(UPSTREAM.totalNoTax);
    expect(pos.Payments.map((p) => p.Amount)).toEqual([500n, 1000n, 320n]);
  });

  // OPEN (Q7): per-group rounding (VAT of the group's 1050 = 160.17 -> 160) gives E 890/160 and
  // does not match the example. Whether ATK's server accepts that is unknown. Pinned so that
  // changing the default is a visible decision.
  it("per-group rounding does not reproduce group E (Q7)", () => {
    const perGroup = buildPosCoupon(buildCouponDraft(exampleLines, "perGroup"), ctx({ payments: examplePayments }));
    expect(taxGroup(perGroup, "E")).toEqual([890n, 160n]);
    expect(perGroup.TotalTax).toBe(184n);
    expect(perGroup.TotalNoTax).toBe(1636n);
  });

  it("stores Price in e4, Quantity as given, TaxRate as the letter, Time in Unix seconds", () => {
    expect(pos.Items[0]?.Price).toBe(15000n);
    expect(pos.Items[0]?.Quantity).toBe(3);
    expect(pos.Items[0]?.TaxRate).toBe("C");
    expect(pos.Time).toBe(1_700_000_000n);
  });

  it("copies Unit and Type from the reference: every item has Unit 'cope' and Type 'TT'", () => {
    for (const item of pos.Items) {
      expect(item.Unit).toBe("cope");
      expect(item.Type).toBe("TT");
    }
  });
});

describe("encode and decode round trip", () => {
  it("a sale", () => {
    const pos = buildPosCoupon(
      buildCouponDraft([{ name: "Espresso", quantity: 2, unitPriceE4: 12000, vat: "E" }]),
      ctx({ payments: [{ type: PaymentType.Cash, amountMinor: 240 }] }),
    );
    expect(fromBinary(PosCouponSchema, encodePosCoupon(pos))).toEqual(pos);
    expect(pos.ReferenceNo).toBe(0n);
    expect(pos.Type).toBe(CouponType.Sale);
  });

  it("a cancel carries ReferenceNo, and the citizen coupon mirrors the totals", () => {
    const draft = buildCouponDraft([{ name: "Espresso", quantity: 2, unitPriceE4: 12000, vat: "E" }]);
    const c = ctx({ type: CouponType.Cancel, referenceNo: 1001, couponId: 1002, payments: [{ type: PaymentType.Cash, amountMinor: 240 }] });
    const pos = buildPosCoupon(draft, c);
    expect(fromBinary(PosCouponSchema, encodePosCoupon(pos)).ReferenceNo).toBe(1001n);
    const citizen = buildCitizenCoupon(draft, c);
    expect(fromBinary(CitizenCouponSchema, encodeCitizenCoupon(citizen))).toEqual(citizen);
    expect(citizen.Type).toBe(CouponType.Cancel);
    expect(citizen.Total).toBe(pos.Total);
    expect(citizen.TaxGroups).toEqual(pos.TaxGroups);
  });

  it("a mixed-VAT sale with all four letters", () => {
    const lines: CouponLineInput[] = [
      { name: "a", quantity: 1, unitPriceE4: 10000, vat: "A" },
      { name: "c", quantity: 1, unitPriceE4: 15000, vat: "C" },
      { name: "d", quantity: 2, unitPriceE4: 54000, vat: "D" },
      { name: "e", quantity: 3, unitPriceE4: 33300, vat: "E" },
    ];
    const pos = buildPosCoupon(buildCouponDraft(lines), ctx({ payments: [{ type: PaymentType.Cash, amountMinor: 100 + 150 + 1080 + 999 }] }));
    expect(pos.TaxGroups.map((g) => g.TaxRate)).toEqual(["A", "C", "D", "E"]);
    expect(fromBinary(PosCouponSchema, encodePosCoupon(pos))).toEqual(pos);
    expect(pos.Total).toBe(2329n);
  });
});

describe("validation", () => {
  const draft = buildCouponDraft([{ name: "x", quantity: 1, unitPriceE4: 10000, vat: "E" }]);
  const pay = [{ type: PaymentType.Cash, amountMinor: 100 }];

  it("rejects cancel and return without a ReferenceNo", () => {
    expect(() => buildPosCoupon(draft, ctx({ type: CouponType.Cancel, payments: pay }))).toThrow(/ReferenceNo/);
    expect(() => buildPosCoupon(draft, ctx({ type: CouponType.Return, payments: pay, referenceNo: 0 }))).toThrow(/ReferenceNo/);
  });

  it("rejects a ReferenceNo on a sale and an unknown type", () => {
    expect(() => buildPosCoupon(draft, ctx({ referenceNo: 5, payments: pay }))).toThrow(/sale/);
    expect(() => buildPosCoupon(draft, ctx({ type: CouponType.UnknownType, payments: pay }))).toThrow(/type/);
  });

  it("rejects payments that do not add up to the total", () => {
    expect(() => buildPosCoupon(draft, ctx({ payments: [{ type: PaymentType.Cash, amountMinor: 99 }] }))).toThrow(/payments total/);
    expect(() => buildPosCoupon(draft, ctx({ payments: [{ type: PaymentType.Cash, amountMinor: 101 }] }))).toThrow(/payments total/);
    expect(() => buildPosCoupon(draft, ctx({ payments: [] }))).toThrow(/payment/);
  });

  it("rejects non-integer identity values", () => {
    expect(() => buildPosCoupon(draft, ctx({ payments: pay, couponId: 1.5 }))).toThrow(RangeError);
    expect(() => buildPosCoupon(draft, ctx({ payments: pay, businessId: -1 }))).toThrow(RangeError);
  });

  it("detects an inconsistent tax group", () => {
    const pos = buildPosCoupon(draft, ctx({ payments: pay }));
    const broken = clone(PosCouponSchema, pos);
    broken.TaxGroups = [create(TaxGroupSchema, { TaxRate: "E", TotalForTax: 80n, TotalTax: 19n })];
    expect(() => assertPosCouponConsistent(broken)).toThrow(/tax group E/);
    broken.TaxGroups = pos.TaxGroups;
    broken.TotalNoTax = 1n;
    expect(() => assertPosCouponConsistent(broken)).toThrow(/TotalNoTax/);
  });

  it("per-line rounding sums each line's VAT", () => {
    const lines: CouponLineInput[] = [
      { name: "a", quantity: 1, unitPriceE4: 10000, vat: "E" },
      { name: "b", quantity: 1, unitPriceE4: 10000, vat: "E" },
      { name: "c", quantity: 1, unitPriceE4: 10000, vat: "E" },
    ];
    const perLine = buildPosCoupon(buildCouponDraft(lines, "perLine"), ctx({ payments: [{ type: PaymentType.Cash, amountMinor: 300 }] }));
    const perGroup = buildPosCoupon(buildCouponDraft(lines, "perGroup"), ctx({ payments: [{ type: PaymentType.Cash, amountMinor: 300 }] }));
    expect(perLine.TaxGroups[0]?.TotalTax).toBe(45n); // 3 x round(100 * 18 / 118 = 15.25) = 3 x 15
    expect(perGroup.TaxGroups[0]?.TotalTax).toBe(46n); // round(300 * 18 / 118 = 45.76)
  });
});
