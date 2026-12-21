import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The virtual printer (test B10): instead of a USB or network printer, the ESC/POS bytes go to a
 * file. Any ESC/POS emulator can open it, and a real printer would accept the same bytes.
 */
export function writeToVirtualPrinter(dir: string, label: string, bytes: Uint8Array, now: number): string {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const path = join(dir, `${label}-${stamp}.escpos`);
  writeFileSync(path, bytes, { flag: "wx" });
  return path;
}
