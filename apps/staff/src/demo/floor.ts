import type {
  AcceptResult,
  DoneResult,
  GuestActionReceipt,
  GuestOrderReceipt,
  OrderLine,
  OverrideState,
  Table,
  Task,
  TaskPriority,
  TaskRemovedReason,
  TaskType,
} from "@servision/api-client";
import { canTransitionTable, type OccupiedState, type TableState } from "@servision/domain";
import { iso, KIND, nextId, type DemoState, type DemoTable } from "./state.ts";

/**
 * The floor of the demo venue: tables and tasks, with the rules of the real backend (`Operations.java`,
 * `TableStates.java`). Every change is handed to `publish` as what the WebSocket would carry: task upserts, task
 * removals and table updates, in that order.
 */

export interface Changes {
  upserted: Task[];
  removed: { id: string; reason: TaskRemovedReason }[];
  tables: Table[];
}

export type Publish = (changes: Changes) => void;

export type GuestFailure = "not_found" | "table_closed";
type Outcome<T> = { ok: true; value: T } | { ok: false; reason: GuestFailure };

/** Open and escalated tasks are unclaimed. */
const isUnclaimed = (task: Task) => task.status === "open" || task.status === "escalated";
const isUnfinished = (task: Task) => isUnclaimed(task) || task.status === "accepted";
const closesTab = (state: TableState) => state === "needs_clearing" || state === "free";

/** More unclaimed tasks than this and the simulated guests wait: a demo should not bury the waiter. */
const MAX_UNCLAIMED = 8;

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 } as const;

/** The REST order: highest priority first, then the most escalated, then the newest. */
export function sortTasks(tasks: readonly Task[]): Task[] {
  return [...tasks].sort(
    (a, b) =>
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      b.escalationLevel - a.escalationLevel ||
      Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
}

function pick<T>(list: readonly T[], random: () => number): T {
  return list[Math.min(list.length - 1, Math.floor(random() * list.length))]!;
}

const emptyChanges = (): Changes => ({ upserted: [], removed: [], tables: [] });

export class Floor {
  private readonly state: DemoState;
  private readonly now: () => number;
  private readonly publish: Publish;

  constructor(state: DemoState, now: () => number, publish: Publish) {
    this.state = state;
    this.now = now;
    this.publish = publish;
  }

  // ---- reads ----

  findTable(id: string): DemoTable | undefined {
    return this.state.tables.find((t) => t.id === id);
  }

  tableView(t: DemoTable): Table {
    const area = this.state.areas.find((a) => a.id === t.areaId);
    return { id: t.id, name: t.name, areaId: t.areaId, area: area?.name ?? "", seats: t.seats, state: t.state, since: iso(t.since) };
  }

  tables(): Table[] {
    return this.state.tables.map((t) => this.tableView(t));
  }

  tasks(statuses: readonly string[]): Task[] {
    return sortTasks(this.state.tasks.filter((task) => statuses.includes(task.status))).map((task) => ({ ...task }));
  }

  // ---- staff actions ----

  /** accept: the first to ask gets an unclaimed task; anyone later learns who holds it (the backend's 409). */
  accept(taskId: string, staffId: string): AcceptResult {
    const task = this.state.tasks.find((x) => x.id === taskId);
    if (!task) return { ok: false, reason: "not_found" };
    if (!isUnclaimed(task)) return { ok: false, reason: "already_accepted", acceptedBy: task.acceptedBy };
    const ts = this.now();
    task.status = "accepted";
    task.acceptedBy = staffId;
    task.acceptedAt = iso(ts);
    this.state.stats.acceptSeconds.push(Math.max(0, Math.round((ts - Date.parse(task.createdAt)) / 1000)));
    const changes = emptyChanges();
    changes.removed.push({ id: task.id, reason: "accepted" });
    this.publish(changes);
    return { ok: true, task: { ...task } };
  }

  /**
   * accepted -> done, only by the member who accepted. Finishing a greet moves a seated table on to attended;
   * finishing the bill ends the visit (needs_clearing, the other unclaimed tasks of the table cancelled) and asks
   * for the table to be cleared; finishing the clear frees the table.
   */
  done(taskId: string, staffId: string): DoneResult {
    const task = this.state.tasks.find((x) => x.id === taskId);
    if (!task) return { ok: false, reason: "not_found" };
    if (task.status !== "accepted" || task.acceptedBy !== staffId) {
      return {
        ok: false,
        reason: task.status === "accepted" ? "accepted_by_other" : "not_accepted",
        status: task.status,
        acceptedBy: task.acceptedBy,
      };
    }
    const ts = this.now();
    task.status = "done";
    task.doneAt = iso(ts);
    task.doneBy = staffId;
    const changes = emptyChanges();
    changes.removed.push({ id: task.id, reason: "done" });
    const t = this.findTable(task.tableId);
    if (t) {
      const before = t.state;
      if (task.type === "greet") {
        if (t.state === "seated" && this.inCurrentVisit(t, task)) this.moveTo(t, "attended", ts);
      } else if (task.type === "clear") {
        // only the clear task of this very stop at needs_clearing counts: one left over from an earlier party must
        // not free the table under the next one
        if (t.state === "needs_clearing" && Date.parse(task.createdAt) >= t.since) {
          this.moveTo(t, "free", ts);
          changes.removed.push(...this.endVisit(t));
        }
      } else if (task.type === "bring_bill") {
        if (this.inCurrentVisit(t, task) && canTransitionTable(this.record(t), "needs_clearing")) {
          this.moveTo(t, "needs_clearing", ts);
          changes.removed.push(...this.endVisit(t));
          changes.upserted.push({ ...this.newTask(t, "clear", "low", ts) });
          this.state.stats.tablesTurned += 1;
        }
      }
      if (t.state !== before) changes.tables.push(this.tableView(t));
    }
    this.publish(changes);
    return { ok: true, task: { ...task } };
  }

  /** Owner or manager: forces the table into any state but `away`; leaving the visit closes it. */
  override(tableId: string, state: OverrideState): Table | null {
    const t = this.findTable(tableId);
    if (!t) return null;
    if (t.state === state) return this.tableView(t);
    const ts = this.now();
    const before = t.state;
    this.setState(t, state, null, ts);
    const changes = emptyChanges();
    if (closesTab(state)) changes.removed.push(...this.endVisit(t));
    if (!closesTab(before) && closesTab(state)) this.state.stats.tablesTurned += 1;
    changes.tables.push(this.tableView(t));
    this.publish(changes);
    return this.tableView(t);
  }

  // ---- guests (the QR page, and the simulated ones) ----

  call(tableId: string): Outcome<GuestActionReceipt> {
    const t = this.findTable(tableId);
    if (!t) return { ok: false, reason: "not_found" };
    const ts = this.now();
    const before = t.state;
    if (!this.ensureOccupied(t, ts)) return { ok: false, reason: "table_closed" };
    const changes = emptyChanges();
    this.greetIfFirst(t, before, ts, changes);
    const task = this.newTask(t, "call", "high", ts);
    changes.upserted.push({ ...task });
    this.state.stats.guestCalls += 1;
    return this.finish(t, before, changes, { task: { ...task }, tableState: t.state });
  }

  /**
   * A bill request. The diagram reaches bill_requested only from ordered, so a seated or attended table passes
   * through ordered; a second request while a bill is unfinished answers with that task.
   */
  bill(tableId: string): Outcome<GuestActionReceipt> {
    const t = this.findTable(tableId);
    if (!t) return { ok: false, reason: "not_found" };
    const ts = this.now();
    const before = t.state;
    if (!this.ensureOccupied(t, ts)) return { ok: false, reason: "table_closed" };
    const changes = emptyChanges();
    const existing = this.state.tasks.find((x) => x.tableId === t.id && x.type === "bring_bill" && isUnfinished(x));
    if (existing) return this.finish(t, before, changes, { task: { ...existing }, tableState: t.state });
    if (t.state === "seated" || t.state === "attended") this.moveTo(t, "ordered", ts);
    if (t.state === "ordered") this.moveTo(t, "bill_requested", ts);
    this.greetIfFirst(t, before, ts, changes);
    const task = this.newTask(t, "bring_bill", "high", ts);
    changes.upserted.push({ ...task });
    this.state.stats.billRequests += 1;
    return this.finish(t, before, changes, { task: { ...task }, tableState: t.state });
  }

  /** An order from the QR page: the table is occupied, ordered, and a confirm_order task asks the staff to take it. */
  order(tableId: string, lines: readonly OrderLine[]): Outcome<GuestOrderReceipt> | { ok: false; reason: "unknown_menu_item" } {
    const t = this.findTable(tableId);
    if (!t) return { ok: false, reason: "not_found" };
    let totalE4 = 0;
    let quantity = 0;
    for (const line of lines) {
      const item = this.state.items.find((x) => x.id === line.menuItemId && x.available);
      if (!item) return { ok: false, reason: "unknown_menu_item" };
      totalE4 += item.priceE4 * line.quantity;
      quantity += line.quantity;
    }
    const ts = this.now();
    const before = t.state;
    if (!this.ensureOccupied(t, ts)) return { ok: false, reason: "table_closed" };
    if (t.state === "seated" || t.state === "attended") this.moveTo(t, "ordered", ts);
    const changes = emptyChanges();
    this.greetIfFirst(t, before, ts, changes);
    const task = this.newTask(t, "confirm_order", "medium", ts);
    changes.upserted.push({ ...task });
    this.state.stats.orders += 1;
    this.state.stats.items += quantity;
    this.state.stats.revenueE4 += totalE4;
    const orderId = nextId(this.state, KIND.order);
    const tabId = nextId(this.state, KIND.tab);
    return this.finish(t, before, changes, { orderId, tabId, totalE4, task: { ...task }, tableState: t.state });
  }

  /**
   * A party sits down at a free table and waits to be greeted. (The real system seats a table on the guests'
   * first action; here the greeting alone stands for a party that has not scanned anything yet.)
   */
  seat(tableId: string): boolean {
    const t = this.findTable(tableId);
    if (!t || t.state !== "free") return false;
    const ts = this.now();
    this.moveTo(t, "seated", ts);
    const changes = emptyChanges();
    changes.upserted.push({ ...this.newTask(t, "greet", "medium", ts) });
    changes.tables.push(this.tableView(t));
    this.publish(changes);
    return true;
  }

  /**
   * One simulated guest request at a random suitable table: a party sits down, calls the waiter or asks for the
   * bill. Returns false when nothing fits (no free table, nobody to call, too many tasks waiting already).
   */
  simulateGuest(random: () => number): boolean {
    if (this.state.tasks.filter(isUnclaimed).length >= MAX_UNCLAIMED) return false;
    const waiting = (t: DemoTable, type: TaskType) =>
      this.state.tasks.some((x) => x.tableId === t.id && x.type === type && isUnfinished(x));
    const occupied = (t: DemoTable) => t.state === "seated" || t.state === "attended" || t.state === "ordered";
    const kinds: { act: (t: DemoTable) => void; tables: DemoTable[] }[] = [
      { act: (t) => this.seat(t.id), tables: this.state.tables.filter((t) => t.state === "free") },
      {
        act: (t) => this.call(t.id),
        tables: this.state.tables.filter((t) => (occupied(t) || t.state === "bill_requested") && !waiting(t, "call")),
      },
      { act: (t) => this.bill(t.id), tables: this.state.tables.filter((t) => occupied(t) && !waiting(t, "bring_bill")) },
    ];
    const possible = kinds.filter((k) => k.tables.length > 0);
    if (possible.length === 0) return false;
    const kind = pick(possible, random);
    kind.act(pick(kind.tables, random));
    return true;
  }

  // ---- rules ----

  private record(t: DemoTable): { state: TableState; previous?: OccupiedState } {
    return t.previous ? { state: t.state, previous: t.previous } : { state: t.state };
  }

  /** The first guest action on a free table seats it; a scan at an away table means the guests are back. */
  private ensureOccupied(t: DemoTable, ts: number): boolean {
    switch (t.state) {
      case "free":
        this.moveTo(t, "seated", ts);
        return true;
      case "away":
        this.moveTo(t, t.previous ?? "seated", ts);
        return true;
      case "needs_clearing":
        return false; // the tab is closed: ordering from a photographed QR must stop
      default:
        return true;
    }
  }

  private greetIfFirst(t: DemoTable, before: TableState, ts: number, changes: Changes): void {
    if (before === "free") changes.upserted.push({ ...this.newTask(t, "greet", "medium", ts) });
  }

  private finish<T>(t: DemoTable, before: TableState, changes: Changes, value: T): { ok: true; value: T } {
    if (t.state !== before) changes.tables.push(this.tableView(t));
    this.publish(changes);
    return { ok: true, value };
  }

  /** A legal move of the diagram; a bug in the demo's own rules is loud rather than a wrong table. */
  private moveTo(t: DemoTable, to: TableState, ts: number): void {
    if (!canTransitionTable(this.record(t), to)) throw new Error(`Illegal table transition: ${t.state} -> ${to}`);
    this.setState(t, to, to === "away" ? (t.state as OccupiedState) : null, ts);
  }

  /** Writes the state. A visit begins when a table leaves free or needs_clearing for an occupied state. */
  private setState(t: DemoTable, to: TableState, previous: OccupiedState | null, ts: number): void {
    if (closesTab(t.state) && !closesTab(to)) t.visitStart = ts;
    t.state = to;
    t.previous = previous;
    t.since = ts;
  }

  /** A task only moves its table while it belongs to the table's current visit. */
  private inCurrentVisit(t: DemoTable, task: Task): boolean {
    if (closesTab(t.state)) return false;
    return t.visitStart === null || Date.parse(task.createdAt) >= t.visitStart;
  }

  /**
   * The visit is over: the tab closes (the demo keeps none; nothing in the app reads it) and the tasks nobody has
   * taken are cancelled. Accepted tasks stay with their waiter, but no longer move the table.
   */
  private endVisit(t: DemoTable): { id: string; reason: TaskRemovedReason }[] {
    const cancelled: { id: string; reason: TaskRemovedReason }[] = [];
    for (const task of this.state.tasks) {
      if (task.tableId === t.id && isUnclaimed(task)) {
        task.status = "cancelled";
        cancelled.push({ id: task.id, reason: "cancelled" });
      }
    }
    return cancelled;
  }

  private newTask(t: DemoTable, type: TaskType, priority: TaskPriority, ts: number): Task {
    const task: Task = {
      id: nextId(this.state, KIND.task),
      venueId: this.state.venue.id,
      tableId: t.id,
      tableName: t.name,
      type,
      priority,
      status: "open",
      escalationLevel: 0,
      createdAt: iso(ts),
      acceptedBy: null,
      acceptedAt: null,
      doneAt: null,
      doneBy: null,
    };
    this.state.tasks.push(task);
    return task;
  }
}
