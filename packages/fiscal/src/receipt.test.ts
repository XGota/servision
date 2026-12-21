import { describe, expect, it } from "vitest";
import { CouponType, PaymentType } from "./atk-coupon.ts";
import type { CouponLineInput } from "./coupon.ts";
import { buildReceipt, formatE4, formatReceiptTime, RECEIPT_COLUMNS, type Receipt, type ReceiptOptions, type ReceiptVenue } from "./receipt.ts";
import { computeFiscalTotals } from "./totals.ts";
import { exampleLines, qrFor, sale } from "./receipt-fixtures.ts";

const venue: ReceiptVenue = { name: "Bar Rugova", nui: "811234567", address: "Rr. Nëna Terezë 12, 10000 Prishtinë", vatNumber: "330123456", atkUnitNo: "5" };
const pos = sale();
const qr = qrFor(exampleLines);
const options: ReceiptOptions = { copy: false, offline: false, receiptNo: "0034", verificationNo: "NUIKF-1", operatorName: "Arben Krasniqi", qrPayload: qr };

/** A plain-text rendering, enough to read the layout in assertions. */
function render(receipt: Receipt): string[] {
  return receipt.lines.map((l) => {
    switch (l.kind) {
      case "logo":
        return "[LOGO]";
      case "text":
        return l.text;
      case "columns":
        return `${l.left}${" ".repeat(Math.max(1, receipt.columns - l.left.length - l.right.length))}${l.right}`;
      case "rule":
        return "-".repeat(receipt.columns);
      case "blank":
        return "";
      case "qr":
        return `[QR ${l.payload}]`;
    }
  });
}

describe("buildReceipt", () => {
  const receipt = buildReceipt(pos, venue, options);
  const text = render(receipt);

  it("is an 80 mm, 48 column structure that starts with the logo", () => {
    expect(receipt.paperMm).toBe(80);
    expect(receipt.columns).toBe(RECEIPT_COLUMNS);
    expect(receipt.lines[0]).toEqual({ kind: "logo" });
  });

  it("prints venue, NUI, address and the e-kupon mark", () => {
    expect(text).toContain("Bar Rugova");
    expect(text).toContain("NUI: 811234567");
    expect(text).toContain("Nr. TVSH: 330123456");
    expect(text).toContain("Rr. Nëna Terezë 12, 10000 Prishtinë");
    expect(text).toContain("e-kupon");
  });

  it("prints receipt number, coupon id, Kosovo date-time and SEF ID", () => {
    expect(text).toContain(`Nr. i kuponit${" ".repeat(48 - 13 - 4)}0034`);
    expect(text.some((l) => /^ID e kuponit\s+1001$/.test(l))).toBe(true);
    expect(text.some((l) => /^Data\s+14\.11\.2023 23:13:20$/.test(l))).toBe(true);
    expect(text.some((l) => /^SEF ID\s+1-811234567-2$/.test(l))).toBe(true);
    expect(text.some((l) => /^Operatori\s+Arben Krasniqi \(op1\)$/.test(l))).toBe(true);
  });

  it("prints items as quantity x unit price (4 decimals), line total and VAT letter", () => {
    expect(text).toContain("Item 2");
    expect(text).toContain("  2 x 3.0000" + " ".repeat(48 - 12 - 6) + "6.00 E");
    expect(text).toContain("  3 x 1.5000" + " ".repeat(48 - 12 - 6) + "4.50 C");
    expect(text).toContain("  4 x 0.8000" + " ".repeat(48 - 12 - 6) + "3.20 D");
  });

  it("prints totals, payments and the per-letter VAT breakdown of the ATK example", () => {
    expect(text.some((l) => /^TOTALI\s+18\.20$/.test(l))).toBe(true);
    expect(text.some((l) => /^Para në dorë\s+5\.00$/.test(l))).toBe(true);
    expect(text.some((l) => /^Kartelë\s+10\.00$/.test(l))).toBe(true);
    expect(text.some((l) => /^Vaçer\s+3\.20$/.test(l))).toBe(true);
    expect(text.some((l) => /^C \(0%\) baza 4\.50\s+TVSH 0\.00$/.test(l))).toBe(true);
    expect(text.some((l) => /^D \(8%\) baza 2\.96\s+TVSH 0\.24$/.test(l))).toBe(true);
    expect(text.some((l) => /^E \(18%\) baza 8\.89\s+TVSH 1\.61$/.test(l))).toBe(true);
    expect(text.some((l) => /^Totali pa TVSH\s+16\.35$/.test(l))).toBe(true);
    expect(text.some((l) => /^TVSH gjithsej\s+1\.85$/.test(l))).toBe(true);
  });

  it("prints the QR payload and the NUIKF, and no copy or offline marks by default", () => {
    expect(receipt.lines).toContainEqual({ kind: "qr", payload: qr });
    expect(text).toContain("NUIKF: NUIKF-1");
    expect(text.join("\n")).not.toMatch(/KOPJE E KUPONIT|OFFLINE/);
  });

  it("marks a copy KOPJE E KUPONIT, at the top and the bottom", () => {
    const copy = render(buildReceipt(pos, venue, { ...options, copy: true }));
    expect(copy.filter((l) => l === "KOPJE E KUPONIT")).toHaveLength(2);
    expect(copy.indexOf("KOPJE E KUPONIT")).toBeLessThan(copy.indexOf("NUIKF: NUIKF-1"));
    expect(copy.at(-2)).toBe("KOPJE E KUPONIT");
  });

  it("marks an offline receipt with a large OFFLINE line", () => {
    const offline = buildReceipt(pos, venue, { ...options, offline: true });
    expect(offline.lines[1]).toEqual({ kind: "text", text: "OFFLINE", align: "center", style: "large" });
    expect(render(offline).join("\n")).toContain("Kuponi u lëshua pa lidhje me ATK");
  });

  it("every line fits in 48 columns, long names wrapped", () => {
    const items: CouponLineInput[] = [{ name: "Pizza Margherita me djathë shumë të madh dhe domate të freskëta nga Kosova", quantity: 1, unitPriceE4: 50000, vat: "E" }];
    const pay = { payments: [{ type: PaymentType.Cash, amountMinor: 500 }] };
    const long = sale(pay, items);
    const longQr = qrFor(items, pay);
    const lines = render(buildReceipt(long, venue, { ...options, qrPayload: longQr })).filter((l) => !l.startsWith("[QR"));
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(48);
    expect(lines.filter((l) => l.startsWith("Pizza") || l.includes("Kosova")).length).toBe(2);
  });

  it("prints a cancel and a return under their own heading with the original number", () => {
    const cancelPos = sale({ type: CouponType.Cancel, referenceNo: 1001, couponId: 1002 });
    const cancel = render(buildReceipt(cancelPos, venue, { ...options, reason: "Gabim në porosi", qrPayload: qrFor(exampleLines, { type: CouponType.Cancel, referenceNo: 1001, couponId: 1002 }) }));
    expect(cancel).toContain("ANULIM I KUPONIT");
    expect(cancel).toContain("Kuponi origjinal: 1001");
    expect(cancel).toContain("Arsyeja: Gabim në porosi");
    const returnPos = sale({ type: CouponType.Return, referenceNo: 1001, couponId: 1003 });
    const ret = render(buildReceipt(returnPos, venue, { ...options, qrPayload: qrFor(exampleLines, { type: CouponType.Return, referenceNo: 1001, couponId: 1003 }) }));
    expect(ret).toContain("KTHIM");
    expect(ret.join("\n")).not.toContain("Arsyeja");
    expect(ret).toContain("Kuponi origjinal: 1001");
    expect(render(buildReceipt(pos, venue, options))).not.toContain("Kuponi origjinal: 1001");
  });

  it("refuses options that disagree with the coupon", () => {
    expect(() => buildReceipt(pos, venue, { ...options, verificationNo: "OTHER" })).toThrow(/verificationNo/);
    expect(() => buildReceipt(pos, venue, { ...options, receiptNo: " " })).toThrow(/receiptNo/);
    expect(() => buildReceipt(pos, venue, { ...options, qrPayload: "not a qr" })).toThrow(TypeError);
    expect(() => buildReceipt(pos, venue, { ...options, operatorName: " " })).toThrow(/operatorName/);
    expect(() => buildReceipt(pos, venue, { ...options, reason: "x" })).toThrow(/sale has no reason/);
    const cancelOpts = { ...options, qrPayload: qrFor(exampleLines, { type: CouponType.Cancel, referenceNo: 1001, couponId: 1002 }) };
    const cancelPos = sale({ type: CouponType.Cancel, referenceNo: 1001, couponId: 1002 });
    expect(() => buildReceipt(cancelPos, venue, cancelOpts)).toThrow(/needs the reason/);
    expect(() => buildReceipt(cancelPos, venue, { ...cancelOpts, reason: "  " })).toThrow(/needs the reason/);
    const other = qrFor(exampleLines, { couponId: 9999 });
    expect(() => buildReceipt(pos, venue, { ...options, qrPayload: other })).toThrow(/qrPayload/);
  });
});

describe("width", () => {
  const LONG = "Nje emer shume i gjate pa asnje hapesire per te provuar cdo kufi te gjeresise se letres termike ".repeat(2).trim();
  const NOSPACE = "X".repeat(80);

  function widths(receipt: Receipt): { line: string; width: number }[] {
    return receipt.lines.flatMap((l) => {
      if (l.kind === "text") return [{ line: l.text, width: l.text.length }];
      // a columns line needs at least one space between its two sides
      if (l.kind === "columns") return [{ line: `${l.left} | ${l.right}`, width: l.left.length + 1 + l.right.length }];
      return [];
    });
  }

  it("wraps or cuts every line to 48 columns, with very long venue, names, operator, reason and amounts", () => {
    const items: CouponLineInput[] = [
      { name: LONG, quantity: 1000, unitPriceE4: 5_000_000_000, vat: "E" },
      { name: NOSPACE, quantity: 3, unitPriceE4: 123_456_789, vat: "D" },
      { name: "Kafe", quantity: 1, unitPriceE4: 10_000, vat: "A" },
    ];
    const amountMinor = computeFiscalTotals(items).totalMinor;
    const longVenue: ReceiptVenue = { name: LONG, nui: NOSPACE, address: LONG, vatNumber: NOSPACE, atkUnitNo: NOSPACE };
    for (const type of [CouponType.Sale, CouponType.Cancel, CouponType.Return]) {
      const o = type === CouponType.Sale ? {} : { type, referenceNo: 1001, couponId: 1002 };
      const pay = { payments: [{ type: PaymentType.Cash, amountMinor }] };
      const coupon = sale({ ...pay, ...o, operatorId: NOSPACE }, items);
      const receipt = buildReceipt(coupon, longVenue, {
        copy: true,
        offline: true,
        receiptNo: NOSPACE,
        verificationNo: "NUIKF-1",
        operatorName: LONG,
        ...(type === CouponType.Sale ? {} : { reason: LONG }),
        qrPayload: qrFor(items, { ...pay, ...o }),
      });
      const wide = widths(receipt).filter((w) => w.width > RECEIPT_COLUMNS);
      expect(wide).toEqual([]);
      expect(widths(receipt).length).toBeGreaterThan(30);
    }
  });

  it("keeps all of the text when it wraps", () => {
    const pay = { payments: [{ type: PaymentType.Cash, amountMinor: 100 }] };
    const items: CouponLineInput[] = [{ name: "Kafe", quantity: 1, unitPriceE4: 10_000, vat: "A" }];
    const receipt = buildReceipt(sale({ ...pay, operatorId: "op1" }, items), { ...venue, name: LONG }, { ...options, qrPayload: qrFor(items, pay) });
    const centered = receipt.lines.filter((l) => l.kind === "text" && l.style === "bold" && l.align === "center").map((l) => (l as { text: string }).text);
    expect(centered.join(" ")).toContain(LONG);
  });
});

describe("formatting", () => {
  it("formatReceiptTime uses Europe/Belgrade, so summer and winter differ by DST", () => {
    expect(formatReceiptTime(1_700_000_000)).toBe("14.11.2023 23:13:20"); // CET, UTC+1
    expect(formatReceiptTime(Date.UTC(2023, 6, 1, 10, 0, 0) / 1000)).toBe("01.07.2023 12:00:00"); // CEST, UTC+2
    expect(formatReceiptTime(Date.UTC(2023, 5, 30, 22, 30, 0) / 1000)).toBe("01.07.2023 00:30:00"); // midnight shows as 00, not 24
  });

  it("formatE4 prints four decimals", () => {
    expect(formatE4(15000)).toBe("1.5000");
    expect(formatE4(3333)).toBe("0.3333");
    expect(formatE4(5)).toBe("0.0005");
    expect(formatE4(0)).toBe("0.0000");
    expect(() => formatE4(0.5)).toThrow(RangeError);
  });
});
