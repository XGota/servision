import { describe, expect, it } from "vitest";
import type { Table } from "@servision/api-client";
import { formatSince, groupByArea, upsertTable } from "./tables.ts";

const table = (id: string, areaId: string, state: Table["state"] = "free"): Table => ({
  id,
  name: id.toUpperCase(),
  areaId,
  area: areaId === "a" ? "Salla" : "Terasa",
  seats: 4,
  state,
  since: "2026-10-31T10:00:00Z",
});

describe("tables", () => {
  it("groups by area in listing order", () => {
    const areas = groupByArea([table("t1", "a"), table("t2", "a"), table("t3", "b")]);
    expect(areas.map((a) => [a.name, a.tables.map((t) => t.id)])).toEqual([
      ["Salla", ["t1", "t2"]],
      ["Terasa", ["t3"]],
    ]);
  });

  it("upsert replaces by id (a table.updated event) or appends", () => {
    const before = [table("t1", "a"), table("t2", "a")];
    const after = upsertTable(before, table("t2", "a", "ordered"));
    expect(after.map((t) => t.state)).toEqual(["free", "ordered"]);
    expect(before[1]?.state).toBe("free");
    expect(upsertTable(before, table("t9", "b"))).toHaveLength(3);
  });

  it("formats how long a table has been in its state", () => {
    const base = Date.parse("2026-10-31T10:00:00Z");
    expect(formatSince("2026-10-31T10:00:00Z", base + 4 * 60_000 + 5_000)).toBe("4 min");
    expect(formatSince("2026-10-31T10:00:00Z", base + 65 * 60_000)).toBe("1 h 05 min");
    expect(formatSince("2026-10-31T10:00:00Z", base - 5_000)).toBe("0 min");
    expect(formatSince("nonsense", base)).toBe("");
  });
});
