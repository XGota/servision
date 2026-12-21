import type { Table } from "@servision/api-client";
import { LEGEND_ORDER, STATE_LABEL, formatSince, groupByArea } from "./tables.ts";

interface FloorProps {
  tables: readonly Table[];
  selectedId: string | null;
  now: number;
  onSelect(table: Table): void;
}

export function Legend() {
  return (
    <ul className="legend" aria-label="Table states">
      {LEGEND_ORDER.map((state) => (
        <li key={state}>
          <i className={`swatch st-${state}`} />
          {STATE_LABEL[state]}
        </li>
      ))}
    </ul>
  );
}

/** The floor of table tiles, grouped by area, each coloured by its state. */
export function Floor({ tables, selectedId, now, onSelect }: FloorProps) {
  return (
    <div className="floor">
      {groupByArea(tables).map((area) => (
        <section key={area.id} aria-label={area.name}>
          <h3>{area.name}</h3>
          <div className="tiles">
            {area.tables.map((table) => (
              <button
                key={table.id}
                type="button"
                className={`tile st-${table.state}${table.id === selectedId ? " selected" : ""}`}
                aria-pressed={table.id === selectedId}
                onClick={() => onSelect(table)}
              >
                <span className="tile-top">
                  <b>{table.name}</b>
                  <span className="seats">{table.seats} seats</span>
                </span>
                <span className="tile-state">{STATE_LABEL[table.state]}</span>
                <span className="tile-since">{formatSince(table.since, now)}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
