import { e4ToMinor, formatMinor } from "@servision/domain";
import {
  CouponType,
  KOSOVO_TIME_ZONE,
  PaymentType,
  buildCitizenCoupon,
  buildCouponDraft,
  generateTillKeyPair,
  qrPayload,
  type CouponContext,
  type TillKeyPair,
} from "@servision/fiscal";
import { EscPos } from "./escpos.ts";

/**
 * The test receipt: an 80 mm ESC/POS byte stream with a sample CitizenCoupon in the QR. It is
 * signed with a throwaway key generated for each receipt, never the till key, so nothing printed
 * here can be mistaken for (or verified as) a receipt of this till. It is never sent to ATK and is
 * marked TEST on paper. The ids below are placeholders (the NUI is the prototype's `811234567`).
 */

export const VENUE_NAME = "Kafe Liria";

export interface TestReceiptOptions {
  /** Epoch ms. Injected so the output is reproducible. */
  now: number;
  /** A reprint: adds "KOPJE E KUPONIT". */
  copy: boolean;
  venueName?: string;
  /** The key that signs the QR. Default: a fresh throwaway pair. Tests pass one to check the signature. */
  signingKey?: TillKeyPair;
}

const SAMPLE_LINES = [
  { name: "Kafe espresso", quantity: 2, unitPriceE4: 12000, vat: "E" },
  { name: "Ëmbëlsirë trileçe", quantity: 1, unitPriceE4: 30000, vat: "E" },
] as const;

const dateTimeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: KOSOVO_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "31.10.2026 14:05" in Kosovo time. */
function formatDateTime(epochMs: number): string {
  const part = (type: string) => dateTimeFormat.formatToParts(new Date(epochMs)).find((p) => p.type === type)!.value;
  return `${part("day")}.${part("month")}.${part("year")} ${part("hour")}:${part("minute")}`;
}

export function buildTestReceipt(options: TestReceiptOptions): Uint8Array {
  const { now, copy } = options;
  const signingKey = options.signingKey ?? generateTillKeyPair();
  const venueName = options.venueName ?? VENUE_NAME;

  const draft = buildCouponDraft([...SAMPLE_LINES]);
  const totalMinor = draft.totals.totalMinor;
  const context: CouponContext = {
    businessId: 811234567,
    branchId: 1,
    posId: 1,
    applicationId: 1,
    couponId: 1,
    verificationNo: "TEST000000000001",
    type: CouponType.Sale,
    operatorId: "station",
    location: venueName,
    payments: [{ type: PaymentType.Cash, amountMinor: totalMinor }],
    clock: () => now,
  };
  const citizen = buildCitizenCoupon(draft, context);
  const payload = qrPayload(citizen, signingKey.privateKey);

  const p = new EscPos().init().codePage();
  p.align("center").bold().size(2, 2).line(venueName).size().bold(false);
  p.bold().line("e-kupon").bold(false);
  p.bold().size(2, 2).line("TEST").size(1, 2).line("NUK ËSHTË KUPON FISKAL").size().bold(false);
  if (copy) p.feed(1).bold().size(2, 1).line("KOPJE E KUPONIT").size().bold(false);
  p.align("left").rule();
  p.columns(formatDateTime(now), `Nr. ${context.couponId}`);
  p.rule();
  for (const line of draft.lines) {
    const gross = formatMinor(e4ToMinor(line.quantity * line.unitPriceE4));
    p.columns(`${line.quantity} x ${line.name}`, `${gross} ${line.vat}`);
  }
  p.rule();
  p.bold().size(1, 2).columns("TOTAL", `${formatMinor(totalMinor)} EUR`).size().bold(false);
  p.columns("Para në dorë", formatMinor(totalMinor));
  p.columns("TVSH e përfshirë", formatMinor(Number(citizen.TotalTax)));
  p.rule();
  p.align("center").feed(1).qr(payload, { moduleSize: 4 }).feed(1);
  p.line("QR me çelës provë, jo i kasës");
  p.line(`NUIKF ${context.verificationNo}`);
  p.line("Faleminderit!");
  p.feed(4).cut();
  return p.bytes();
}
