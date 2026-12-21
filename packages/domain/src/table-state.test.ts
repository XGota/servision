import { describe, expect, it } from "vitest";
import {
  canTransitionTable,
  IllegalTableTransitionError,
  newTable,
  overrideTable,
  returnFromAway,
  TABLE_STATES,
  transitionTable,
  type TableState,
  type TableStateRecord,
} from "./table-state.ts";

const at = (state: TableState, previous?: TableStateRecord["previous"]): TableStateRecord =>
  previous ? { state, previous } : { state };

describe("table states", () => {
  it("has the seven table states", () => {
    expect([...TABLE_STATES]).toEqual([
      "free",
      "seated",
      "attended",
      "ordered",
      "bill_requested",
      "away",
      "needs_clearing",
    ]);
  });

  it("starts free", () => {
    expect(newTable()).toEqual({ state: "free" });
  });
});

describe("legal table transitions", () => {
  const legal: Array<[TableState, TableState]> = [
    ["free", "seated"],
    ["seated", "attended"],
    ["seated", "ordered"],
    ["attended", "ordered"],
    ["ordered", "attended"],
    ["ordered", "bill_requested"],
    ["seated", "needs_clearing"],
    ["attended", "needs_clearing"],
    ["ordered", "needs_clearing"],
    ["bill_requested", "needs_clearing"],
    ["needs_clearing", "free"],
  ];
  it.each(legal)("%s -> %s", (from, to) => {
    expect(transitionTable(at(from), to)).toEqual({ state: to });
  });

  it("walks the happy path free to free", () => {
    let t = newTable();
    for (const next of ["seated", "attended", "ordered", "bill_requested", "needs_clearing", "free"] as const) {
      t = transitionTable(t, next);
      expect(t.state).toBe(next);
    }
  });

  it("does not mutate its input", () => {
    const before = at("ordered");
    transitionTable(before, "away");
    expect(before).toEqual({ state: "ordered" });
  });
});

describe("illegal table transitions", () => {
  const illegal: Array<[TableState, TableState]> = [
    ["free", "ordered"],
    ["free", "away"],
    ["free", "needs_clearing"],
    ["seated", "free"],
    ["seated", "bill_requested"],
    ["attended", "bill_requested"],
    ["attended", "seated"],
    ["bill_requested", "ordered"],
    ["bill_requested", "free"],
    ["needs_clearing", "seated"],
    ["needs_clearing", "away"],
    ["seated", "seated"],
  ];
  it.each(illegal)("%s -> %s is rejected", (from, to) => {
    expect(() => transitionTable(at(from), to)).toThrow(IllegalTableTransitionError);
    expect(canTransitionTable(at(from), to)).toBe(false);
  });

  it("names both states in the error", () => {
    expect(() => transitionTable(at("free"), "ordered")).toThrow("free -> ordered");
  });
});

describe("away", () => {
  it.each(["seated", "attended", "ordered", "bill_requested"] as const)("remembers %s and restores it", (from) => {
    const away = transitionTable(at(from), "away");
    expect(away).toEqual({ state: "away", previous: from });
    expect(transitionTable(away, from)).toEqual({ state: from });
    expect(returnFromAway(away)).toEqual({ state: from });
  });

  it("only returns to the remembered state", () => {
    const away = transitionTable(at("attended"), "away");
    expect(() => transitionTable(away, "ordered")).toThrow(IllegalTableTransitionError);
    expect(() => transitionTable(away, "seated")).toThrow(IllegalTableTransitionError);
    expect(() => transitionTable(away, "free")).toThrow(IllegalTableTransitionError);
  });

  it("can time out to needs_clearing, dropping the memory", () => {
    const away = transitionTable(at("ordered"), "away");
    expect(transitionTable(away, "needs_clearing")).toEqual({ state: "needs_clearing" });
  });

  it("cannot go away twice, or from free or needs_clearing", () => {
    const away = transitionTable(at("ordered"), "away");
    expect(() => transitionTable(away, "away")).toThrow(IllegalTableTransitionError);
    expect(() => transitionTable(at("free"), "away")).toThrow(IllegalTableTransitionError);
    expect(() => transitionTable(at("needs_clearing"), "away")).toThrow(IllegalTableTransitionError);
  });

  it("returnFromAway rejects a table that is not away", () => {
    expect(() => returnFromAway(at("ordered"))).toThrow(IllegalTableTransitionError);
  });
});

describe("staff override", () => {
  it("forces any state except away", () => {
    expect(overrideTable("free")).toEqual({ state: "free" });
    expect(overrideTable("bill_requested")).toEqual({ state: "bill_requested" });
  });
});
