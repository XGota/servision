import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { importPublicKeySpkiPem, signBase64Text, verifyBase64Text } from "@servision/fiscal";
import { TILL_KEY_FILE, TillKeyError, loadOrCreateTillKey, type LoadOptions, type SecretBox } from "./till-key.ts";

/** Reversible and not plaintext: XOR with 0x5a, so a test can tell the file was "encrypted". */
function fakeBox(available = true, shouldReEncrypt = false): SecretBox {
  const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a));
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (s) => xor(Buffer.from(s, "utf8")),
    decryptStringAsync: async (b) => ({ shouldReEncrypt, result: xor(b).toString("utf8") }),
  };
}

/** A first run: the journal is empty. */
const FRESH: LoadOptions = { journalEntries: 0 };

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    chmodSync(dir, 0o700); // a test may have made it read-only
    rmSync(dir, { recursive: true, force: true });
  }
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "servision-key-"));
  dirs.push(d);
  return d;
};

describe("till key storage", () => {
  it("generates once, stores it encrypted, and loads the same key next time", async () => {
    const dir = tempDir();
    const first = await loadOrCreateTillKey(dir, fakeBox(), FRESH);
    expect(first.created).toBe(true);
    const second = await loadOrCreateTillKey(dir, fakeBox(), FRESH);
    expect(second.created).toBe(false);
    expect(second.publicKeyPem).toBe(first.publicKeyPem);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(readdirSync(dir)).toEqual([TILL_KEY_FILE]); // no leftover temp file
  });

  it("never writes the private key as plaintext", async () => {
    const dir = tempDir();
    await loadOrCreateTillKey(dir, fakeBox(), FRESH);
    const stored = readFileSync(join(dir, TILL_KEY_FILE));
    expect(stored.toString("latin1")).not.toContain("PRIVATE KEY");
    expect(statSync(join(dir, TILL_KEY_FILE)).mode & 0o077).toBe(0); // owner only
  });

  it("refuses to create or read a key when encryption is unavailable, and writes nothing", async () => {
    const dir = tempDir();
    await expect(loadOrCreateTillKey(dir, fakeBox(false), FRESH)).rejects.toThrow(TillKeyError);
    expect(readdirSync(dir)).toEqual([]);
    await loadOrCreateTillKey(dir, fakeBox(), FRESH);
    await expect(loadOrCreateTillKey(dir, fakeBox(false), FRESH)).rejects.toThrow(/unavailable/);
  });

  it("does not replace a stored key it cannot read", async () => {
    const dir = tempDir();
    await loadOrCreateTillKey(dir, fakeBox(), FRESH);
    const file = join(dir, TILL_KEY_FILE);
    writeFileSync(file, Buffer.from("garbage"));
    const error: unknown = await loadOrCreateTillKey(dir, fakeBox(), FRESH).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TillKeyError);
    expect((error as TillKeyError).reason).toBe("unreadable");
    expect(readFileSync(file).toString()).toBe("garbage");
  });

  it("encrypts the key again when the OS says its key has rotated", async () => {
    const dir = tempDir();
    const first = await loadOrCreateTillKey(dir, fakeBox(), FRESH);
    const file = join(dir, TILL_KEY_FILE);
    const before = readFileSync(file);
    const encrypted: Buffer[] = [];
    const rotating = fakeBox(true, true);
    const original = rotating.encryptStringAsync;
    rotating.encryptStringAsync = async (s) => {
      const out = Buffer.concat([Buffer.from(await original(s))]);
      encrypted.push(out);
      return out;
    };
    const second = await loadOrCreateTillKey(dir, rotating, FRESH);
    expect(second.publicKeyPem).toBe(first.publicKeyPem);
    expect(encrypted).toHaveLength(1);
    expect(readFileSync(file).equals(encrypted[0]!)).toBe(true);
    expect(readFileSync(file).length).toBe(before.length);
  });

  it("exposes a public key that verifies what the private key signs, and a fingerprint", async () => {
    const key = await loadOrCreateTillKey(tempDir(), fakeBox(), FRESH);
    const text = Buffer.from("hello").toString("base64");
    const signature = signBase64Text(key.privateKey, text);
    expect(verifyBase64Text(importPublicKeySpkiPem(key.publicKeyPem), text, signature)).toBe(true);
    expect(key.publicKeyPem).toContain("BEGIN PUBLIC KEY");
    expect(key.publicKeyPem).not.toContain("PRIVATE");
    expect(key.fingerprint).toMatch(/^([0-9A-F]{4} ){15}[0-9A-F]{4}$/);
  });
  it("reports a failing encryption as unwritable and writes nothing", async () => {
    const dir = tempDir();
    const box: SecretBox = { ...fakeBox(), encryptStringAsync: () => Promise.reject(new Error("Keychain access denied")) };
    const error: unknown = await loadOrCreateTillKey(dir, box, FRESH).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TillKeyError);
    expect((error as TillKeyError).reason).toBe("unwritable");
    expect((error as TillKeyError).message).toContain("Keychain access denied");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("reports an unwritable directory as unwritable, not a raw EACCES, and leaves no temp file", async () => {
    const dir = tempDir();
    const locked = join(dir, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    const error: unknown = await loadOrCreateTillKey(locked, fakeBox(), FRESH).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TillKeyError);
    expect((error as TillKeyError).reason).toBe("unwritable");
    chmodSync(locked, 0o700);
    expect(readdirSync(locked)).toEqual([]);
  });

  it("reports a throwing availability check as unavailable", async () => {
    const box: SecretBox = { ...fakeBox(), isAsyncEncryptionAvailable: () => Promise.reject(new Error("no keychain")) };
    const error: unknown = await loadOrCreateTillKey(tempDir(), box, FRESH).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TillKeyError);
    expect((error as TillKeyError).reason).toBe("unavailable");
  });

  it("keeps a key that loaded when re-encrypting it fails, with a warning, and leaves the old file", async () => {
    const dir = tempDir();
    const first = await loadOrCreateTillKey(dir, fakeBox(), FRESH);
    const file = join(dir, TILL_KEY_FILE);
    const before = readFileSync(file);
    const rotating: SecretBox = { ...fakeBox(true, true), encryptStringAsync: () => Promise.reject(new Error("Keychain locked")) };
    const second = await loadOrCreateTillKey(dir, rotating, FRESH);
    expect(second.created).toBe(false);
    expect(second.publicKeyPem).toBe(first.publicKeyPem);
    expect(second.warning).toContain("Keychain locked");
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("keeps a key that loaded when the re-encrypted file cannot be written", async () => {
    const dir = tempDir();
    await loadOrCreateTillKey(dir, fakeBox(), FRESH);
    chmodSync(dir, 0o500);
    const second = await loadOrCreateTillKey(dir, fakeBox(true, true), FRESH);
    chmodSync(dir, 0o700);
    expect(second.warning).toBeDefined();
    expect(readdirSync(dir)).toEqual([TILL_KEY_FILE]);
  });

  it("refuses to create a new key when the key file is missing but the journal has entries", async () => {
    const dir = tempDir();
    const error: unknown = await loadOrCreateTillKey(dir, fakeBox(), { journalEntries: 3 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TillKeyError);
    expect((error as TillKeyError).reason).toBe("missing");
    expect((error as TillKeyError).message).toContain("3 entries");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("also refuses when the journal could not be read", async () => {
    const dir = tempDir();
    const error: unknown = await loadOrCreateTillKey(dir, fakeBox(), { journalEntries: "unknown" }).catch((e: unknown) => e);
    expect((error as TillKeyError).reason).toBe("missing");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("an existing key loads whatever the journal holds", async () => {
    const dir = tempDir();
    await loadOrCreateTillKey(dir, fakeBox(), FRESH);
    const again = await loadOrCreateTillKey(dir, fakeBox(), { journalEntries: 12 });
    expect(again.created).toBe(false);
  });
});
