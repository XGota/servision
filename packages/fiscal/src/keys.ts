import { createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";

/**
 * Till key: ECDSA over P-256 (prime256v1), one per till.
 * ATK's README says the private key must never leave the machine that generated it, so this
 * module exposes the private key only as a `KeyObject`, never as bytes or PEM.
 */
export interface TillKeyPair {
  privateKey: KeyObject;
  publicKey: KeyObject;
}

export function generateTillKeyPair(): TillKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { privateKey, publicKey };
}

/** Public key as an SPKI PEM string ("-----BEGIN PUBLIC KEY-----"). */
export function exportPublicKeySpkiPem(publicKey: KeyObject): string {
  return publicKey.export({ type: "spki", format: "pem" }).toString();
}

/** Parses an SPKI PEM back into a key. Throws if it is not a P-256 public key. */
export function importPublicKeySpkiPem(pem: string): KeyObject {
  const key = createPublicKey({ key: pem, format: "pem", type: "spki" });
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new TypeError("expected an ECDSA P-256 public key");
  }
  return key;
}

/**
 * Signature encoding: ASN.1 DER (`SEQUENCE { r INTEGER, s INTEGER }`, 70 to 72 bytes), not
 * IEEE-P1363 (raw r || s, 64 bytes).
 *
 * Reference: ATK's pos-golang signer.go (commit e28cc25d32f315674c72ed5710cb2fba274f2714)
 * signs with Go's `ecdsa.SignASN1`, which returns DER, and Base64-encodes (standard alphabet,
 * padded) that DER. The ATK spec says the same ("ECDSA (ASN.1)").
 * Not yet confirmed against the TEST environment; if ATK expects P1363, change
 * `SIGNATURE_ENCODING` here and nothing else.
 */
export const SIGNATURE_ENCODING = "der" as const;

/**
 * Signs `data` with SHA-256. This hashes `data` exactly once, as `ecdsa.SignASN1` is fed a
 * SHA-256 digest in the reference. For a coupon, ATK signs the SHA-256 of the Base64 TEXT of
 * the protobuf (not of the protobuf bytes), so use `signBase64Text`, which makes that call
 * order impossible to get wrong. Never hash `data` yourself before calling this.
 */
export function signBytes(privateKey: KeyObject, data: Uint8Array): Uint8Array {
  return new Uint8Array(sign("sha256", data, { key: privateKey, dsaEncoding: SIGNATURE_ENCODING }));
}

const STANDARD_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** True for non-empty standard-alphabet Base64 with padding (RFC 4648 section 4), as Go's base64.StdEncoding. */
export function isStandardBase64(text: string): boolean {
  return text !== "" && STANDARD_BASE64.test(text);
}

/**
 * ATK's signing rule: SHA-256 over the bytes of the Base64 text of the protobuf coupon, then
 * ECDSA. Returns the DER signature as standard padded Base64. The text must already be
 * Base64; it is signed as written (its ASCII bytes), not decoded first.
 */
export function signBase64Text(privateKey: KeyObject, base64Text: string): string {
  if (!isStandardBase64(base64Text)) throw new TypeError("expected standard padded Base64 text");
  return Buffer.from(signBytes(privateKey, Buffer.from(base64Text, "ascii"))).toString("base64");
}

/** Counterpart of `signBase64Text`. Malformed Base64 in either argument is simply invalid (false). */
export function verifyBase64Text(publicKey: KeyObject, base64Text: string, signatureB64: string): boolean {
  if (!isStandardBase64(base64Text) || !isStandardBase64(signatureB64)) return false;
  return verifySignature(publicKey, Buffer.from(base64Text, "ascii"), Buffer.from(signatureB64, "base64"));
}

/**
 * True only if `signature` is a valid signature of exactly `data` under `publicKey`.
 * A malformed signature is simply invalid (false), never an exception.
 */
export function verifySignature(publicKey: KeyObject, data: Uint8Array, signature: Uint8Array): boolean {
  try {
    return verify("sha256", data, { key: publicKey, dsaEncoding: SIGNATURE_ENCODING }, signature);
  } catch {
    return false;
  }
}
