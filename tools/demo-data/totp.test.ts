import { describe, expect, it } from "vitest";
import { base32Decode, DEV_TOTP_SECRET_BASE32, msToNextStep, totp, totpStep } from "./totp.ts";

const KEY = Buffer.from("12345678901234567890", "ascii");

// RFC 6238 appendix B, SHA-1 column (8 digits), time in seconds.
const VECTORS: [number, string][] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("totp", () => {
  it.each(VECTORS)("matches RFC 6238 at t=%i with 8 digits", (seconds, expected) => {
    expect(totp(KEY, seconds * 1000, { digits: 8 })).toBe(expected);
  });

  it.each(VECTORS)("gives the last six digits at t=%i by default", (seconds, expected) => {
    expect(totp(KEY, seconds * 1000)).toBe(expected.slice(2));
  });

  it("keeps leading zeros", () => {
    expect(totp(KEY, 1111111109 * 1000)).toBe("081804");
  });

  it("is constant inside a 30 s step and changes at the boundary", () => {
    expect(totp(KEY, 30_000)).toBe(totp(KEY, 59_999));
    expect(totp(KEY, 59_999)).not.toBe(totp(KEY, 60_000));
  });

  it("the backend's dev secret in Base32 is the RFC test key", () => {
    expect(base32Decode(DEV_TOTP_SECRET_BASE32).toString("ascii")).toBe("12345678901234567890");
    expect(base32Decode("gezd gnbv-gy3t qojq gezd gnbv gy3t qojq").toString("ascii")).toBe("12345678901234567890");
  });

  it("rejects a character outside the Base32 alphabet", () => {
    expect(() => base32Decode("GEZ1")).toThrow();
  });

  it("step helpers", () => {
    expect(totpStep(59_999)).toBe(1);
    expect(totpStep(60_000)).toBe(2);
    expect(msToNextStep(60_000)).toBe(30_000);
    expect(msToNextStep(89_250)).toBe(750);
  });
});
