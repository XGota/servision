import { createHash, createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { exportPublicKeySpkiPem, generateTillKeyPair } from "@servision/fiscal";
import type { TillKeyFailure } from "../shared/ipc.ts";

/**
 * The till key at rest. ATK says the private key never leaves the machine that made it, so the
 * PKCS#8 PEM is written only after the OS has encrypted it (Electron `safeStorage`: Keychain on
 * macOS, DPAPI on Windows, a secret service on Linux). If the OS cannot encrypt, nothing is
 * written: a plaintext fiscal key on disk is worse than a station that says it cannot sell.
 */

/** The part of Electron's `safeStorage` this module uses, so tests can pass a fake. */
export interface SecretBox {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  /** `shouldReEncrypt`: the OS key has rotated, so the stored value should be encrypted again. */
  decryptStringAsync(encrypted: Buffer): Promise<{ shouldReEncrypt: boolean; result: string }>;
}

export const TILL_KEY_FILE = "till-key.enc";

/**
 * Why there is no till key (see `TillKeyFailure`). Every failure to load or create the key is one
 * of these, so the station can report it and keep running instead of crashing at startup.
 */
export class TillKeyError extends Error {
  readonly reason: TillKeyFailure;
  constructor(reason: TillKeyFailure, message: string) {
    super(message);
    this.name = "TillKeyError";
    this.reason = reason;
  }
}

export interface TillKey {
  /** Stays in the main process. Never sent to the renderer. */
  readonly privateKey: KeyObject;
  /** SPKI PEM. */
  readonly publicKeyPem: string;
  /** SHA-256 of the SPKI DER, uppercase hex in groups of four: "A1B2 C3D4 ...". */
  readonly fingerprint: string;
  /** True if this call generated the key. */
  readonly created: boolean;
  /** Set when the key loaded fine but could not be re-encrypted after an OS key rotation. */
  readonly warning?: string;
}

export interface LoadOptions {
  /**
   * How many entries the fiscal journal holds, or "unknown" if it could not be read. A missing key
   * file next to a non-empty (or unreadable) journal means the key was lost, not that this is a
   * first run: a new key would silently change the fiscal identity, so none is created.
   */
  journalEntries: number | "unknown";
}

export function fingerprintOf(publicKey: KeyObject): string {
  const hex = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex").toUpperCase();
  return hex.match(/.{4}/g)!.join(" ");
}

/**
 * Loads the till key from `dir`, or generates and stores one on first run. Throws only
 * `TillKeyError`. A stored key that cannot be read is an error, never a reason to make a new key:
 * replacing it would orphan every receipt signed so far.
 */
export async function loadOrCreateTillKey(dir: string, box: SecretBox, options: LoadOptions): Promise<TillKey> {
  const file = join(dir, TILL_KEY_FILE);
  const exists = existsSync(file);

  if (!exists && options.journalEntries !== 0) {
    throw new TillKeyError(
      "missing",
      options.journalEntries === "unknown"
        ? `The till key file (${file}) is missing and the journal could not be read, so no new key is created. Restore the key file or the journal.`
        : `The till key file (${file}) is missing but the journal has ${options.journalEntries} entries. A new key would change the fiscal identity, so none is created. Restore the key file.`,
    );
  }

  let available: boolean;
  try {
    available = await box.isAsyncEncryptionAvailable();
  } catch (cause) {
    throw new TillKeyError("unavailable", `Could not ask the operating system whether it can encrypt secrets: ${messageOf(cause)}`);
  }
  if (!available) {
    throw new TillKeyError(
      "unavailable",
      "The operating system cannot encrypt secrets (safeStorage is unavailable), so the till key is neither created nor read. Nothing was written.",
    );
  }

  if (exists) {
    let privateKey: KeyObject;
    let shouldReEncrypt = false;
    try {
      const decrypted = await box.decryptStringAsync(readFileSync(file));
      shouldReEncrypt = decrypted.shouldReEncrypt;
      privateKey = createPrivateKey({ key: decrypted.result, format: "pem", type: "pkcs8" });
    } catch (cause) {
      throw new TillKeyError("unreadable", `The stored till key (${file}) could not be decrypted or parsed: ${messageOf(cause)}`);
    }
    if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
      throw new TillKeyError("unreadable", `The stored till key (${file}) is not an ECDSA P-256 key.`);
    }
    if (shouldReEncrypt) {
      // The key loaded, so a failed refresh must not take the station down: keep it and say so.
      try {
        await store(file, privateKey, box);
      } catch (cause) {
        return describe(privateKey, false, `The till key loaded, but re-encrypting it after an OS key change failed: ${messageOf(cause)}`);
      }
    }
    return describe(privateKey, false);
  }

  const { privateKey } = generateTillKeyPair();
  try {
    await store(file, privateKey, box);
  } catch (cause) {
    throw new TillKeyError("unwritable", `The new till key could not be encrypted and stored in ${file}: ${messageOf(cause)}`);
  }
  return describe(privateKey, true);
}

async function store(file: string, privateKey: KeyObject, box: SecretBox): Promise<void> {
  const encrypted = await box.encryptStringAsync(privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  // Write beside the target and rename, so a crash never leaves a half-written key file.
  const tmp = `${file}.tmp`;
  try {
    writeFileSync(tmp, encrypted, { mode: 0o600 });
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function describe(privateKey: KeyObject, created: boolean, warning?: string): TillKey {
  const publicKey = createPublicKey(privateKey);
  const key = { privateKey, publicKeyPem: exportPublicKeySpkiPem(publicKey), fingerprint: fingerprintOf(publicKey), created };
  return warning === undefined ? key : { ...key, warning };
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
