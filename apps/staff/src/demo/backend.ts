import {
  ApiError,
  type Alerts,
  type Client,
  type DataChangedEvent,
  type GuestResult,
  type GuestView,
  type LoginResponse,
  type Me,
  type OrderLine,
  type OverrideState,
  type QrCode,
  type Station,
  type TodaySummary,
  type VenueEvent,
  type VenueHandlers,
} from "@servision/api-client";
import { TABLE_STATES } from "@servision/domain";
import { Floor, sortTasks, type Changes } from "./floor.ts";
import { Owner, forbidden, invalid, notFound, randomCode, type Actor } from "./owner.ts";
import {
  DEMO_OWNER_ID,
  DEMO_OWNER_TOKEN,
  DEMO_STAFF_TOKEN,
  DEMO_WAITER_ID,
  STATION_STALE_MINUTES,
  buildSeed,
  iso,
  type DemoStation,
} from "./state.ts";

/**
 * The offline demo "server": an implementation of the whole `Client` and of the venue feed that keeps everything in
 * memory (see `state.ts`), so a build with `EXPO_PUBLIC_DEMO=1` can be clicked through with no backend anywhere.
 * State is built when the app starts and resets when it restarts; nothing is persisted.
 *
 * The rules are the backend's (`floor.ts`, `owner.ts`). Calls wait 150 to 300 ms like a network would, so loading
 * states look real; feed events are delivered at the moment the change is made, before the call that caused it
 * returns, as the real socket does close enough for the store to cope with either order.
 */

export interface DemoOptions {
  /** The session token the app holds (see `setSessionToken` in api.ts). Read when a call starts. */
  getToken?: () => string | null;
  /** Called when a call that carried the current token learns the session is over (a 401). */
  onUnauthorized?: () => void;
  /** Milliseconds a call waits before it is answered; 0 answers at once. Default 150 to 300. */
  delayMs?: () => number;
  /** Source of randomness in [0, 1): codes, tokens and the simulated guests. Default `Math.random`. */
  random?: () => number;
  /** The clock (ms since the epoch). Default `Date.now`. */
  now?: () => number;
}

export interface DemoBackend {
  client: Client;
  /** Same contract as `openFeed` in api.ts. */
  openFeed(venueId: string, handlers: VenueHandlers): () => void;
}

/** A simulated guest request arrives this often while a feed is subscribed. */
export const SIMULATED_GUEST_MIN_MS = 40_000;
export const SIMULATED_GUEST_MAX_MS = 70_000;

const DAY_MS = 24 * 60 * 60_000;
const PAIRING_CODE_MS = 15 * 60_000;

const notAvailable = () => new ApiError("forbidden", 403, "not_available_in_demo");

type Need = "any" | "manager" | "owner";

export function createDemoBackend(options: DemoOptions = {}): DemoBackend {
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;
  const delayMs = options.delayMs ?? (() => 150 + random() * 150);
  const state = buildSeed(now());

  // ---- the feed ----

  interface Feed {
    handlers: VenueHandlers;
  }
  const feeds = new Set<Feed>();
  let guestTimer: ReturnType<typeof setTimeout> | undefined;

  /** A handler that throws must not fail the change that caused the event. */
  function deliver(each: (handlers: VenueHandlers) => void): void {
    for (const feed of [...feeds]) {
      try {
        each(feed.handlers);
      } catch {
        // the subscriber's problem
      }
    }
  }

  const emit = (event: VenueEvent) => deliver((h) => h.onEvent(event));
  const dataChanged = (event: DataChangedEvent) => deliver((h) => h.onDataChanged?.(event));

  function publish(changes: Changes): void {
    for (const task of changes.upserted) emit({ type: "task.upserted", task });
    for (const removal of changes.removed) emit({ type: "task.removed", id: removal.id, reason: removal.reason });
    for (const table of changes.tables) emit({ type: "table.updated", table });
  }

  const floor = new Floor(state, now, publish);
  const owner = new Owner(state, now, random, dataChanged);

  function scheduleGuest(): void {
    const wait = SIMULATED_GUEST_MIN_MS + random() * (SIMULATED_GUEST_MAX_MS - SIMULATED_GUEST_MIN_MS);
    guestTimer = setTimeout(() => {
      guestTimer = undefined;
      floor.simulateGuest(random);
      if (feeds.size > 0) scheduleGuest();
    }, wait);
  }

  function openFeed(_venueId: string, handlers: VenueHandlers): () => void {
    const feed: Feed = { handlers };
    let subscribed = true;
    handlers.onStatus?.("connecting");
    void Promise.resolve().then(() => {
      if (subscribed) handlers.onStatus?.("open");
    });
    feeds.add(feed);
    if (feeds.size === 1) scheduleGuest();
    return () => {
      subscribed = false;
      feeds.delete(feed);
      if (feeds.size === 0 && guestTimer !== undefined) {
        clearTimeout(guestTimer);
        guestTimer = undefined;
      }
    };
  }

  // ---- calls ----

  const pause = async (): Promise<void> => {
    const ms = delayMs();
    if (ms > 0) await new Promise<void>((resolve) => setTimeout(resolve, ms));
  };

  /** A call that needs no session (logins, health, the guest page). */
  async function open<T>(work: () => T): Promise<T> {
    await pause();
    return work();
  }

  function identify(token: string | null): Actor {
    if (token === DEMO_STAFF_TOKEN) return { userId: DEMO_WAITER_ID, role: "waiter" };
    if (token === DEMO_OWNER_TOKEN) return { userId: DEMO_OWNER_ID, role: "owner" };
    throw new ApiError("unauthorized", 401, "unauthorized");
  }

  /** A call with a session; the token is read before the wait, as the real client does. */
  async function call<T>(need: Need, work: (who: Actor) => T): Promise<T> {
    const token = options.getToken?.() ?? null;
    await pause();
    let who: Actor;
    try {
      who = identify(token);
    } catch (error) {
      if (token !== null && options.getToken?.() === token) options.onUnauthorized?.();
      throw error;
    }
    if (need === "owner" ? who.role !== "owner" : need === "manager" && who.role === "waiter") throw forbidden();
    return work(who);
  }

  /** As `call` for the endpoints that return their failures instead of throwing. */
  async function result<R>(need: Need, work: (who: Actor) => R): Promise<R | { ok: false; reason: "unauthorized" | "forbidden" }> {
    try {
      return await call(need, work);
    } catch (error) {
      if (error instanceof ApiError && (error.kind === "unauthorized" || error.kind === "forbidden")) {
        return { ok: false, reason: error.kind };
      }
      throw error;
    }
  }

  const unavailable = <T>(): Promise<T> =>
    open<T>(() => {
      throw notAvailable();
    });

  /** Every venue-scoped endpoint answers 403 for a venue the session does not belong to. */
  function inVenue(venueId: string): void {
    if (venueId !== state.venue.id) throw forbidden();
  }

  // ---- identity ----

  function meFor(who: Actor): Me {
    const member = state.members.find((m) => m.userId === who.userId)!;
    const staff = who.role !== "owner";
    return {
      session: { kind: staff ? "staff" : "user", admin: false, venueId: staff ? state.venue.id : null, expiresAt: iso(now() + 30 * DAY_MS) },
      user: { id: member.userId, displayName: member.displayName, email: member.email, isAdmin: false },
      memberships: [{ venueId: state.venue.id, venueName: state.venue.name, role: member.role }],
      sections: state.sections
        .filter((s) => s.userId === member.userId)
        .map((s) => ({ id: s.id, venueId: state.venue.id, name: s.name, tableIds: [...s.tableIds] })),
    };
  }

  const loginAs = (token: string, who: Actor): { ok: true; login: LoginResponse } => ({
    ok: true,
    login: { token, ...meFor(who) },
  });

  // ---- the day ----

  function today(date: string | undefined): TodaySummary {
    const timezone = state.venue.timezone;
    const day = localDate(now(), timezone);
    const target = date ?? day;
    const from = Date.parse(`${target}T00:00:00Z`) - zoneOffsetMs(now(), timezone);
    const range = { date: target, timezone, from: iso(from), to: iso(from + DAY_MS) };
    if (target !== day) {
      // nothing has happened on any other day in a demo
      return {
        ...range,
        orders: 0,
        items: 0,
        revenueE4: 0,
        guestCalls: 0,
        billRequests: 0,
        timeToAccept: { count: 0, medianSeconds: null, p90Seconds: null },
        escalations: 0,
        tablesTurned: 0,
      };
    }
    const { stats } = state;
    const seconds = [...stats.acceptSeconds].sort((a, b) => a - b);
    return {
      ...range,
      orders: stats.orders,
      items: stats.items,
      revenueE4: stats.revenueE4,
      guestCalls: stats.guestCalls,
      billRequests: stats.billRequests,
      timeToAccept: { count: seconds.length, medianSeconds: percentile(seconds, 0.5), p90Seconds: percentile(seconds, 0.9) },
      escalations: Math.max(stats.escalations, state.tasks.filter((t) => t.escalationLevel > 0).length),
      tablesTurned: stats.tablesTurned,
    };
  }

  function alerts(): Alerts {
    const minutes = state.venue.tableAlertMinutes;
    const at = now();
    return {
      escalatedTasks: sortTasks(state.tasks.filter((t) => t.status === "escalated")),
      tables: state.tables
        .filter((t) => (t.state === "bill_requested" || t.state === "needs_clearing") && t.since <= at - minutes * 60_000)
        .sort((a, b) => a.since - b.since || (a.name < b.name ? -1 : 1))
        .map((t) => ({ tableId: t.id, tableName: t.name, state: t.state, since: iso(t.since), minutes: Math.floor((at - t.since) / 60_000) })),
      stations: state.stations
        .filter((s) => s.revokedAt === null && stationLastSeen(s) < at - STATION_STALE_MINUTES * 60_000)
        .sort((a, b) => stationLastSeen(a) - stationLastSeen(b))
        .map((s) => ({ id: s.id, name: s.name, lastSeen: iso(stationLastSeen(s)), minutes: Math.floor((at - stationLastSeen(s)) / 60_000) })),
      tableAlertMinutes: minutes,
      stationStaleMinutes: STATION_STALE_MINUTES,
    };
  }

  /** An online station reports in all the time. */
  const stationLastSeen = (s: DemoStation): number => s.lastSeen ?? now() - 20_000;

  function stationView(s: DemoStation): Station {
    const status = s.revokedAt !== null ? "revoked" : now() - stationLastSeen(s) > STATION_STALE_MINUTES * 60_000 ? "stale" : "online";
    return {
      id: s.id,
      name: s.name,
      publicKeyFingerprint: s.publicKeyFingerprint,
      pairedAt: iso(s.pairedAt),
      lastSeen: iso(stationLastSeen(s)),
      revokedAt: s.revokedAt === null ? null : iso(s.revokedAt),
      status,
    };
  }

  function qrCode(t: (typeof state.tables)[number]): QrCode {
    return { tableId: t.id, tableName: t.name, area: state.areas.find((a) => a.id === t.areaId)?.name ?? "", token: t.qrToken };
  }

  // ---- the guest page ----

  function guestTable(qrToken: string) {
    const t = state.tables.find((x) => x.qrToken === qrToken);
    if (!t) throw notFound("not_found");
    return t;
  }

  function guestView(qrToken: string): GuestView {
    const t = guestTable(qrToken);
    const { categories } = owner.getMenu();
    return {
      venue: { id: state.venue.id, name: state.venue.name, currency: state.venue.currency },
      table: { id: t.id, name: t.name },
      menu: categories
        .map((c) => ({
          id: c.id,
          name: c.nameSq,
          items: c.items.filter((i) => i.available).map((i) => ({ id: i.id, name: i.nameSq, priceE4: i.priceE4, vatLetter: i.vatLetter })),
        }))
        .filter((c) => c.items.length > 0),
    };
  }

  /** The guest page's failures are returned. Idempotency keys are not kept: the demo has no retries to protect. */
  function guestWrite<T>(qrToken: string, write: (tableId: string) => { ok: true; value: T } | { ok: false; reason: "not_found" | "table_closed" | "unknown_menu_item" }): GuestResult<T> {
    const t = state.tables.find((x) => x.qrToken === qrToken);
    if (!t) return { ok: false, reason: "not_found" };
    return write(t.id);
  }

  const validLines = (lines: readonly OrderLine[]): boolean =>
    Array.isArray(lines) &&
    lines.length > 0 &&
    lines.every((l) => typeof l.menuItemId === "string" && Number.isInteger(l.quantity) && l.quantity >= 1 && l.quantity <= 99);

  const client: Client = {
    health: () => open(() => ({ status: "ok" })),

    loginOwner: (credentials) =>
      open(() =>
        credentials.email?.trim() && credentials.password
          ? loginAs(DEMO_OWNER_TOKEN, { userId: DEMO_OWNER_ID, role: "owner" })
          : { ok: false, reason: "bad_request" },
      ),
    loginStaff: (credentials) =>
      open(() =>
        credentials.venueCode?.trim() && credentials.pin
          ? loginAs(DEMO_STAFF_TOKEN, { userId: DEMO_WAITER_ID, role: "waiter" })
          : { ok: false, reason: "bad_request" },
      ),
    loginAdmin: () => unavailable(),
    me: () => call("any", meFor),
    logout: () => open(() => ({ ok: true })),
    changePassword: (input) =>
      result("any", (who) => {
        if (who.role === "waiter") return { ok: false, reason: "forbidden" };
        if (!input.currentPassword) return { ok: false, reason: "wrong_password" };
        if (input.newPassword.length < 10 || input.newPassword.length > 200) return { ok: false, reason: "invalid_password" };
        return { ok: true, sessionsRevoked: 0 };
      }),
    pairStation: () => unavailable(),

    listTables: (venueId) =>
      call("any", () => {
        inVenue(venueId);
        return floor.tables();
      }),
    listTasks: (venueId, statuses) =>
      call("any", () => {
        inVenue(venueId);
        return floor.tasks(statuses);
      }),
    listAcceptedBy: (venueId, staffId) =>
      call("any", () => {
        inVenue(venueId);
        return floor.tasks(["accepted"]).filter((task) => task.acceptedBy === staffId);
      }),
    acceptTask: (taskId) => result("any", (who) => floor.accept(taskId, who.userId)),
    doneTask: (taskId) => result("any", (who) => floor.done(taskId, who.userId)),
    overrideTable: (tableId, tableState: OverrideState) =>
      call("manager", () => {
        if (!TABLE_STATES.includes(tableState) || (tableState as string) === "away") throw invalid("state");
        const table = floor.override(tableId, tableState);
        if (!table) throw notFound("table_not_found");
        return table;
      }),

    getMenu: (venueId) =>
      call("any", () => {
        inVenue(venueId);
        return owner.getMenu();
      }),
    createCategory: (venueId, input) =>
      call("manager", () => {
        inVenue(venueId);
        return owner.createCategory(input);
      }),
    updateCategory: (venueId, id, input) =>
      call("manager", () => {
        inVenue(venueId);
        return owner.updateCategory(id, input);
      }),
    deleteCategory: (venueId, id) =>
      call("manager", () => {
        inVenue(venueId);
        owner.deleteCategory(id);
      }),
    createItem: (venueId, input) =>
      call("manager", () => {
        inVenue(venueId);
        return owner.createItem(input);
      }),
    updateItem: (venueId, id, input) =>
      call("manager", () => {
        inVenue(venueId);
        return owner.updateItem(id, input);
      }),
    deleteItem: (venueId, id) =>
      call("manager", () => {
        inVenue(venueId);
        owner.deleteItem(id);
      }),

    listStaff: (venueId) =>
      call("manager", () => {
        inVenue(venueId);
        return owner.listStaff();
      }),
    addStaff: (venueId, input) =>
      call("manager", (who) => {
        inVenue(venueId);
        return owner.addStaff(who, input);
      }),
    setStaffPin: (venueId, userId, pin) =>
      call("manager", (who) => {
        inVenue(venueId);
        return owner.setStaffPin(who, userId, pin);
      }),
    disableStaff: (venueId, userId) =>
      call("manager", (who) => {
        inVenue(venueId);
        return owner.disableStaff(who, userId);
      }),
    enableStaff: (venueId, userId) =>
      call("manager", (who) => {
        inVenue(venueId);
        return owner.enableStaff(who, userId);
      }),

    listSections: (venueId) =>
      call("any", () => {
        inVenue(venueId);
        return owner.listSections();
      }),
    createSection: (venueId, input) =>
      call("manager", () => {
        inVenue(venueId);
        return owner.createSection(input);
      }),
    updateSection: (venueId, id, input) =>
      call("manager", () => {
        inVenue(venueId);
        return owner.updateSection(id, input);
      }),
    deleteSection: (venueId, id) =>
      call("manager", () => {
        inVenue(venueId);
        owner.deleteSection(id);
      }),

    getSettings: (venueId) =>
      call("manager", () => {
        inVenue(venueId);
        return owner.getSettings();
      }),
    updateSettings: (venueId, input) =>
      call("manager", () => {
        inVenue(venueId);
        return owner.updateSettings(input);
      }),
    rotateStaffCode: (venueId) =>
      call("manager", () => {
        inVenue(venueId);
        return owner.rotateStaffCode();
      }),

    getToday: (venueId, date) =>
      call("manager", () => {
        inVenue(venueId);
        return today(date);
      }),
    getAlerts: (venueId) =>
      call("manager", () => {
        inVenue(venueId);
        return alerts();
      }),
    listQrCodes: (venueId) =>
      call("manager", () => {
        inVenue(venueId);
        return state.tables.map(qrCode);
      }),
    rotateQrCode: (venueId, tableId) =>
      call("manager", () => {
        inVenue(venueId);
        const table = floor.findTable(tableId);
        if (!table) throw notFound("table_not_found");
        // the old token stops resolving at once
        table.qrToken = Array.from({ length: 32 }, () => "0123456789abcdef"[Math.floor(random() * 16)]).join("");
        return qrCode(table);
      }),

    createPairingCode: (venueId) =>
      call("owner", () => {
        inVenue(venueId);
        return { code: randomCode(8, random), expiresAt: iso(now() + PAIRING_CODE_MS) };
      }),
    listStations: (venueId) =>
      call("manager", () => {
        inVenue(venueId);
        return state.stations.map(stationView);
      }),
    revokeStation: (venueId, stationId) =>
      call("owner", () => {
        inVenue(venueId);
        const station = state.stations.find((s) => s.id === stationId);
        if (!station) throw notFound("station_not_found");
        if (station.revokedAt === null) {
          station.lastSeen = stationLastSeen(station);
          station.revokedAt = now();
        }
        return stationView(station);
      }),

    // Only a station's own session syncs; the demo has none.
    syncEvents: () => result("any", () => ({ ok: false, reason: "forbidden" })),
    getVenueConfig: (venueId) =>
      call("any", () => {
        inVenue(venueId);
        const { venue } = state;
        return {
          id: venue.id,
          name: venue.name,
          timezone: venue.timezone,
          currency: venue.currency,
          languages: [...venue.languages],
          tableAlertMinutes: venue.tableAlertMinutes,
        };
      }),
    listBills: (venueId) =>
      call("any", () => {
        inVenue(venueId);
        return [];
      }),
    registerPushToken: (input) => call("any", () => ({ deviceId: input.deviceId, platform: input.platform ?? null })),
    removePushToken: () => call("any", () => undefined),

    adminCreateVenue: () => unavailable(),
    adminListVenues: () => unavailable(),
    adminGetVenue: () => unavailable(),
    adminCreatePairingCode: () => unavailable(),
    adminImportMenu: () => unavailable(),
    adminListIncidents: () => unavailable(),
    adminDisableUser: () => unavailable(),
    adminEnableUser: () => unavailable(),
    adminResetOwnerPassword: () => unavailable(),

    guestView: (qrToken) => open(() => guestView(qrToken)),
    guestOrder: (qrToken, lines) =>
      open(() =>
        validLines(lines)
          ? guestWrite(qrToken, (tableId) => floor.order(tableId, lines))
          : { ok: false as const, reason: "invalid_order" as const },
      ),
    guestCall: (qrToken) =>
      open(() => guestWrite(qrToken, (tableId) => floor.call(tableId))),
    guestBill: (qrToken) =>
      open(() => guestWrite(qrToken, (tableId) => floor.bill(tableId))),
  };

  return { client, openFeed };
}

/** The `percentile_cont` of the backend: linear between the two nearest values, to a tenth of a second. */
function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const position = (sorted.length - 1) * p;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  const value = sorted[low]! + (sorted[high]! - sorted[low]!) * (position - low);
  return Math.round(value * 10) / 10;
}

/** The calendar date (YYYY-MM-DD) at `ms` in `timeZone`; UTC if the platform has no time zone data. */
function localDate(ms: number, timeZone: string): string {
  try {
    const p = zoneParts(ms, timeZone);
    return `${p.year}-${p.month}-${p.day}`;
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/** How far `timeZone` is ahead of UTC at `ms`; 0 if the platform has no time zone data. */
function zoneOffsetMs(ms: number, timeZone: string): number {
  try {
    const p = zoneParts(ms, timeZone);
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
  } catch {
    return 0;
  }
}

function zoneParts(ms: number, timeZone: string): Record<"year" | "month" | "day" | "hour" | "minute" | "second", string> {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(ms);
  const get = (type: string) => parts.find((x) => x.type === type)?.value ?? "0";
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}
