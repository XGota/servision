import { createHmac } from "node:crypto";

/** RFC 6238 test key "12345678901234567890" in Base32: the backend's dev admin secret (backend/README.md "Dev credentials"). */
export const DEV_TOTP_SECRET_BASE32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=-]/g, "").toUpperCase();
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const index = BASE32.indexOf(ch);
    if (index < 0) throw new Error(`not a Base32 character: ${ch}`);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

/** The step counter for a time: floor(seconds / period). */
export function totpStep(timeMs: number, periodSeconds = 30): number {
  return Math.floor(timeMs / 1000 / periodSeconds);
}

/** Milliseconds from `timeMs` to the start of the next step. */
export function msToNextStep(timeMs: number, periodSeconds = 30): number {
  const periodMs = periodSeconds * 1000;
  return periodMs - (timeMs % periodMs);
}

/** RFC 6238 with HMAC-SHA-1 (RFC 4226 dynamic truncation). */
export function totp(key: Uint8Array, timeMs: number, options: { periodSeconds?: number; digits?: number } = {}): string {
  const digits = options.digits ?? 6;
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(totpStep(timeMs, options.periodSeconds ?? 30)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(binary % 10 ** digits).padStart(digits, "0");
}
