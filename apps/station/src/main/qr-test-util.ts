import { expect } from "vitest";

/** Test helpers for reading an ESC/POS stream that holds one QR block. Not part of the app. */

export const QR_START = "\x1d(k\x04\x001A2\x00"; // select model 2: the first command of the QR block
export const QR_PRINT = "\x1d(k\x03\x001Q0"; // print the stored symbol: its last command

export const latin1 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1");

/** Splits the stream around its one QR block and returns the stored data. */
export function splitQr(bytes: Uint8Array): { before: string; data: string; after: string } {
  const text = latin1(bytes);
  const start = text.indexOf(QR_START);
  const print = text.indexOf(QR_PRINT);
  expect(start).toBeGreaterThan(0);
  expect(print).toBeGreaterThan(start);
  const store = /\x1d\(k([\s\S])([\s\S])1P0/.exec(text.slice(start));
  expect(store).not.toBeNull();
  const length = store![1]!.charCodeAt(0) + store![2]!.charCodeAt(0) * 256 - 3;
  const dataStart = start + store!.index + store![0].length;
  expect(dataStart + length).toBe(print); // the stored data runs right up to the print command
  return { before: text.slice(0, start), data: text.slice(dataStart, print), after: text.slice(print + QR_PRINT.length) };
}
