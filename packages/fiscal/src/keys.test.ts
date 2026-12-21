import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  exportPublicKeySpkiPem,
  generateTillKeyPair,
  importPublicKeySpkiPem,
  signBytes,
  verifySignature,
} from "./keys.ts";

const enc = new TextEncoder();

describe("till key", () => {
  it("is ECDSA P-256 and exports the public key as SPKI PEM", () => {
    const { privateKey, publicKey } = generateTillKeyPair();
    expect(privateKey.asymmetricKeyType).toBe("ec");
    expect(privateKey.asymmetricKeyDetails?.namedCurve).toBe("prime256v1");
    const pem = exportPublicKeySpkiPem(publicKey);
    expect(pem).toMatch(/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+-----END PUBLIC KEY-----\n$/);
  });

  it("round-trips the PEM, and the imported key verifies", () => {
    const pair = generateTillKeyPair();
    const imported = importPublicKeySpkiPem(exportPublicKeySpkiPem(pair.publicKey));
    const data = enc.encode("receipt");
    expect(verifySignature(imported, data, signBytes(pair.privateKey, data))).toBe(true);
  });

  it("refuses a public key on another curve", () => {
    const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" }).publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(() => importPublicKeySpkiPem(p384)).toThrow(TypeError);
  });
});

describe("sign and verify", () => {
  it("a valid signature verifies", () => {
    const { privateKey, publicKey } = generateTillKeyPair();
    const data = enc.encode("SGVsbG8gS29zb3Zv");
    const signature = signBytes(privateKey, data);
    expect(verifySignature(publicKey, data, signature)).toBe(true);
  });

  it("uses ASN.1 DER: a SEQUENCE of 70 to 72 bytes, not 64-byte raw r||s", () => {
    const { privateKey } = generateTillKeyPair();
    const signature = signBytes(privateKey, enc.encode("x"));
    expect(signature[0]).toBe(0x30);
    expect(signature.length).toBeGreaterThanOrEqual(68);
    expect(signature.length).toBeLessThanOrEqual(72);
  });

  it("a tampered data byte fails verification", () => {
    const { privateKey, publicKey } = generateTillKeyPair();
    const data = enc.encode("total=18200");
    const signature = signBytes(privateKey, data);
    const tampered = data.slice();
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0x01;
    expect(verifySignature(publicKey, tampered, signature)).toBe(false);
  });

  it("a tampered signature byte fails verification", () => {
    const { privateKey, publicKey } = generateTillKeyPair();
    const data = enc.encode("total=18200");
    const signature = signBytes(privateKey, data);
    const tampered = signature.slice();
    const last = tampered.length - 1;
    tampered[last] = (tampered[last] ?? 0) ^ 0x01;
    expect(verifySignature(publicKey, data, tampered)).toBe(false);
  });

  it("another till's key fails verification", () => {
    const a = generateTillKeyPair();
    const b = generateTillKeyPair();
    const data = enc.encode("x");
    expect(verifySignature(b.publicKey, data, signBytes(a.privateKey, data))).toBe(false);
  });

  it("garbage or empty signatures are invalid, not exceptions", () => {
    const { publicKey } = generateTillKeyPair();
    const data = enc.encode("x");
    expect(verifySignature(publicKey, data, new Uint8Array(0))).toBe(false);
    expect(verifySignature(publicKey, data, new Uint8Array([1, 2, 3]))).toBe(false);
  });
});
