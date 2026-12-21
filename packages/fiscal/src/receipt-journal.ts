import { fromBinary } from "@bufbuild/protobuf";
import { CouponType, PosCouponSchema, type PosCoupon } from "./atk-coupon.ts";
import type { KeyObject } from "node:crypto";
import { parseQrPayload, verifyCoupon, type SignedCoupon } from "./atk-signing.ts";
import { isStandardBase64 } from "./keys.ts";
import { planReturn, type EarlierCorrection, type ReturnedAmount } from "./reversal.ts";

/**
 * What the station appends to the `Journal` (as its `payload` text) for every issued receipt,
 * and keeps for the offline queue and reprints. The signed coupon is stored as sent to ATK
 * (Base64 text plus signature), so a resend is byte-identical; the other fields are copies of
 * what that coupon says and are checked against it on parse.
 *
 * The journal is append-only: a status change (queued -> sent) is a new entry for the same
 * coupon, not an edit.
 */

export const RECEIPT_ENTRY_VERSION = 1;

/**
 * `queued`: not yet accepted by ATK (offline, or a network/transport failure; retried).
 * `sent`: ATK accepted it. `rejected`: ATK refused the coupon; a rejected correction still counts
 * against the sale (the money was paid out when it was issued) and is to be fixed and resubmitted.
 */
export const RECEIPT_STATUSES = ["queued", "sent", "rejected"] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

export const RECEIPT_ENTRY_TYPES = ["sale", "cancel", "return"] as const;
export type ReceiptEntryType = (typeof RECEIPT_ENTRY_TYPES)[number];

export interface ReceiptJournalEntry {
  version: typeof RECEIPT_ENTRY_VERSION;
  couponId: number;
  type: ReceiptEntryType;
  /** CouponId of the sale this cancel or return corrects; null for a sale. */
  referenceNo: number | null;
  /** The NUIKF. */
  verificationNo: string;
  /** The daily receipt number as printed. */
  receiptNo: string;
  /** The coupon's Time, in epoch ms. Start of the 48 h offline deadline. */
  issuedAtMs: number;
  /** Standard padded Base64 of the PosCoupon protobuf: the exact text that was signed. */
  couponB64: string;
  /** Standard padded Base64 of the DER signature. */
  signatureB64: string;
  /** `Base64(CitizenCoupon)|Base64(signature)`, kept so a copy can be printed without the key. */
  qrPayload: string;
  status: ReceiptStatus;
  /** Issued while offline. Stays true after the receipt has been sent. */
  offline: boolean;
  /** Why ATK refused the coupon; only with status "rejected". */
  failureReason?: string;
  /** Why the sale was cancelled (required for a cancel), or returned (optional); never on a sale. */
  reason?: string;
  /**
   * For a return only (required there): what it refunded on each sale line, by position in the
   * original (`ReturnResult.lines`). The next return of the same sale reads these from the entries
   * of the earlier returns and passes them in `earlierCorrections`. Never recover them by matching names.
   */
  returned?: ReturnedAmount[];
}

export interface ReceiptJournalMeta {
  receiptNo: string;
  qrPayload: string;
  status: ReceiptStatus;
  offline: boolean;
  failureReason?: string;
  reason?: string;
  returned?: readonly ReturnedAmount[];
}

const TYPE_BY_COUPON: Readonly<Partial<Record<CouponType, ReceiptEntryType>>> = {
  [CouponType.Sale]: "sale",
  [CouponType.Cancel]: "cancel",
  [CouponType.Return]: "return",
};

const KEYS = [
  "version",
  "couponId",
  "type",
  "referenceNo",
  "verificationNo",
  "receiptNo",
  "issuedAtMs",
  "couponB64",
  "signatureB64",
  "qrPayload",
  "status",
  "offline",
  "failureReason",
  "reason",
  "returned",
] as const;

/** Decodes the stored PosCoupon. */
export function decodeJournalCoupon(entry: Pick<ReceiptJournalEntry, "couponB64">): PosCoupon {
  return fromBinary(PosCouponSchema, Buffer.from(entry.couponB64, "base64"));
}

/** Builds an entry from a signed coupon; the identity fields are read from the coupon itself. */
export function createReceiptJournalEntry(signed: SignedCoupon, meta: ReceiptJournalMeta): ReceiptJournalEntry {
  if (!isStandardBase64(signed.base64Proto)) throw new TypeError("base64Proto must be standard Base64");
  const coupon = decodeJournalCoupon({ couponB64: signed.base64Proto });
  const type = TYPE_BY_COUPON[coupon.Type];
  if (type === undefined) throw new RangeError("coupon type must be Sale, Cancel or Return");
  const entry: ReceiptJournalEntry = {
    version: RECEIPT_ENTRY_VERSION,
    couponId: Number(coupon.CouponId),
    type,
    referenceNo: type === "sale" ? null : Number(coupon.ReferenceNo),
    verificationNo: coupon.VerificationNo,
    receiptNo: meta.receiptNo,
    issuedAtMs: Number(coupon.Time) * 1000,
    couponB64: signed.base64Proto,
    signatureB64: signed.signatureB64,
    qrPayload: meta.qrPayload,
    status: meta.status,
    offline: meta.offline,
    ...(meta.failureReason === undefined ? {} : { failureReason: meta.failureReason }),
    ...(meta.reason === undefined ? {} : { reason: meta.reason }),
    ...(meta.returned === undefined ? {} : { returned: meta.returned.map((r) => ({ ...r })) }),
  };
  return validateReceiptJournalEntry(entry);
}

/** The text to pass to `Journal.append`: JSON with a fixed key order. Validates first. */
export function serializeReceiptJournalEntry(entry: ReceiptJournalEntry): string {
  const valid = validateReceiptJournalEntry(entry);
  const ordered: Record<string, unknown> = {};
  for (const key of KEYS) if (key in valid) ordered[key] = valid[key];
  return JSON.stringify(ordered);
}

/**
 * True only if both signatures check out against the till's public key: `signatureB64` over the
 * stored coupon text, and the QR's signature over its CitizenCoupon text. Parsing alone does not
 * do this (any Base64 passes), so the station must verify before it resends a stored entry to ATK.
 */
export function verifyReceiptJournalEntry(entry: ReceiptJournalEntry, publicKey: KeyObject): boolean {
  const qr = parseQrPayload(entry.qrPayload);
  return (
    verifyCoupon({ base64Proto: entry.couponB64, signatureB64: entry.signatureB64 }, publicKey) &&
    verifyCoupon({ base64Proto: qr.base64Proto, signatureB64: qr.signatureB64 }, publicKey)
  );
}

/**
 * Reads a journal payload back. Throws on anything malformed or inconsistent with the stored
 * coupon. With `publicKey` it also throws unless `verifyReceiptJournalEntry` holds.
 */
export function parseReceiptJournalEntry(payload: string, publicKey?: KeyObject): ReceiptJournalEntry {
  let raw: unknown;
  try {
    raw = JSON.parse(payload);
  } catch {
    throw new TypeError("receipt journal payload is not JSON");
  }
  const entry = validateReceiptJournalEntry(raw);
  if (publicKey !== undefined && !verifyReceiptJournalEntry(entry, publicKey)) {
    throw new RangeError("receipt journal entry signature does not verify");
  }
  return entry;
}

/**
 * Checks a return entry against the sale it corrects, before its `returned` lines are fed back as
 * an earlier correction (parsing alone cannot: it does not have the sale). Every returned
 * `itemIndex` must exist in the sale and the coupon item it stands for must be that sale line (name,
 * unit price, VAT letter); units may not exceed what was sold minus the earlier corrections, and the
 * money must be what `planReturn` works out. Throws a `RangeError` otherwise. `earlierCorrections`
 * are the corrections issued before this one, not including it.
 */
export function verifyReturnEntry(entry: ReceiptJournalEntry, original: PosCoupon, earlierCorrections: readonly EarlierCorrection[]): void {
  if (entry.type !== "return" || entry.returned === undefined) throw new RangeError("not a return entry");
  if (BigInt(entry.referenceNo ?? 0) !== original.CouponId) throw new RangeError("the return does not reference this sale");
  const coupon = decodeJournalCoupon(entry);
  entry.returned.forEach((r, k) => {
    const sold = original.Items[r.itemIndex];
    if (sold === undefined) throw new RangeError(`returned line ${k}: the sale has no item ${r.itemIndex}`);
    const item = coupon.Items[k];
    if (item === undefined || item.Name !== sold.Name || item.Price !== sold.Price || item.TaxRate !== sold.TaxRate) {
      throw new RangeError(`returned line ${k}: does not match sale item ${r.itemIndex} (name, unit price, VAT letter)`);
    }
  });
  const plan = planReturn(original, entry.returned.map(({ itemIndex, quantity }) => ({ itemIndex, quantity })), earlierCorrections);
  const same = plan.lines.length === entry.returned.length && plan.lines.every((l, k) => {
    const r = entry.returned![k]!;
    return l.itemIndex === r.itemIndex && l.quantity === r.quantity && l.totalMinor === r.totalMinor && l.vatMinor === r.vatMinor;
  });
  if (!same) throw new RangeError("the returned lines are not what the sale and the earlier corrections allow");
}

const RETURNED_KEYS = ["itemIndex", "quantity", "totalMinor", "vatMinor"];

function validateReturned(raw: unknown): ReturnedAmount[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new TypeError("returned must be a non-empty array");
  let previous = -1;
  return raw.map((r: unknown) => {
    if (typeof r !== "object" || r === null || Array.isArray(r)) throw new TypeError("a returned line must be an object");
    const o = r as Record<string, unknown>;
    if (Object.keys(o).length !== RETURNED_KEYS.length || !RETURNED_KEYS.every((k) => k in o)) {
      throw new TypeError(`a returned line has exactly ${RETURNED_KEYS.join(", ")}`);
    }
    const n = (k: string, min: number): number => {
      const v = o[k];
      if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min) throw new TypeError(`returned ${k} must be an integer, at least ${min}`);
      return v;
    };
    const line = { itemIndex: n("itemIndex", 0), quantity: n("quantity", 1), totalMinor: n("totalMinor", 0), vatMinor: n("vatMinor", 0) };
    if (line.itemIndex <= previous) throw new TypeError("returned lines must be in strictly increasing item order");
    previous = line.itemIndex;
    return line;
  });
}

function validateReceiptJournalEntry(raw: unknown): ReceiptJournalEntry {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new TypeError("receipt journal entry must be an object");
  const o = raw as Record<string, unknown>;
  for (const key of Object.keys(o)) {
    if (!(KEYS as readonly string[]).includes(key)) throw new TypeError(`unknown field ${key}`);
  }
  const str = (key: string): string => {
    const v = o[key];
    if (typeof v !== "string" || v === "") throw new TypeError(`${key} must be a non-empty string`);
    return v;
  };
  const int = (key: string): number => {
    const v = o[key];
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new TypeError(`${key} must be a non-negative integer`);
    return v;
  };
  if (o.version !== RECEIPT_ENTRY_VERSION) throw new TypeError(`unsupported version ${JSON.stringify(o.version)}`);
  const type = str("type");
  if (!(RECEIPT_ENTRY_TYPES as readonly string[]).includes(type)) throw new TypeError(`unknown type ${type}`);
  const status = str("status");
  if (!(RECEIPT_STATUSES as readonly string[]).includes(status)) throw new TypeError(`unknown status ${status}`);
  if (typeof o.offline !== "boolean") throw new TypeError("offline must be a boolean");
  const referenceNo = o.referenceNo;
  if (type === "sale" ? referenceNo !== null : typeof referenceNo !== "number" || !Number.isSafeInteger(referenceNo) || referenceNo <= 0) {
    throw new TypeError("referenceNo is null for a sale and a positive integer for a cancel or return");
  }
  const failureReason = o.failureReason;
  if (failureReason !== undefined && (status !== "rejected" || typeof failureReason !== "string" || failureReason === "")) {
    throw new TypeError("failureReason is a non-empty string, allowed only with status rejected");
  }
  const reason = o.reason;
  if (reason !== undefined && (typeof reason !== "string" || reason.trim() === "" || type === "sale")) {
    throw new TypeError("reason is a non-empty string, not allowed on a sale");
  }
  if (type === "cancel" && reason === undefined) throw new TypeError("a cancel needs a reason");
  const returned = o.returned === undefined ? undefined : validateReturned(o.returned);
  if (type === "return" && returned === undefined) throw new TypeError("a return needs the lines it returned");
  if (type !== "return" && returned !== undefined) throw new TypeError("only a return carries returned lines");
  const couponB64 = str("couponB64");
  const signatureB64 = str("signatureB64");
  if (!isStandardBase64(couponB64) || !isStandardBase64(signatureB64)) throw new TypeError("couponB64 and signatureB64 must be standard Base64");

  const entry: ReceiptJournalEntry = {
    version: RECEIPT_ENTRY_VERSION,
    couponId: int("couponId"),
    type: type as ReceiptEntryType,
    referenceNo: referenceNo as number | null,
    verificationNo: str("verificationNo"),
    receiptNo: str("receiptNo"),
    issuedAtMs: int("issuedAtMs"),
    couponB64,
    signatureB64,
    qrPayload: str("qrPayload"),
    status: status as ReceiptStatus,
    offline: o.offline,
    ...(failureReason === undefined ? {} : { failureReason: failureReason as string }),
    ...(reason === undefined ? {} : { reason: reason as string }),
    ...(returned === undefined ? {} : { returned }),
  };

  // The copies must say what the stored coupon says.
  const coupon = decodeJournalCoupon(entry);
  const mismatch = (what: string): never => {
    throw new RangeError(`${what} does not match the stored coupon`);
  };
  if (BigInt(entry.couponId) !== coupon.CouponId) mismatch("couponId");
  if (TYPE_BY_COUPON[coupon.Type] !== entry.type) mismatch("type");
  if (entry.type !== "sale" && BigInt(entry.referenceNo ?? 0) !== coupon.ReferenceNo) mismatch("referenceNo");
  if (entry.verificationNo !== coupon.VerificationNo) mismatch("verificationNo");
  if (BigInt(entry.issuedAtMs) !== coupon.Time * 1000n) mismatch("issuedAtMs");
  if (entry.returned !== undefined) {
    // One returned line per coupon item, in order, saying what the coupon says.
    const ok =
      entry.returned.length === coupon.Items.length &&
      entry.returned.every((r, k) => {
        const item = coupon.Items[k]!;
        return r.quantity === item.Quantity && BigInt(r.totalMinor) === item.Total;
      }) &&
      BigInt(entry.returned.reduce((a, r) => a + r.vatMinor, 0)) === coupon.TotalTax;
    if (!ok) mismatch("returned");
  }
  const citizen = parseQrPayload(entry.qrPayload).citizen;
  if (citizen.CouponId !== coupon.CouponId || citizen.Total !== coupon.Total || citizen.VerificationNo !== coupon.VerificationNo) {
    mismatch("qrPayload");
  }
  return entry;
}
