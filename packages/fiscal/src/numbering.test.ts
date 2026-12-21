import { describe, expect, it } from "vitest";
import { DailyReceiptCounter, kosovoDate } from "./numbering.ts";

const iso = (s: string): number => Date.parse(s);

function counterAt(...times: string[]) {
  let i = 0;
  const counter = new DailyReceiptCounter(() => iso(times[i++]!));
  return times.map(() => counter.next());
}

describe("kosovoDate", () => {
  it("uses winter time (UTC+1) and summer time (UTC+2)", () => {
    expect(kosovoDate(iso("2026-01-15T22:59:59Z"))).toBe("2026-01-15");
    expect(kosovoDate(iso("2026-01-15T23:00:00Z"))).toBe("2026-01-16");
    expect(kosovoDate(iso("2026-06-15T21:59:59Z"))).toBe("2026-06-15");
    expect(kosovoDate(iso("2026-06-15T22:00:00Z"))).toBe("2026-06-16");
  });

  it("differs from the UTC date between 22:00/23:00 UTC and midnight", () => {
    expect(kosovoDate(iso("2026-06-15T22:30:00Z"))).toBe("2026-06-16");
  });
});

describe("daily receipt numbering", () => {
  it("counts 1, 2, 3 within a day", () => {
    const r = counterAt("2026-10-28T08:00:00Z", "2026-10-28T09:00:00Z", "2026-10-28T10:00:00Z");
    expect(r.map((n) => n.dailyNo)).toEqual([1, 2, 3]);
    expect(r.every((n) => n.date === "2026-10-28")).toBe(true);
  });

  it("resets at midnight Kosovo time in winter (23:00 UTC)", () => {
    const r = counterAt("2026-01-15T22:59:59Z", "2026-01-15T22:59:59Z", "2026-01-15T23:00:00Z", "2026-01-15T23:00:01Z");
    expect(r.map((n) => [n.date, n.dailyNo])).toEqual([
      ["2026-01-15", 1],
      ["2026-01-15", 2],
      ["2026-01-16", 1],
      ["2026-01-16", 2],
    ]);
  });

  it("does not reset at UTC midnight, which is 01:00 or 02:00 in Kosovo", () => {
    const r = counterAt("2026-06-15T21:00:00Z", "2026-06-15T23:59:59Z", "2026-06-16T00:00:00Z");
    expect(r.map((n) => [n.date, n.dailyNo])).toEqual([
      ["2026-06-15", 1],
      ["2026-06-16", 1],
      ["2026-06-16", 2],
    ]);
  });

  // 2026-03-29: clocks go forward at 01:00 UTC (02:00 CET -> 03:00 CEST). The day is 23 h long.
  describe("spring change day, 2026-03-29", () => {
    it("resets at 00:00 CET going into the day (2026-03-28T23:00Z)", () => {
      const r = counterAt("2026-03-28T22:59:59Z", "2026-03-28T23:00:00Z", "2026-03-28T23:00:01Z");
      expect(r.map((n) => [n.date, n.dailyNo])).toEqual([
        ["2026-03-28", 1],
        ["2026-03-29", 1],
        ["2026-03-29", 2],
      ]);
    });

    it("does not reset at the 02:00 -> 03:00 jump (01:00Z)", () => {
      const r = counterAt("2026-03-29T00:59:59Z", "2026-03-29T01:00:00Z", "2026-03-29T01:00:01Z");
      expect(r.map((n) => [n.date, n.dailyNo])).toEqual([
        ["2026-03-29", 1],
        ["2026-03-29", 2],
        ["2026-03-29", 3],
      ]);
    });

    it("resets after only 23 h, at 00:00 CEST (2026-03-29T22:00Z)", () => {
      const r = counterAt("2026-03-29T21:59:59Z", "2026-03-29T22:00:00Z");
      expect(r.map((n) => [n.date, n.dailyNo])).toEqual([
        ["2026-03-29", 1],
        ["2026-03-30", 1],
      ]);
    });
  });

  // 2026-10-25: clocks go back at 01:00 UTC (03:00 CEST -> 02:00 CET). The day is 25 h long.
  describe("autumn change day, 2026-10-25", () => {
    it("resets at 00:00 CEST going into the day (2026-10-24T22:00Z)", () => {
      const r = counterAt("2026-10-24T21:59:59Z", "2026-10-24T22:00:00Z");
      expect(r.map((n) => [n.date, n.dailyNo])).toEqual([
        ["2026-10-24", 1],
        ["2026-10-25", 1],
      ]);
    });

    it("keeps counting through the repeated hour (00:30Z and 01:30Z are both 02:30)", () => {
      const r = counterAt("2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z", "2026-10-25T22:59:59Z");
      expect(r.map((n) => [n.date, n.dailyNo])).toEqual([
        ["2026-10-25", 1],
        ["2026-10-25", 2],
        ["2026-10-25", 3],
      ]);
    });

    it("stays on the same day after 24 h, and resets after 25 h at 00:00 CET (2026-10-25T23:00Z)", () => {
      const r = counterAt("2026-10-24T22:00:00Z", "2026-10-25T22:00:00Z", "2026-10-25T22:59:59Z", "2026-10-25T23:00:00Z");
      expect(r.map((n) => [n.date, n.dailyNo])).toEqual([
        ["2026-10-25", 1],
        ["2026-10-25", 2],
        ["2026-10-25", 3],
        ["2026-10-26", 1],
      ]);
    });
  });

  it("restarts from persisted state on the same day and resets on a later one", () => {
    const same = new DailyReceiptCounter(() => iso("2026-10-28T12:00:00Z"), { date: "2026-10-28", dailyNo: 41 });
    expect(same.next()).toEqual({ date: "2026-10-28", dailyNo: 42 });
    const later = new DailyReceiptCounter(() => iso("2026-10-29T12:00:00Z"), { date: "2026-10-28", dailyNo: 41 });
    expect(later.next()).toEqual({ date: "2026-10-29", dailyNo: 1 });
    expect(later.state).toEqual({ date: "2026-10-29", dailyNo: 1 });
  });

  it("never repeats a number if the clock steps back across midnight", () => {
    const r = counterAt("2026-10-29T10:00:00Z", "2026-10-28T10:00:00Z");
    expect(r.map((n) => [n.date, n.dailyNo])).toEqual([
      ["2026-10-29", 1],
      ["2026-10-29", 2],
    ]);
  });

  it("state is null before the first receipt", () => {
    expect(new DailyReceiptCounter(() => 0).state).toBeNull();
  });
});
