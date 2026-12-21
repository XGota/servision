/**
 * ESC/POS encoder for 80 mm receipt printers (48 columns in font A). Pure: it builds bytes and
 * touches no device, so the "virtual printer" (a file) and a real printer take the same stream.
 *
 * Code page: PC858 (CP850 with the euro sign), selected with `ESC t 19`. It has the Albanian
 * letters ç (0x87), Ç (0x80), ë (0x89) and Ë (0xD3) and the euro sign (0xD5), and almost every
 * Epson-compatible printer ships it. Characters it lacks print as "?".
 */

/** Characters per line of an 80 mm roll in font A. */
export const COLUMNS_80MM = 48;

/** `ESC t n` value of PC858 (Epson numbering). */
export const CODE_PAGE_PC858 = 19;

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

/** PC858's upper half (0x80 to 0xFF): CP850, with the euro sign at 0xD5 where CP850 has a dotless i. */
export const PC858_UPPER =
  "ÇüéâäàåçêëèïîìÄÅ" +
  "ÉæÆôöòûùÿÖÜø£Ø×ƒ" +
  "áíóúñÑªº¿®¬½¼¡«»" +
  "░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐" +
  "└┴┬├─┼ãÃ╚╔╩╦╠═╬¤" +
  "ðÐÊËÈ€ÍÎÏ┘┌█▄¦Ì▀" +
  "ÓßÔÒõÕµþÞÚÛÙýÝ¯´" +
  "­±‗¾¶§÷¸°¨·¹³²■ ";

const PC858 = new Map<string, number>();
for (const [i, ch] of Array.from(PC858_UPPER).entries()) PC858.set(ch, 0x80 + i);

/** Typographic characters that the code page lacks, replaced by their plain ASCII look-alike. */
const ASCII_FALLBACK: Readonly<Record<string, string>> = {
  "‘": "'",
  "’": "'",
  "“": '"',
  "”": '"',
  "–": "-",
  "—": "-",
  "…": "...",
};

/** Encodes `text` to PC858. Unmappable characters become "?" (0x3F). Newlines pass through as LF. */
export function encodePc858(text: string): Uint8Array {
  const out: number[] = [];
  for (const ch of Array.from(text.normalize("NFC"))) {
    const fallback = ASCII_FALLBACK[ch];
    for (const c of fallback === undefined ? [ch] : Array.from(fallback)) {
      const cp = c.codePointAt(0)!;
      if (cp === 0x0a || (cp >= 0x20 && cp < 0x7f)) out.push(cp);
      else out.push(PC858.get(c) ?? 0x3f);
    }
  }
  return Uint8Array.from(out);
}

export type Align = "left" | "center" | "right";

/** QR error correction levels of `GS ( k` function 169: the byte is 48 + index. */
export type QrErrorCorrection = "L" | "M" | "Q" | "H";
const QR_EC: Readonly<Record<QrErrorCorrection, number>> = { L: 48, M: 49, Q: 50, H: 51 };

/** The `GS ( k` store function takes up to 7092 data bytes (pL + pH * 256 = data + 3, at most 7095). */
export const QR_MAX_BYTES = 7092;

export interface QrOptions {
  /** Module size in dots, 1 to 16. Default 6. */
  moduleSize?: number;
  /** Default "M". */
  errorCorrection?: QrErrorCorrection;
}

/** Builds one byte stream. Every method returns `this`; `bytes()` returns a copy of the result. */
export class EscPos {
  readonly #out: number[] = [];

  #push(...bytes: number[]): this {
    this.#out.push(...bytes);
    return this;
  }

  #pushAll(bytes: Uint8Array): this {
    for (const b of bytes) this.#out.push(b);
    return this;
  }

  /** `ESC @`: reset the printer to its defaults. */
  init(): this {
    return this.#push(ESC, 0x40);
  }

  /** `ESC t n`: choose the code page. `text` assumes PC858, so `init` + `codePage` start every receipt. */
  codePage(n: number = CODE_PAGE_PC858): this {
    assertByte(n, "code page");
    return this.#push(ESC, 0x74, n);
  }

  /** Text as PC858, no line feed. */
  text(s: string): this {
    return this.#pushAll(encodePc858(s));
  }

  /** Text followed by LF. */
  line(s = ""): this {
    return this.text(s).#push(LF);
  }

  /** `ESC E n`. */
  bold(on = true): this {
    return this.#push(ESC, 0x45, on ? 1 : 0);
  }

  /** `ESC a n`. */
  align(a: Align): this {
    return this.#push(ESC, 0x61, a === "left" ? 0 : a === "center" ? 1 : 2);
  }

  /** `GS ! n`: character size as a multiple of 1 to 8 in each direction. 1, 1 is normal. */
  size(width = 1, height = 1): this {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || width > 8 || height < 1 || height > 8) {
      throw new RangeError("character size must be 1 to 8");
    }
    return this.#push(GS, 0x21, ((width - 1) << 4) | (height - 1));
  }

  /** A left part and a right part on one line, padded with spaces to `width` columns. */
  columns(left: string, right: string, width = COLUMNS_80MM): this {
    const gap = width - Array.from(left).length - Array.from(right).length;
    // Never run the two parts into each other: keep one space even if the line overflows.
    return this.line(left + " ".repeat(Math.max(1, gap)) + right);
  }

  /** A line of `-` across the paper. */
  rule(width = COLUMNS_80MM): this {
    return this.line("-".repeat(width));
  }

  /**
   * A QR code, model 2: select the model (`GS ( k` fn 165), module size (167), error correction
   * (169), store the data (180), then print the stored symbol (181). Alignment applies, so call
   * `align("center")` first.
   */
  qr(data: string, options: QrOptions = {}): this {
    const bytes = new TextEncoder().encode(data);
    if (bytes.length === 0) throw new RangeError("QR data must not be empty");
    if (bytes.length > QR_MAX_BYTES) throw new RangeError(`QR data is ${bytes.length} bytes, at most ${QR_MAX_BYTES}`);
    const moduleSize = options.moduleSize ?? 6;
    if (!Number.isInteger(moduleSize) || moduleSize < 1 || moduleSize > 16) throw new RangeError("QR module size must be 1 to 16");
    const ec = QR_EC[options.errorCorrection ?? "M"];
    const stored = bytes.length + 3;
    return this.#push(GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00) // model 2
      .#push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, moduleSize)
      .#push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, ec)
      .#push(GS, 0x28, 0x6b, stored & 0xff, stored >> 8, 0x31, 0x50, 0x30)
      .#pushAll(bytes)
      .#push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);
  }

  /** `ESC d n`: print and feed n lines. */
  feed(lines = 1): this {
    assertByte(lines, "feed lines");
    return this.#push(ESC, 0x64, lines);
  }

  /** Feed to the cutter and cut: `GS V 66 0` (partial, the default) or `GS V 0` (full). */
  cut(partial = true): this {
    return partial ? this.#push(GS, 0x56, 0x42, 0x00) : this.#push(GS, 0x56, 0x00);
  }

  bytes(): Uint8Array {
    return Uint8Array.from(this.#out);
  }
}

function assertByte(n: number, what: string): void {
  if (!Number.isInteger(n) || n < 0 || n > 255) throw new RangeError(`${what} must be an integer from 0 to 255`);
}
