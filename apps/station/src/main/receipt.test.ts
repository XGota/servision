import { describe, expect, it } from "vitest";
import { exportPublicKeySpkiPem, generateTillKeyPair, importPublicKeySpkiPem, parseQrPayload, verifyCoupon } from "@servision/fiscal";
import { COLUMNS_80MM, QR_MAX_BYTES } from "./escpos.ts";
import { latin1, splitQr } from "./qr-test-util.ts";
import { buildTestReceipt } from "./receipt.ts";

const NOW = Date.UTC(2026, 9, 31, 13, 5); // 14:05 in Kosovo (UTC+1 after the DST change)
const signingKey = generateTillKeyPair();
const tillKey = generateTillKeyPair();

/** Drops the ESC/POS commands this receipt uses (init, code page, bold, align, feed, size, cut). */
const stripCommands = (s: string): string => s.replace(/\x1b@|\x1b[taEd][\s\S]|\x1d![\s\S]|\x1dVB\x00/g, "");

describe("buildTestReceipt", () => {
  const original = buildTestReceipt({ signingKey, now: NOW, copy: false });
  const copy = buildTestReceipt({ signingKey, now: NOW, copy: true });

  it("starts with init and PC858, and ends with a feed and a cut", () => {
    expect(Buffer.from(original.subarray(0, 5)).toString("hex")).toBe("1b40" + "1b7413");
    expect(Buffer.from(original.subarray(-7)).toString("hex")).toBe("1b6404" + "1d564200");
  });

  it("prints the venue, e-kupon, the sample lines, the date in Kosovo time and the total", () => {
    const text = latin1(original);
    expect(text).toContain("Kafe Liria");
    expect(text).toContain("e-kupon");
    expect(text).toContain("Kafe espresso");
    expect(text).toContain("31.10.2026 14:05");
    expect(text).toContain("5.40 EUR"); // 2 x 1.20 + 3.00
  });

  it("encodes Albanian letters as PC858 bytes, not UTF-8", () => {
    const hex = Buffer.from(original).toString("hex");
    expect(hex).toContain(Buffer.from("Para n").toString("hex") + "89"); // "Para në": ë = 0x89
    expect(hex).toContain(Buffer.from("trile").toString("hex") + "87"); // "trileç": ç = 0x87
    expect(hex).toContain("d3" + Buffer.from("mb").toString("hex")); // "Ëmb": Ë = 0xD3
    expect(hex).not.toContain("c3ab"); // UTF-8 ë
  });

  it("marks only the copy with KOPJE E KUPONIT", () => {
    expect(latin1(original)).not.toContain("KOPJE E KUPONIT");
    expect(latin1(copy)).toContain("KOPJE E KUPONIT");
  });

  it("puts a QR in the stream whose payload is a CitizenCoupon signed by the signing key", () => {
    const { data } = splitQr(original);
    expect(data.length).toBeLessThan(QR_MAX_BYTES);
    const parsed = parseQrPayload(data);
    expect(parsed.citizen.Total).toBe(540n);
    expect(parsed.citizen.VerificationNo).toBe("TEST000000000001");
    expect(verifyCoupon(parsed, importPublicKeySpkiPem(exportPublicKeySpkiPem(signingKey.publicKey)))).toBe(true);
    expect(verifyCoupon(parsed, tillKey.publicKey)).toBe(false);
  });

  it("without an injected key it signs with a fresh throwaway key each time, which no other key verifies", () => {
    const a = parseQrPayload(splitQr(buildTestReceipt({ now: NOW, copy: false })).data);
    const b = parseQrPayload(splitQr(buildTestReceipt({ now: NOW, copy: false })).data);
    expect(verifyCoupon(a, tillKey.publicKey)).toBe(false);
    expect(verifyCoupon(a, signingKey.publicKey)).toBe(false);
    expect(verifyCoupon(b, tillKey.publicKey)).toBe(false);
    expect(a.signatureB64).not.toBe(b.signatureB64);
  });

  it("marks the receipt TEST in bold double size and says it is not a fiscal receipt", () => {
    const text = latin1(original);
    expect(text).toContain("\x1bE\x01\x1d!\x11TEST\n"); // bold on, size 2x2, "TEST"
    expect(Buffer.from(original).toString("hex")).toContain("1d2101" + Buffer.from("NUK ").toString("hex") + "d3" + Buffer.from("SHT").toString("hex") + "d3"); // size 1x2, "NUK ËSHTË"
  });

  it("keeps every text line within the 48 columns of 80 mm paper", () => {
    for (const bytes of [original, copy]) {
      const { before, after } = splitQr(bytes);
      for (const line of stripCommands(before + after).split("\n")) {
        expect(line.length).toBeLessThanOrEqual(COLUMNS_80MM);
      }
    }
  });
});
