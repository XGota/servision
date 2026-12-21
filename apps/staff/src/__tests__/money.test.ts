import { formatEuro, parseEuroToE4, priceInputText } from "../money.ts";

describe("parseEuroToE4", () => {
  it.each([
    ["1,50", 15000],
    ["1.50", 15000],
    ["2", 20000],
    ["0,5", 5000],
    ["0,0001", 1],
    ["12,3456", 123456],
    ["  3,2  ", 32000],
    ["0", 0],
    ["10000", 100_000_000],
    ["1,10", 11000],
    ["19,99", 199900],
    ["0,07", 700],
  ])("%s is %i e4, exactly", (text, e4) => {
    expect(parseEuroToE4(text)).toBe(e4);
  });

  it.each(["", " ", "abc", "1,", ",5", "1,23456", "-1", "1,,5", "1 50", "10000,01", "100000", "1e3", "1,5 €"])(
    "refuses %j",
    (text) => {
      expect(parseEuroToE4(text)).toBeNull();
    },
  );
});

describe("formatEuro", () => {
  it.each([
    [15000, "1,50 €"],
    [0, "0,00 €"],
    [10000, "1,00 €"],
    [1_234_500, "123,45 €"],
    [123_456_700, "12.345,67 €"],
    [100, "0,01 €"],
  ])("%i is %s", (e4, text) => {
    expect(formatEuro(e4)).toBe(text);
  });
});

describe("priceInputText", () => {
  it.each([
    [15000, "1,50"],
    [10000, "1,00"],
    [15050, "1,505"],
    [1, "0,0001"],
    [8000, "0,80"],
  ])("%i is typed as %s and parses back", (e4, text) => {
    expect(priceInputText(e4)).toBe(text);
    expect(parseEuroToE4(text)).toBe(e4);
  });
});
