import { describe, expect, it } from "vitest";
import { formatEuro } from "./money.ts";
import { parseTableToken } from "./route.ts";

describe("parseTableToken", () => {
  it.each([
    ["/t/liria-t4", "liria-t4"],
    ["/t/liria-t4/", "liria-t4"],
    ["/t/a%20b", "a b"],
  ])("%s -> %s", (path, token) => {
    expect(parseTableToken(path)).toBe(token);
  });

  it.each(["/", "/t", "/t/", "/t/a/b", "/x/liria-t4", "/t/%E0%A4%A"])("%s -> null", (path) => {
    expect(parseTableToken(path)).toBeNull();
  });
});

describe("formatEuro", () => {
  it.each([
    [0, "0,00 €"],
    [10000, "1,00 €"],
    [15000, "1,50 €"],
    [6000, "0,60 €"],
    [1234500, "123,45 €"],
    [150, "0,02 €"],
  ])("%i e4 -> %s", (e4, text) => {
    expect(formatEuro(e4)).toBe(text);
  });
});
