import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SecretBox } from "./till-key.ts";

/**
 * The station token at rest, beside the till key. Same rule as the key: it is written only after the OS has
 * encrypted it (Electron `safeStorage`), and if the OS cannot encrypt, nothing is written. The token is a
 * 365-day bearer for the venue's feed; in plaintext on disk it would be a stolen station. It never leaves the
 * main process: the renderer sees `PairingState`, which has no token.
 */

export const STATION_TOKEN_FILE = "station-token.enc";

/** What is stored: the token and the facts the backend gave with it. */
export interface StoredPairing {
  token: string;
  stationId: string;
  stationName: string;
  venueId: string;
  publicKeyFingerprint: string;
}

export type TokenStoreFailure = "unavailable" | "unreadable" | "unwritable";

export class TokenStoreError extends Error {
  readonly reason: TokenStoreFailure;
  constructor(reason: TokenStoreFailure, message: string) {
    super(message);
    this.name = "TokenStoreError";
    this.reason = reason;
  }
}

/** True if the OS can encrypt. Never throws; a failed check counts as "no". */
export async function canEncrypt(box: SecretBox): Promise<boolean> {
  try {
    return await box.isAsyncEncryptionAvailable();
  } catch {
    return false;
  }
}

/** Encrypts and stores the pairing. Throws only `TokenStoreError`; on failure nothing is left behind. */
export async function saveStationToken(dir: string, box: SecretBox, pairing: StoredPairing): Promise<void> {
  if (!(await canEncrypt(box))) {
    throw new TokenStoreError("unavailable", "The operating system cannot encrypt secrets (safeStorage is unavailable), so the station token is not stored. Nothing was written.");
  }
  const file = join(dir, STATION_TOKEN_FILE);
  try {
    const encrypted = await box.encryptStringAsync(JSON.stringify(pairing));
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    try {
      writeFileSync(tmp, encrypted, { mode: 0o600 });
      renameSync(tmp, file);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
  } catch (cause) {
    throw new TokenStoreError("unwritable", `The station token could not be encrypted and stored in ${file}: ${messageOf(cause)}`);
  }
}

/** The stored pairing, or null if there is none. Throws only `TokenStoreError`. */
export async function loadStationToken(dir: string, box: SecretBox): Promise<StoredPairing | null> {
  const file = join(dir, STATION_TOKEN_FILE);
  if (!existsSync(file)) return null;
  if (!(await canEncrypt(box))) {
    throw new TokenStoreError("unavailable", `${file} exists but the operating system cannot decrypt it (safeStorage is unavailable).`);
  }
  try {
    const decrypted = await box.decryptStringAsync(readFileSync(file));
    const value: unknown = JSON.parse(decrypted.result);
    if (!isStoredPairing(value)) throw new Error("not a station pairing");
    return value;
  } catch (cause) {
    throw new TokenStoreError("unreadable", `The stored station token (${file}) could not be decrypted or parsed: ${messageOf(cause)}`);
  }
}

/** Removes the stored token (and a leftover temp file). Throws if the file cannot be removed. */
export function deleteStationToken(dir: string): void {
  const file = join(dir, STATION_TOKEN_FILE);
  rmSync(file, { force: true });
  rmSync(`${file}.tmp`, { force: true });
}

function isStoredPairing(value: unknown): value is StoredPairing {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v["token"] === "string" &&
    v["token"].length > 0 &&
    typeof v["stationId"] === "string" &&
    typeof v["stationName"] === "string" &&
    typeof v["venueId"] === "string" &&
    typeof v["publicKeyFingerprint"] === "string"
  );
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
