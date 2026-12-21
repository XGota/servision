import { formatMinor, VAT_LETTERS, VAT_RATE_PERCENT } from "@servision/domain";
import { CouponType, PaymentType, type PosCoupon } from "./atk-coupon.ts";
import { parseQrPayload } from "./atk-signing.ts";
import { KOSOVO_TIME_ZONE } from "./numbering.ts";

/**
 * A printable receipt as data: typed lines for an 80 mm
 * roll, independent of any printer. A renderer (ESC/POS, preview) walks `lines` in order.
 * Text is plain Unicode (Albanian "ë", "ç"); the renderer picks the code page.
 *
 * Everything comes from the signed PosCoupon, so the printed figures are the ones ATK got.
 */

/** Characters per line at 80 mm in ESC/POS Font A (the usual 48-column layout). */
export const RECEIPT_COLUMNS = 48;

export const RECEIPT_TEXT = {
  eKupon: "e-kupon",
  copy: "KOPJE E KUPONIT",
  offline: "OFFLINE",
  offlineNote: "Kuponi u lëshua pa lidhje me ATK",
  cancel: "ANULIM I KUPONIT",
  return: "KTHIM",
  total: "TOTALI",
} as const;

export interface ReceiptVenue {
  name: string;
  /** NUI (fiscal number). */
  nui: string;
  address: string;
  vatNumber?: string;
  /** ATK's number for the business unit. */
  atkUnitNo?: string;
}

export interface ReceiptOptions {
  /** A reprint: marks the receipt "KOPJE E KUPONIT". */
  copy: boolean;
  /** Issued while offline: marks the receipt "OFFLINE". */
  offline: boolean;
  /** The daily receipt number as it should print, for example "0034". */
  receiptNo: string;
  /** The NUIKF. Must be the coupon's. */
  verificationNo: string;
  /** The operator's name; the coupon only carries the id ("name and ID"). */
  operatorName: string;
  /** Why: required for a Cancel (spec 25.11), optional for a Return, not allowed on a Sale. */
  reason?: string;
  /** `Base64(CitizenCoupon)|Base64(signature)`. Must be the coupon's. */
  qrPayload: string;
}

export type ReceiptAlign = "left" | "center" | "right";

export type ReceiptLine =
  /** The RKS logo, a bitmap the renderer owns. */
  | { kind: "logo" }
  | { kind: "text"; text: string; align: ReceiptAlign; style: "normal" | "bold" | "large" }
  /** Label left, value right, on one line. */
  | { kind: "columns"; left: string; right: string; bold: boolean }
  | { kind: "rule" }
  | { kind: "blank" }
  | { kind: "qr"; payload: string };

export interface Receipt {
  paperMm: 80;
  columns: typeof RECEIPT_COLUMNS;
  lines: readonly ReceiptLine[];
}

const PAYMENT_LABELS: Readonly<Record<PaymentType, string>> = {
  [PaymentType.UnknownPayment]: "Pagesë",
  [PaymentType.Cash]: "Para në dorë",
  [PaymentType.CreditCard]: "Kartelë",
  [PaymentType.Voucher]: "Vaçer",
  [PaymentType.Cheque]: "Çek",
  [PaymentType.CryptoCurrency]: "Kriptovalutë",
  [PaymentType.Other]: "Tjetër",
};

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: KOSOVO_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** "DD.MM.YYYY HH:MM:SS" in Kosovo time (Europe/Belgrade) for Unix seconds. */
export function formatReceiptTime(unixSeconds: number): string {
  const parts = timeFormat.formatToParts(new Date(unixSeconds * 1000));
  const get = (type: string): string => {
    const part = parts.find((p) => p.type === type);
    if (part === undefined) throw new Error(`Intl did not return a ${type} part`);
    return part.value;
  };
  return `${get("day")}.${get("month")}.${get("year")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

/** e4 as euros with four decimals: 15000 -> "1.5000". */
export function formatE4(e4: number): string {
  if (!Number.isSafeInteger(e4)) throw new RangeError(`e4 must be a safe integer, got ${e4}`);
  const abs = Math.abs(e4);
  return `${e4 < 0 ? "-" : ""}${Math.floor(abs / 10_000)}.${String(abs % 10_000).padStart(4, "0")}`;
}

/** Breaks `text` at spaces into lines of at most `width` characters; a longer word is cut. */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/).filter((w) => w !== "")) {
    let rest = word;
    while (rest.length > width) {
      if (current !== "") {
        out.push(current);
        current = "";
      }
      out.push(rest.slice(0, width));
      rest = rest.slice(width);
    }
    if (current === "") current = rest;
    else if (current.length + 1 + rest.length <= width) current += ` ${rest}`;
    else {
      out.push(current);
      current = rest;
    }
  }
  if (current !== "") out.push(current);
  return out;
}

/** The rate is not in the coupon; it follows from the letter (A exempt, C 0 %, D 8 %, E 18 %). */
function ratePercentOf(letter: string): number {
  const known = VAT_LETTERS.find((l) => l === letter);
  if (known === undefined) throw new RangeError(`unknown tax rate ${JSON.stringify(letter)}`);
  return VAT_RATE_PERCENT[known];
}

type Style = "normal" | "bold" | "large";

/** `t` as text lines of at most 48 columns, wrapped at spaces. */
function textLines(t: string, align: ReceiptAlign = "left", style: Style = "normal"): ReceiptLine[] {
  const parts = wrap(t, RECEIPT_COLUMNS);
  return (parts.length === 0 ? [""] : parts).map((part) => ({ kind: "text", text: part, align, style }));
}

function truncate(t: string, width: number): string {
  return t.length <= width ? t : `${t.slice(0, width - 1)}…`;
}

/**
 * Label left, value right. If both fit on one line (with a space between) that is one `columns`
 * line; otherwise the label is wrapped onto text lines, the value stays on the last one if it
 * fits there, else goes on a right-aligned line of its own (cut with an ellipsis past 48).
 */
function pair(left: string, right: string, bold = false): ReceiptLine[] {
  if (left.length + 1 + right.length <= RECEIPT_COLUMNS) return [{ kind: "columns", left, right, bold }];
  const style: Style = bold ? "bold" : "normal";
  const value = truncate(right, RECEIPT_COLUMNS);
  const labelLines = wrap(left.trim(), RECEIPT_COLUMNS);
  const last = labelLines.pop();
  const out: ReceiptLine[] = labelLines.map((t) => ({ kind: "text", text: t, align: "left", style }));
  if (last !== undefined && last.length + 1 + value.length <= RECEIPT_COLUMNS) {
    out.push({ kind: "columns", left: last, right: value, bold });
  } else {
    if (last !== undefined) out.push({ kind: "text", text: last, align: "left", style });
    out.push({ kind: "text", text: value, align: "right", style });
  }
  return out;
}
const RULE: ReceiptLine = { kind: "rule" };

/**
 * Lays out `coupon` (the signed PosCoupon) as an 80 mm receipt. Throws unless `options` agree
 * with the coupon: same NUIKF, and a QR whose CitizenCoupon names the same coupon and total.
 * Totals are shown as the coupon states them; cancel and return print positive amounts under
 * their own heading with the original coupon's number and the reason. Every text line and every
 * label/value pair fits in 48 columns: long text is wrapped, an over-long value is cut with "…".
 */
export function buildReceipt(coupon: PosCoupon, venue: ReceiptVenue, options: ReceiptOptions): Receipt {
  if (options.receiptNo.trim() === "") throw new RangeError("receiptNo must not be empty");
  if (options.verificationNo !== coupon.VerificationNo) {
    throw new RangeError(`verificationNo ${options.verificationNo} is not the coupon's ${coupon.VerificationNo}`);
  }
  const { citizen } = parseQrPayload(options.qrPayload);
  if (citizen.CouponId !== coupon.CouponId || citizen.Total !== coupon.Total || citizen.VerificationNo !== coupon.VerificationNo) {
    throw new RangeError("qrPayload does not belong to this coupon");
  }
  if (coupon.Type === CouponType.UnknownType) throw new RangeError("coupon type must be Sale, Cancel or Return");

  const reason = options.reason?.trim() ?? "";
  if (coupon.Type === CouponType.Cancel && reason === "") throw new RangeError("a cancel receipt needs the reason");
  if (coupon.Type === CouponType.Sale && options.reason !== undefined) throw new RangeError("a sale has no reason");
  if (options.operatorName.trim() === "") throw new RangeError("operatorName must not be empty");

  const lines: ReceiptLine[] = [{ kind: "logo" }];
  const push = (...more: ReceiptLine[]): void => {
    lines.push(...more);
  };
  if (options.offline) push(...textLines(RECEIPT_TEXT.offline, "center", "large"));

  push(...textLines(venue.name, "center", "bold"));
  push(...textLines(`NUI: ${venue.nui}`, "center"));
  if (venue.vatNumber !== undefined) push(...textLines(`Nr. TVSH: ${venue.vatNumber}`, "center"));
  push(...textLines(venue.address, "center"));
  if (venue.atkUnitNo !== undefined) push(...textLines(`Njësia ATK: ${venue.atkUnitNo}`, "center"));
  push(RULE);

  push(...textLines(RECEIPT_TEXT.eKupon, "center", "bold"));
  if (coupon.Type === CouponType.Cancel || coupon.Type === CouponType.Return) {
    push(...textLines(coupon.Type === CouponType.Cancel ? RECEIPT_TEXT.cancel : RECEIPT_TEXT.return, "center", "bold"));
    push(...textLines(`Kuponi origjinal: ${coupon.ReferenceNo}`, "center"));
    if (reason !== "") push(...textLines(`Arsyeja: ${reason}`, "left"));
  }
  if (options.copy) push(...textLines(RECEIPT_TEXT.copy, "center", "bold"));
  push(RULE);

  push(...pair("Nr. i kuponit", options.receiptNo));
  push(...pair("ID e kuponit", String(coupon.CouponId)));
  push(...pair("Data", formatReceiptTime(Number(coupon.Time))));
  push(...pair("SEF ID", `${coupon.BranchId}-${coupon.BusinessId}-${coupon.PosId}`));
  push(...pair("Operatori", `${options.operatorName.trim()} (${coupon.OperatorId})`));
  push(RULE);

  for (const item of coupon.Items) {
    push(...textLines(item.Name));
    push(...pair(`  ${item.Quantity} x ${formatE4(Number(item.Price))}`, `${formatMinor(Number(item.Total))} ${item.TaxRate}`));
  }
  push(RULE);

  push(...pair(RECEIPT_TEXT.total, formatMinor(Number(coupon.Total)), true));
  for (const payment of coupon.Payments) {
    push(...pair(PAYMENT_LABELS[payment.Type] ?? PAYMENT_LABELS[PaymentType.UnknownPayment], formatMinor(Number(payment.Amount))));
  }
  push(RULE);

  for (const group of coupon.TaxGroups) {
    push(
      ...pair(
        `${group.TaxRate} (${ratePercentOf(group.TaxRate)}%) baza ${formatMinor(Number(group.TotalForTax))}`,
        `TVSH ${formatMinor(Number(group.TotalTax))}`,
      ),
    );
  }
  push(...pair("Totali pa TVSH", formatMinor(Number(coupon.TotalNoTax))));
  push(...pair("TVSH gjithsej", formatMinor(Number(coupon.TotalTax))));
  push(RULE);

  push({ kind: "qr", payload: options.qrPayload });
  push(...textLines(`NUIKF: ${coupon.VerificationNo}`, "center", "bold"));
  if (options.offline) push(...textLines(RECEIPT_TEXT.offlineNote, "center"));
  if (options.copy) push(...textLines(RECEIPT_TEXT.copy, "center", "bold"));
  push({ kind: "blank" });

  return { paperMm: 80, columns: RECEIPT_COLUMNS, lines };
}
