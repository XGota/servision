import { fromBinary, toBinary } from "@bufbuild/protobuf";
import type { KeyObject } from "node:crypto";
import { CitizenCouponSchema, PosCouponSchema, type CitizenCoupon, type PosCoupon } from "./atk-coupon.ts";
import { isStandardBase64, signBase64Text, verifyBase64Text } from "./keys.ts";

/**
 * Signing and transport of coupons, as in ATK's pos-golang:
 * protobuf bytes -> Base64 text -> SHA-256 of that text -> ECDSA (DER) -> Base64.
 */

export function encodePosCoupon(coupon: PosCoupon): Uint8Array {
  return toBinary(PosCouponSchema, coupon);
}

export function encodeCitizenCoupon(coupon: CitizenCoupon): Uint8Array {
  return toBinary(CitizenCouponSchema, coupon);
}

export interface SignedCoupon {
  /** Standard padded Base64 of the protobuf bytes. This text is what was signed. */
  base64Proto: string;
  /** Standard padded Base64 of the DER signature. */
  signatureB64: string;
}

/** Signs protobuf `bytes`: Base64 them, sign that text once. */
export function signCoupon(bytes: Uint8Array, privateKey: KeyObject): SignedCoupon {
  const base64Proto = Buffer.from(bytes).toString("base64");
  return { base64Proto, signatureB64: signBase64Text(privateKey, base64Proto) };
}

/** True only if `signatureB64` is the signature of exactly the text `base64Proto`. */
export function verifyCoupon(signed: SignedCoupon, publicKey: KeyObject): boolean {
  return verifyBase64Text(publicKey, signed.base64Proto, signed.signatureB64);
}

/** The QR text: Base64(CitizenCoupon) + "|" + Base64(signature). */
export function qrPayload(citizen: CitizenCoupon, privateKey: KeyObject): string {
  const { base64Proto, signatureB64 } = signCoupon(encodeCitizenCoupon(citizen), privateKey);
  return `${base64Proto}|${signatureB64}`;
}

/** Splits a QR text and decodes its coupon. Throws unless it is exactly two Base64 parts. */
export function parseQrPayload(payload: string): SignedCoupon & { citizen: CitizenCoupon } {
  const parts = payload.split("|");
  const [base64Proto, signatureB64] = parts;
  if (parts.length !== 2 || base64Proto === undefined || signatureB64 === undefined) {
    throw new TypeError('a QR payload has exactly one "|"');
  }
  if (!isStandardBase64(base64Proto) || !isStandardBase64(signatureB64)) throw new TypeError("QR parts must be standard Base64");
  return { base64Proto, signatureB64, citizen: fromBinary(CitizenCouponSchema, Buffer.from(base64Proto, "base64")) };
}

/** Body of `POST /pos/coupon`: `{ details, signature }`, both Base64. */
export function submitBody(pos: PosCoupon, privateKey: KeyObject): { details: string; signature: string } {
  const { base64Proto, signatureB64 } = signCoupon(encodePosCoupon(pos), privateKey);
  return { details: base64Proto, signature: signatureB64 };
}
