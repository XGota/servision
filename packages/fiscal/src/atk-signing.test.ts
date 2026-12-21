import { createHash, createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCitizenCoupon, buildPosCoupon, CouponType, PaymentType, type CouponContext } from "./atk-coupon.ts";
import { encodePosCoupon, parseQrPayload, qrPayload, signCoupon, submitBody, verifyCoupon } from "./atk-signing.ts";
import { buildCouponDraft } from "./coupon.ts";
import { generateTillKeyPair, SIGNATURE_ENCODING, signBase64Text, signBytes, verifyBase64Text } from "./keys.ts";

const draft = buildCouponDraft([
  { name: "Espresso", quantity: 2, unitPriceE4: 12000, vat: "E" },
  { name: "Bread", quantity: 1, unitPriceE4: 8000, vat: "D" },
]);
const context: CouponContext = {
  businessId: 811234567,
  branchId: 1,
  posId: 2,
  applicationId: 77,
  couponId: 1001,
  verificationNo: "NUIKF-1",
  type: CouponType.Sale,
  operatorId: "op1",
  location: "Prishtine",
  payments: [{ type: PaymentType.Cash, amountMinor: 320 }],
  clock: () => 1_700_000_000_000,
};
const STD_B64 = /^[A-Za-z0-9+/]+={0,2}$/;

describe("signCoupon / verifyCoupon", () => {
  const { privateKey, publicKey } = generateTillKeyPair();
  const pos = buildPosCoupon(draft, context);
  const bytes = encodePosCoupon(pos);
  const signed = signCoupon(bytes, privateKey);

  it("signs and verifies, with standard padded Base64 text", () => {
    expect(signed.base64Proto).toBe(Buffer.from(bytes).toString("base64"));
    expect(signed.base64Proto).toMatch(STD_B64);
    expect(signed.signatureB64).toMatch(STD_B64);
    expect(signed.signatureB64.length % 4).toBe(0);
    expect(verifyCoupon(signed, publicKey)).toBe(true);
  });

  it("the signature is DER (SEQUENCE, 70 to 72 bytes), not 64-byte P1363", () => {
    expect(SIGNATURE_ENCODING).toBe("der");
    const der = Buffer.from(signed.signatureB64, "base64");
    expect(der[0]).toBe(0x30);
    expect(der[1]).toBe(der.length - 2);
    expect(der.length).toBeGreaterThanOrEqual(68);
    expect(der.length).toBeLessThanOrEqual(72);
  });

  it("is an ordinary SHA-256 ECDSA signature over the ASCII bytes of the Base64 text (independent check)", () => {
    const text = Buffer.from(signed.base64Proto, "ascii");
    const ok = createVerify("sha256").update(text).verify(publicKey, Buffer.from(signed.signatureB64, "base64"));
    expect(ok).toBe(true);
  });

  it("a signature over the raw protobuf bytes does not verify as a coupon signature", () => {
    const overRaw = Buffer.from(signBytes(privateKey, bytes)).toString("base64");
    expect(verifyCoupon({ base64Proto: signed.base64Proto, signatureB64: overRaw }, publicKey)).toBe(false);
    // and independently of our own verify
    const text = Buffer.from(signed.base64Proto, "ascii");
    expect(createVerify("sha256").update(text).verify(publicKey, Buffer.from(overRaw, "base64"))).toBe(false);
  });

  it("a double-hashed signature (SHA-256 of SHA-256 of the text) does not verify", () => {
    const text = Buffer.from(signed.base64Proto, "ascii");
    const inner = createHash("sha256").update(text).digest();
    // signBytes hashes once more, so this is ECDSA over SHA-256(SHA-256(text))
    const doubleHashed = Buffer.from(signBytes(privateKey, inner)).toString("base64");
    expect(verifyCoupon({ base64Proto: signed.base64Proto, signatureB64: doubleHashed }, publicKey)).toBe(false);
    expect(createVerify("sha256").update(text).verify(publicKey, Buffer.from(doubleHashed, "base64"))).toBe(false);
  });

  it("changing one character of the Base64 text fails verification", () => {
    const text = signed.base64Proto;
    const i = Math.floor(text.length / 2);
    const swapped = text[i] === "A" ? "B" : "A";
    const tampered = text.slice(0, i) + swapped + text.slice(i + 1);
    expect(verifyCoupon({ ...signed, base64Proto: tampered }, publicKey)).toBe(false);
  });

  it("a flipped signature byte, another key, or malformed Base64 fail without throwing", () => {
    const sig = Buffer.from(signed.signatureB64, "base64");
    sig[sig.length - 1] = (sig[sig.length - 1] ?? 0) ^ 1;
    expect(verifyCoupon({ ...signed, signatureB64: sig.toString("base64") }, publicKey)).toBe(false);
    expect(verifyCoupon(signed, generateTillKeyPair().publicKey)).toBe(false);
    expect(verifyCoupon({ ...signed, signatureB64: "not base64!" }, publicKey)).toBe(false);
  });

  it("refuses to sign text that is not standard Base64", () => {
    expect(() => signBase64Text(privateKey, "ab-_")).toThrow(TypeError);
    expect(() => signBase64Text(privateKey, "abc")).toThrow(TypeError);
  });

  it("the submit body is { details, signature } and verifies", () => {
    const body = submitBody(pos, privateKey);
    expect(Object.keys(body)).toEqual(["details", "signature"]);
    expect(body.details).toBe(signed.base64Proto);
    expect(verifyBase64Text(publicKey, body.details, body.signature)).toBe(true);
  });
});

describe("qrPayload", () => {
  const { privateKey, publicKey } = generateTillKeyPair();
  const citizen = buildCitizenCoupon(draft, context);
  const payload = qrPayload(citizen, privateKey);

  it("has exactly one '|' between two standard Base64 parts", () => {
    expect(payload.split("|")).toHaveLength(2);
    for (const part of payload.split("|")) expect(part).toMatch(STD_B64);
  });

  it("parses back to the citizen coupon, and the signature verifies", () => {
    const parsed = parseQrPayload(payload);
    expect(parsed.citizen).toEqual(citizen);
    expect(verifyCoupon(parsed, publicKey)).toBe(true);
  });

  it("rejects payloads without exactly one '|'", () => {
    expect(() => parseQrPayload("abcd")).toThrow(TypeError);
    expect(() => parseQrPayload("abcd|abcd|abcd")).toThrow(TypeError);
    expect(() => parseQrPayload("|")).toThrow(TypeError);
    expect(() => parseQrPayload("abcd|")).toThrow(TypeError);
    expect(() => parseQrPayload("|abcd")).toThrow(TypeError);
  });
});
