import { describe, expect, it } from "vitest";
import { COLUMNS_80MM, EscPos, PC858_UPPER, QR_MAX_BYTES, encodePc858 } from "./escpos.ts";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const ascii = (s: string): string => Buffer.from(s, "ascii").toString("hex");

describe("encodePc858", () => {
  it("passes printable ASCII and LF through", () => {
    expect(hex(encodePc858("Kafe 1.50\n"))).toBe(ascii("Kafe 1.50\n"));
  });

  it("encodes the Albanian letters as PC858 bytes", () => {
    expect(hex(encodePc858("ç"))).toBe("87");
    expect(hex(encodePc858("Ç"))).toBe("80");
    expect(hex(encodePc858("ë"))).toBe("89");
    expect(hex(encodePc858("Ë"))).toBe("d3");
    expect(hex(encodePc858("Ëmbëlsira"))).toBe("d3" + ascii("mb") + "89" + ascii("lsira"));
    expect(hex(encodePc858("Qofshim të shëndetshëm, çaj"))).toBe(
      ascii("Qofshim t") + "89" + ascii(" sh") + "89" + ascii("ndetsh") + "89" + ascii("m, ") + "87" + ascii("aj"),
    );
  });

  it("encodes the euro sign at 0xD5, which is what PC858 changes from CP850", () => {
    expect(hex(encodePc858("€"))).toBe("d5");
  });

  it("normalises decomposed letters (e + combining diaeresis) before mapping", () => {
    expect(hex(encodePc858("ë"))).toBe("89");
  });

  it("replaces typographic punctuation with ASCII and unknown characters with ?", () => {
    expect(hex(encodePc858("’“x”–"))).toBe(ascii(`'"x"-`));
    expect(hex(encodePc858("日"))).toBe("3f");
    expect(hex(encodePc858("\t"))).toBe("3f");
  });

  it("has 128 distinct upper-half characters, each encoded at its own position", () => {
    const chars = Array.from(PC858_UPPER);
    expect(chars).toHaveLength(128);
    expect(new Set(chars).size).toBe(128);
    chars.forEach((c, i) => expect(Array.from(encodePc858(c))).toEqual([0x80 + i]));
    // Spot checks against the CP850 chart, so a shifted row cannot hide behind the loop above.
    expect(hex(encodePc858("ü"))).toBe("81");
    expect(hex(encodePc858("é"))).toBe("82");
    expect(hex(encodePc858("ñ"))).toBe("a4");
    expect(hex(encodePc858("ß"))).toBe("e1");
    expect(hex(encodePc858("°"))).toBe("f8");
  });
});

describe("EscPos", () => {
  it("init is ESC @ and the code page is ESC t 19", () => {
    expect(hex(new EscPos().init().codePage().bytes())).toBe("1b40" + "1b7413");
  });

  it("bold, align and size", () => {
    expect(hex(new EscPos().bold().bold(false).bytes())).toBe("1b4501" + "1b4500");
    expect(hex(new EscPos().align("left").align("center").align("right").bytes())).toBe("1b6100" + "1b6101" + "1b6102");
    expect(hex(new EscPos().size(2, 2).size().bytes())).toBe("1d2111" + "1d2100");
    expect(() => new EscPos().size(9, 1)).toThrow(RangeError);
  });

  it("line appends LF; text does not", () => {
    expect(hex(new EscPos().text("ab").line("cd").line().bytes())).toBe("6162" + "6364" + "0a" + "0a");
  });

  it("feed is ESC d n; cut is GS V 66 0 (partial) or GS V 0 (full)", () => {
    expect(hex(new EscPos().feed(4).bytes())).toBe("1b6404");
    expect(hex(new EscPos().cut().bytes())).toBe("1d564200");
    expect(hex(new EscPos().cut(false).bytes())).toBe("1d5600");
    expect(() => new EscPos().feed(256)).toThrow(RangeError);
  });

  it("columns pads to the width, and keeps one space when the line overflows", () => {
    const padded = new EscPos().columns("TOTAL", "3.00 E").bytes();
    expect(padded).toHaveLength(COLUMNS_80MM + 1);
    expect(Buffer.from(padded).toString("latin1")).toBe("TOTAL" + " ".repeat(COLUMNS_80MM - 11) + "3.00 E\n");
    const crowded = new EscPos().columns("a".repeat(30), "b".repeat(30)).bytes();
    expect(Buffer.from(crowded).toString("latin1")).toBe("a".repeat(30) + " " + "b".repeat(30) + "\n");
  });

  it("qr emits model 2, module size, error correction M, store, print", () => {
    const bytes = new EscPos().qr("ABC").bytes();
    expect(hex(bytes)).toBe(
      "1d286b04003141" + "3200" + // GS ( k 4 0 '1' 'A' 50 0: model 2
        "1d286b0300314306" + // module size 6
        "1d286b0300314531" + // error correction 49 = M
        "1d286b06003150" + "30" + ascii("ABC") + // store: len 3 + 3 = 6
        "1d286b0300315130", // print
    );
  });

  it("qr store length is data + 3, little endian, and honours the options", () => {
    const data = "x".repeat(300);
    const hexed = hex(new EscPos().qr(data, { moduleSize: 4, errorCorrection: "H" }).bytes());
    expect(hexed).toContain("1d286b0300314304"); // size 4
    expect(hexed).toContain("1d286b0300314533"); // H = 51
    expect(hexed).toContain("1d286b2f01315030"); // 303 = 0x012f: pL 2f, pH 01
  });

  it("qr counts UTF-8 bytes, not characters, and rejects empty and oversized data", () => {
    expect(hex(new EscPos().qr("ë").bytes())).toContain("1d286b05003150" + "30" + "c3ab"); // 2 bytes + 3
    expect(() => new EscPos().qr("")).toThrow(RangeError);
    expect(() => new EscPos().qr("x".repeat(QR_MAX_BYTES + 1))).toThrow(RangeError);
    expect(() => new EscPos().qr("x", { moduleSize: 17 })).toThrow(RangeError);
    expect(new EscPos().qr("x".repeat(QR_MAX_BYTES)).bytes().length).toBeGreaterThan(QR_MAX_BYTES);
  });

  it("a whole line of Albanian text is encoded in the stream", () => {
    const bytes = new EscPos().init().codePage().line("Këtu ç").bytes();
    expect(hex(bytes)).toBe("1b40" + "1b7413" + ascii("K") + "89" + ascii("tu ") + "87" + "0a");
  });
});
