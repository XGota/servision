import type { Client, ConnectionStatus, Table, Task, VenueEvent, VenueHandlers } from "@servision/api-client";

export type LoadStatus = "loading" | "ready" | "error";

export interface LiveState {
  /** Tasks still unclaimed (open and escalated), unsorted. */
  open: Task[];
  /** Tasks this staff member has accepted and not finished, unsorted. */
  mine: Task[];
  tables: Table[];
  /** "ready" once the first load succeeded; "error" only while nothing has loaded yet. */
  tasksStatus: LoadStatus;
  tablesStatus: LoadStatus;
  /** The last reload failed, so the data may be out of date. */
  tasksStale: boolean;
  tablesStale: boolean;
  /** Pull-to-refresh in progress. */
  tasksRefreshing: boolean;
  tablesRefreshing: boolean;
  connection: ConnectionStatus;
  /** Show the "offline" banner: not connected, and either it was connected before or startup is over. */
  offline: boolean;
}

export interface LiveDeps {
  client: Pick<Client, "listTasks" | "listTables" | "listAcceptedBy">;
  /** Opens the venue feed and returns the unsubscribe function. */
  subscribe: (handlers: VenueHandlers) => () => void;
  venueId: string;
  staffId: string;
  /** Full reload while the socket is open (the feed has no replay and dead connections can be silent). Default 30 s. */
  resyncMs?: number;
  /** No banner for this long after start unless a connection was already made. Default 2 s. */
  graceMs?: number;
}

type LoadMode = "initial" | "refresh" | "background";

const INITIAL: LiveState = {
  open: [],
  mine: [],
  tables: [],
  tasksStatus: "loading",
  tablesStatus: "loading",
  tasksStale: false,
  tablesStale: false,
  tasksRefreshing: false,
  tablesRefreshing: false,
  connection: "connecting",
  offline: false,
};

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 } as const;

/** Highest priority first; within a priority the most escalated first, then the newest (as the REST list). */
export function sortTasks(tasks: readonly Task[]): Task[] {
  return [...tasks].sort(
    (a, b) =>
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      escalationRank(b) - escalationRank(a) ||
      Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
}

function escalationRank(task: Task): number {
  return task.escalationLevel * 2 + (task.status === "escalated" ? 1 : 0);
}

/** Of two versions of a task, the more escalated one (escalation only goes up); a tie goes to `incoming`. */
function newerTask(current: Task | undefined, incoming: Task): Task {
  return current && escalationRank(current) > escalationRank(incoming) ? current : incoming;
}

function isUnclaimed(task: Task): boolean {
  return task.status === "open" || task.status === "escalated";
}

function upsertById<T extends { id: string }>(list: readonly T[], item: T): T[] {
  return list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];
}

/**
 * The app's live venue data: tasks (open and mine) and tables, loaded over REST and kept current by the
 * WebSocket feed. One instance per app. REST responses and feed events race, so every change that is made
 * locally (an event, an accept, a done) is stamped with a tick and a load only overrides what it started
 * before.
 */
export class VenueStore {
  private state: LiveState = INITIAL;
  private readonly listeners = new Set<() => void>();
  private readonly eventListeners = new Set<(event: VenueEvent) => void>();
  private readonly deps: LiveDeps;

  private tick = 0;
  /** Task id -> tick at which it left the open list locally (accepted, taken, gone, removed event). */
  private readonly removedAt = new Map<string, number>();
  /** Ids whose removal the server has announced (task.removed): only upserts after that can be a reopening. */
  private readonly removalConfirmed = new Set<string>();
  /** Task id -> tick at which an event put it in the open list. */
  private readonly upsertedAt = new Map<string, number>();
  /** Task id -> tick at which it left "mine" locally (done, taken over, removed event). */
  private readonly mineRemovedAt = new Map<string, number>();
  /** Task id -> tick at which it joined "mine" locally (accept response). */
  private readonly mineAddedAt = new Map<string, number>();
  private appliedTasks = 0;
  private appliedTables = 0;

  private unsubscribe: (() => void) | null = null;
  private resyncTimer: ReturnType<typeof setInterval> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private everOpen = false;
  private graceOver = false;

  constructor(deps: LiveDeps) {
    this.deps = deps;
  }

  /** The signed-in user this store acts for (whose accepted tasks are "mine"). */
  get staffId(): string {
    return this.deps.staffId;
  }

  getState = (): LiveState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Every feed event, after the store has applied it (the Today and Alerts screens refresh on these). */
  subscribeEvents = (listener: (event: VenueEvent) => void): (() => void) => {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  };

  /** A table changed locally (the override response); an event or load that is newer by `since` wins. */
  setTable(table: Table): void {
    const current = this.state.tables.find((x) => x.id === table.id);
    if (current && Date.parse(current.since) > Date.parse(table.since)) return;
    this.patch({ tables: upsertById(this.state.tables, table) });
  }

  /** Opens the feed and loads. Safe to call again after `stop`. */
  start(): void {
    if (this.unsubscribe) return;
    this.everOpen = false;
    this.graceOver = false;
    this.graceTimer = setTimeout(() => {
      this.graceOver = true;
      this.patch({});
    }, this.deps.graceMs ?? 2000);
    this.unsubscribe = this.deps.subscribe({ onEvent: this.onEvent, onStatus: this.onStatus });
    void this.loadTasks("initial");
    void this.loadTables("initial");
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.clearResync();
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }

  /** Loads that the screens trigger (retry from the error state, pull-to-refresh). */
  retryTasks = (): Promise<void> => this.loadTasks("initial");
  retryTables = (): Promise<void> => this.loadTables("initial");
  refreshTasks = (): Promise<void> => this.loadTasks("refresh");
  /** Silent reload of tasks and mine (no spinner); used when a request's outcome is unknown. */
  reloadTasks = (): Promise<void> => this.loadTasks("background");
  refreshTables = (): Promise<void> => this.loadTables("refresh");

  /** A task left the open list locally: accepted by us, taken by a colleague, or gone. */
  removeOpen(id: string): void {
    this.removedAt.set(id, ++this.tick);
    // A confirmation stays: when the server's task.removed beat our own accept response here, the feed has
    // already passed the removal, so a later open upsert is still a genuine reopening.
    this.upsertedAt.delete(id);
    this.patch({ open: this.state.open.filter((task) => task.id !== id) });
  }

  /** The task is ours (accept response). */
  addMine(task: Task): void {
    this.mineAddedAt.set(task.id, ++this.tick);
    this.mineRemovedAt.delete(task.id);
    this.patch({ mine: upsertById(this.state.mine, task) });
  }

  /** The task is no longer ours (done, or a colleague holds it). */
  removeMine(id: string): void {
    this.mineRemovedAt.set(id, ++this.tick);
    this.mineAddedAt.delete(id);
    this.patch({ mine: this.state.mine.filter((task) => task.id !== id) });
  }

  private readonly onEvent = (event: VenueEvent): void => {
    this.applyEvent(event);
    for (const listener of [...this.eventListeners]) listener(event);
  };

  private applyEvent(event: VenueEvent): void {
    switch (event.type) {
      case "task.upserted":
        return this.onTaskUpserted(event.task);
      case "task.removed":
        this.removeOpen(event.id);
        this.removalConfirmed.add(event.id);
        // Accepted tasks stay with their acceptor: "mine" is filled from the accept response and REST.
        if (event.reason !== "accepted") this.removeMine(event.id);
        return;
      case "table.updated": {
        const incoming = event.table;
        const current = this.state.tables.find((table) => table.id === incoming.id);
        if (current && Date.parse(current.since) > Date.parse(incoming.since)) return;
        this.patch({ tables: upsertById(this.state.tables, incoming) });
      }
    }
  }

  /**
   * Done and cancelled are final, so a non-open upsert never brings a task back. An open or escalated upsert
   * does, even for a task removed here, once the server has announced the removal (before that, an upsert can
   * be an older one delayed behind our own accept response): an accepted task goes back to open when its waiter is disabled
   * or the bill is requested again, and the server publishes that as an upsert. It also leaves "mine" then.
   */
  private onTaskUpserted(task: Task): void {
    if (this.removedAt.has(task.id)) {
      if (!isUnclaimed(task) || !this.removalConfirmed.has(task.id)) return;
      this.removedAt.delete(task.id);
      this.removalConfirmed.delete(task.id);
    }
    // A reopened task has no acceptor. It leaves "mine" also when a load put it there (after a restart, say),
    // with no local removal to confirm; one we accepted here always has one, so the check above guards it.
    if (isUnclaimed(task) && task.acceptedBy == null && this.state.mine.some((x) => x.id === task.id)) {
      this.removeMine(task.id);
    }
    if (!isUnclaimed(task)) {
      this.patch({ open: this.state.open.filter((x) => x.id !== task.id) });
      return;
    }
    this.upsertedAt.set(task.id, ++this.tick);
    const current = this.state.open.find((x) => x.id === task.id);
    this.patch({ open: upsertById(this.state.open, newerTask(current, task)) });
  }

  private readonly onStatus = (connection: ConnectionStatus): void => {
    if (connection === "open") {
      this.everOpen = true;
      this.reload();
      this.clearResync();
      this.resyncTimer = setInterval(() => this.reload(), this.deps.resyncMs ?? 30_000);
    } else {
      this.clearResync();
    }
    this.patch({ connection });
  };

  private clearResync(): void {
    if (this.resyncTimer) clearInterval(this.resyncTimer);
    this.resyncTimer = null;
  }

  /** Full silent reload (on every connect and periodically while open). */
  private reload(): void {
    void this.loadTasks("background");
    void this.loadTables("background");
  }

  private patch(change: Partial<LiveState>): void {
    const next = { ...this.state, ...change };
    next.offline = next.connection !== "open" && (this.everOpen || this.graceOver);
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }

  private async loadTasks(mode: LoadMode): Promise<void> {
    const startedAt = ++this.tick;
    if (mode === "refresh") this.patch({ tasksRefreshing: true });
    else if (mode === "initial" && this.state.tasksStatus === "error") this.patch({ tasksStatus: "loading" });
    try {
      const [open, mine] = await Promise.all([
        this.deps.client.listTasks(this.deps.venueId, ["open", "escalated"]),
        this.deps.client.listAcceptedBy(this.deps.venueId, this.deps.staffId),
      ]);
      // A load that started later already answered with fresher data.
      if (startedAt < this.appliedTasks) return;
      this.appliedTasks = startedAt;
      this.patch({
        open: this.reconcileOpen(open, startedAt),
        mine: this.reconcileMine(mine, startedAt),
        tasksStatus: "ready",
        tasksStale: false,
      });
    } catch {
      // A failure of a load that a newer one already superseded says nothing about the fresh data.
      if (startedAt < this.appliedTasks) return;
      if (this.state.tasksStatus === "ready") this.patch({ tasksStale: true });
      else if (mode === "initial") this.patch({ tasksStatus: "error" });
    } finally {
      if (mode === "refresh") this.patch({ tasksRefreshing: false });
    }
  }

  private async loadTables(mode: LoadMode): Promise<void> {
    const startedAt = ++this.tick;
    if (mode === "refresh") this.patch({ tablesRefreshing: true });
    else if (mode === "initial" && this.state.tablesStatus === "error") this.patch({ tablesStatus: "loading" });
    try {
      const loaded = await this.deps.client.listTables(this.deps.venueId);
      if (startedAt < this.appliedTables) return;
      this.appliedTables = startedAt;
      // An event that arrived while the request was out may be newer than the response.
      const current = new Map(this.state.tables.map((table) => [table.id, table]));
      const tables = loaded.map((table) => {
        const known = current.get(table.id);
        return known && Date.parse(known.since) > Date.parse(table.since) ? known : table;
      });
      this.patch({ tables, tablesStatus: "ready", tablesStale: false });
    } catch {
      if (startedAt < this.appliedTables) return;
      if (this.state.tablesStatus === "ready") this.patch({ tablesStale: true });
      else if (mode === "initial") this.patch({ tablesStatus: "error" });
    } finally {
      if (mode === "refresh") this.patch({ tablesRefreshing: false });
    }
  }

  /**
   * The loaded list, minus tasks removed locally after the load started (its response may predate
   * the removal), keeping the more escalated version of each task, plus tasks an event added after
   * the load started that the response does not know yet.
   */
  private reconcileOpen(loaded: readonly Task[], startedAt: number): Task[] {
    const current = new Map(this.state.open.map((task) => [task.id, task]));
    const result: Task[] = [];
    const seen = new Set<string>();
    for (const task of loaded) {
      const removed = this.removedAt.get(task.id) ?? 0;
      if (removed >= startedAt) continue;
      // The server lists it as unclaimed after our removal: the removal no longer holds.
      this.removedAt.delete(task.id);
      this.removalConfirmed.delete(task.id);
      seen.add(task.id);
      result.push(newerTask(current.get(task.id), task));
    }
    for (const task of this.state.open) {
      if (!seen.has(task.id) && (this.upsertedAt.get(task.id) ?? 0) > startedAt) result.push(task);
    }
    return result;
  }

  private reconcileMine(loaded: readonly Task[], startedAt: number): Task[] {
    const result: Task[] = [];
    const seen = new Set<string>();
    for (const task of loaded) {
      if ((this.mineRemovedAt.get(task.id) ?? 0) >= startedAt) continue;
      this.mineRemovedAt.delete(task.id);
      seen.add(task.id);
      result.push(task);
    }
    for (const task of this.state.mine) {
      if (!seen.has(task.id) && (this.mineAddedAt.get(task.id) ?? 0) > startedAt) result.push(task);
    }
    return result;
  }
}
