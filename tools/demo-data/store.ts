import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { CredentialsFile } from "./credentials.ts";

/**
 * The credentials file of earlier runs, or null when there is none. A file that exists but does not parse is an
 * error, never "empty": writing over it would lose the owner passwords it holds (they cannot be fetched again).
 */
export function readCredentialsFile(path: string): CredentialsFile | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`cannot read ${path}: ${(error as Error).message}`);
  }
  const hint = `Move ${path} aside (it may hold owner temporary passwords that cannot be fetched again) and run again.`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not valid JSON (${(error as Error).message}). ${hint}`);
  }
  if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { venues?: unknown }).venues)) {
    throw new Error(`${path} does not look like a credentials file (no "venues" list). ${hint}`);
  }
  return parsed as CredentialsFile;
}

/** Writes through a 0600 temp file in the same directory and renames it over `path`; readers never see half a file. */
export function writeFileAtomic(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
    chmodSync(temp, 0o600); // the mode above is filtered by the umask only downwards, but be explicit
    renameSync(temp, path);
    chmodSync(path, 0o600);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
