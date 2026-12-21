/**
 * Table lifecycle: free, seated, attended, ordered, bill requested, away and needs clearing, with staff override.
 * Pure: every function returns a new record and never mutates its input.
 */

export const TABLE_STATES = [
  "free",
  "seated",
  "attended",
  "ordered",
  "bill_requested",
  "away",
  "needs_clearing",
] as const;
export type TableState = (typeof TABLE_STATES)[number];

/** States a table can be in when guests step away; `away` returns to the one it came from. */
export type OccupiedState = Extract<TableState, "seated" | "attended" | "ordered" | "bill_requested">;

/** Mirrors `table_state.state` / `previous_state`. `previous` is set only while `state` is `away`. */
export interface TableStateRecord {
  state: TableState;
  previous?: OccupiedState;
}

export class IllegalTableTransitionError extends Error {
  readonly from: TableState;
  readonly to: TableState;
  constructor(from: TableState, to: TableState) {
    super(`Illegal table transition: ${from} -> ${to}`);
    this.from = from;
    this.to = to;
    this.name = "IllegalTableTransitionError";
  }
}

/**
 * Legal transitions. `away -> X` is listed for the states it can end in, but returning
 * from away is further restricted to the remembered previous state (see `transitionTable`).
 */
const TRANSITIONS: Readonly<Record<TableState, readonly TableState[]>> = {
  free: ["seated"],
  seated: ["attended", "ordered", "away", "needs_clearing"],
  attended: ["ordered", "away", "needs_clearing"],
  ordered: ["attended", "bill_requested", "away", "needs_clearing"],
  bill_requested: ["away", "needs_clearing"],
  away: ["seated", "attended", "ordered", "bill_requested", "needs_clearing"],
  needs_clearing: ["free"],
};

export function newTable(): TableStateRecord {
  return { state: "free" };
}

/** Whether `from -> to` is legal in the diagram. Ignores away's memory; use `canTransitionTable` for that. */
export function isLegalTableTransition(from: TableState, to: TableState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function canTransitionTable(current: TableStateRecord, to: TableState): boolean {
  if (!isLegalTableTransition(current.state, to)) return false;
  if (current.state === "away" && to !== "needs_clearing") return to === current.previous;
  return true;
}

/**
 * Moves a table to `to`. Entering `away` remembers the state it left; leaving `away` for
 * anything but `needs_clearing` must go back to that remembered state.
 * Throws IllegalTableTransitionError otherwise.
 */
export function transitionTable(current: TableStateRecord, to: TableState): TableStateRecord {
  if (!canTransitionTable(current, to)) {
    throw new IllegalTableTransitionError(current.state, to);
  }
  if (to === "away") {
    // isLegalTableTransition only allows away from occupied states, never from away itself.
    return { state: "away", previous: current.state as OccupiedState };
  }
  return { state: to };
}

/** Guests are back: restore the state remembered when the table went away. */
export function returnFromAway(current: TableStateRecord): TableStateRecord {
  if (current.state !== "away" || current.previous === undefined) {
    throw new IllegalTableTransitionError(current.state, current.previous ?? "seated");
  }
  return { state: current.previous };
}

/**
 * Staff override: forces any state (staff can override any state). The caller
 * is responsible for logging it. Overriding to `away` has no state to remember, so it is
 * rejected; use `transitionTable` for that.
 */
export function overrideTable(to: Exclude<TableState, "away">): TableStateRecord {
  return { state: to };
}
