import type { TableState } from "@servision/domain";
import type { Table } from "@servision/api-client";

/** Display names of the table states, as in the station prototype's legend. */
export const STATE_LABEL: Record<TableState, string> = {
  free: "Free",
  seated: "Seated",
  attended: "Attended",
  ordered: "Ordered",
  bill_requested: "Bill asked",
  away: "Away",
  needs_clearing: "Needs clearing",
};

/** Legend order: the calm states first, then the ones that want a person. */
export const LEGEND_ORDER: readonly TableState[] = ["free", "seated", "attended", "ordered", "bill_requested", "away", "needs_clearing"];

export interface Area {
  id: string;
  name: string;
  tables: Table[];
}

/** Groups tables by area, keeping the order in which the backend lists them. */
export function groupByArea(tables: readonly Table[]): Area[] {
  const areas = new Map<string, Area>();
  for (const table of tables) {
    const area = areas.get(table.areaId) ?? { id: table.areaId, name: table.area, tables: [] };
    area.tables.push(table);
    areas.set(table.areaId, area);
  }
  return [...areas.values()];
}

/** Replaces the table with the same id, or appends it. */
export function upsertTable(tables: readonly Table[], table: Table): Table[] {
  const i = tables.findIndex((t) => t.id === table.id);
  return i === -1 ? [...tables, table] : tables.map((t, j) => (j === i ? table : t));
}

/** "4 min", "1 h 05 min": how long a table has been in its state. */
export function formatSince(sinceIso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(sinceIso)) / 60_000));
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}
