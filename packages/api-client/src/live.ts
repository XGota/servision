import type { Table, Task } from "./types.ts";

/**
 * The venue WebSocket feed (backend/README.md "WebSocket"). Text frames are JSON. The first client message is
 * `{"type":"auth","token":…}`; the server answers `auth.ok` and then sends events, or `auth.failed` or `auth.ended`
 * and closes.
 */

export const TASK_REMOVED_REASONS = ["accepted", "done", "cancelled"] as const;
export type TaskRemovedReason = (typeof TASK_REMOVED_REASONS)[number];

export type VenueEvent =
  | { type: "task.upserted"; task: Task }
  | { type: "task.removed"; id: string; reason: TaskRemovedReason }
  | { type: "table.updated"; table: Table };

/**
 * "Reload this" signals for what a station (or any client) reads down: the menu changed, or the venue's config.
 * They carry no data; refetch `getMenu` or `getVenueConfig`. Kept apart from `VenueEvent` so existing exhaustive
 * handlers are unaffected; handle them with `VenueHandlers.onDataChanged`.
 */
export type DataChangedEvent = { type: "menu.changed" } | { type: "config.changed" };

export type ConnectionStatus = "connecting" | "open" | "closed";

export const AUTH_ENDED_REASONS = ["logout", "expired", "revoked"] as const;
export type AuthEndedReason = (typeof AUTH_ENDED_REASONS)[number];

/** Control frames of the first-message handshake (and the end of a session). */
export type ControlMessage =
  | { type: "auth.ok" }
  | { type: "auth.failed"; reason: string }
  | { type: "auth.ended"; reason: AuthEndedReason | string };

/** The subset of `WebSocket` the subscription uses, so tests can pass a fake. */
export interface SocketLike {
  onopen: ((event?: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event?: unknown) => void) | null;
  onerror: ((event?: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface VenueHandlers {
  onEvent(event: VenueEvent): void;
  /** `menu.changed` and `config.changed` frames. Optional: without it they are ignored. */
  onDataChanged?(event: DataChangedEvent): void;
  /**
   * Called when the status changes: "connecting" while a socket is being opened, "open" once it is,
   * "closed" after it failed or closed (a reconnect is then scheduled, unless the session is over).
   * Never called after unsubscribe. "open" means the server accepted the token (`auth.ok`).
   * A new connection only receives new messages, so reload the data on every "open".
   */
  onStatus?(status: ConnectionStatus): void;
}

export interface SubscribeOptions {
  /** The REST base URL; `http(s)://` becomes `ws(s)://`. */
  baseUrl: string;
  /**
   * The bearer token, read on every (re)connect and sent as the first message. Without one the feed
   * cannot authenticate: it reports `onUnauthorized` and stops.
   */
  getToken?: () => string | null;
  /**
   * The session is over for this feed: the server said `auth.failed` (`unauthorized`) or `auth.ended`
   * (`logout`, `expired`, `revoked`), or there is no token. The feed stops; it is not called when the
   * token has changed since the socket was opened, or after unsubscribe.
   */
  onUnauthorized?: () => void;
  /** Defaults to the global `WebSocket` (also present in React Native). */
  webSocket?: (url: string) => SocketLike;
  /** First reconnect delay; doubles per failed attempt up to `maxDelayMs`. Default 1 s. */
  minDelayMs?: number;
  /** Upper bound of the reconnect delay, jitter included. Default 30 s. */
  maxDelayMs?: number;
  /** A socket that has not been accepted (`auth.ok`) after this long is abandoned and retried. Default 10 s. */
  connectTimeoutMs?: number;
  /** A connection must stay open this long before the backoff restarts from `minDelayMs`. Default 5 s. */
  stableMs?: number;
  /** Jitter source in [0, 1); defaults to `Math.random`. */
  random?: () => number;
}

export function venueSocketUrl(baseUrl: string, venueId: string): string {
  return `${baseUrl.replace(/\/+$/, "").replace(/^http/, "ws")}/ws/venues/${encodeURIComponent(venueId)}`;
}

function parseJson(data: unknown): Record<string, unknown> | null {
  if (typeof data !== "string") return null;
  try {
    const value: unknown = JSON.parse(data);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** Parses an `auth.ok`, `auth.failed` or `auth.ended` frame; anything else gives `null`. */
export function parseControlMessage(data: unknown): ControlMessage | null {
  const value = parseJson(data);
  if (!value) return null;
  switch (value.type) {
    case "auth.ok":
      return { type: "auth.ok" };
    case "auth.failed":
    case "auth.ended":
      return { type: value.type, reason: typeof value.reason === "string" ? value.reason : "" };
    default:
      return null;
  }
}

/** Parses one text frame. Unknown types, malformed JSON and malformed payloads give `null`. */
export function parseVenueEvent(data: unknown): VenueEvent | null {
  const value = parseJson(data);
  if (!value) return null;
  switch (value.type) {
    case "task.upserted":
      return isRecord(value.task) && typeof value.task.id === "string"
        ? { type: "task.upserted", task: value.task as unknown as Task }
        : null;
    case "task.removed": {
      const reason = TASK_REMOVED_REASONS.find((r) => r === value.reason);
      return typeof value.id === "string" && reason ? { type: "task.removed", id: value.id, reason } : null;
    }
    case "table.updated":
      return isRecord(value.table) && typeof value.table.id === "string"
        ? { type: "table.updated", table: value.table as unknown as Table }
        : null;
    default:
      return null;
  }
}

/** Parses a `menu.changed` or `config.changed` frame; anything else gives `null`. */
export function parseDataChangedEvent(data: unknown): DataChangedEvent | null {
  const value = parseJson(data);
  if (!value) return null;
  return value.type === "menu.changed" || value.type === "config.changed" ? { type: value.type } : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Follows one venue's feed and reconnects with exponential backoff and jitter. Returns the unsubscribe
 * function. On every connection the token goes out as the first message and the feed is "open" only once the
 * server answers `auth.ok`. The socket gives no replay, so the caller reloads its data when the status becomes
 * "open". Dead connections that never report a close are not detected here (server pings are invisible to
 * JavaScript); the caller resyncs periodically.
 *
 * A session that is over ends the feed for good (`onUnauthorized`): `auth.failed` with `unauthorized` and any
 * `auth.ended`. Other failures (`timeout`, `invalid_message`, a dropped connection) retry with backoff.
 */
export function subscribeVenue(venueId: string, handlers: VenueHandlers, options: SubscribeOptions): () => void {
  const url = venueSocketUrl(options.baseUrl, venueId);
  const open = options.webSocket ?? defaultSocket;
  const minDelay = options.minDelayMs ?? 1000;
  const maxDelay = options.maxDelayMs ?? 30_000;
  const connectTimeout = options.connectTimeoutMs ?? 10_000;
  const stableMs = options.stableMs ?? 5000;
  const random = options.random ?? Math.random;

  let stopped = false;
  let socket: SocketLike | null = null;
  let status: ConnectionStatus | null = null;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let stableTimer: ReturnType<typeof setTimeout> | undefined;

  function setStatus(next: ConnectionStatus): void {
    if (stopped || next === status) return;
    status = next;
    handlers.onStatus?.(next);
  }

  function release(s: SocketLike): void {
    s.onopen = s.onmessage = s.onclose = s.onerror = null;
    try {
      s.close();
    } catch {
      // Already closed.
    }
  }

  function fail(s: SocketLike): void {
    if (socket !== s) return;
    socket = null;
    clearTimeout(connectTimer);
    clearTimeout(stableTimer);
    release(s);
    scheduleReconnect();
  }

  /** The session is over: stop for good and tell the app, unless the token has already been replaced. */
  function end(s: SocketLike, token: string): void {
    if (socket !== s) return;
    socket = null;
    clearTimeout(connectTimer);
    clearTimeout(stableTimer);
    release(s);
    setStatus("closed");
    if (stopped) return; // unsubscribed from inside the callback
    stopped = true;
    if (options.getToken?.() === token) options.onUnauthorized?.();
  }

  function scheduleReconnect(): void {
    if (stopped) return;
    setStatus("closed");
    if (stopped) return; // unsubscribed from inside the callback
    const base = Math.min(maxDelay, minDelay * 2 ** attempt);
    attempt += 1;
    retryTimer = setTimeout(connect, Math.min(maxDelay, base * (1 + 0.25 * random())));
  }

  function connect(): void {
    retryTimer = undefined;
    setStatus("connecting");
    if (stopped) return;
    const token = options.getToken?.() ?? null;
    if (token === null) {
      // Nothing to authenticate with: the app has no session (anymore).
      setStatus("closed");
      if (stopped) return;
      stopped = true;
      options.onUnauthorized?.();
      return;
    }
    let s: SocketLike;
    try {
      s = open(url);
    } catch {
      scheduleReconnect();
      return;
    }
    socket = s;
    let accepted = false;
    connectTimer = setTimeout(() => fail(s), connectTimeout);
    s.onopen = () => {
      if (socket !== s) return;
      try {
        s.send(JSON.stringify({ type: "auth", token }));
      } catch {
        fail(s);
      }
    };
    s.onmessage = (event) => {
      if (socket !== s) return;
      if (!accepted) {
        const control = parseControlMessage(event.data);
        if (control?.type === "auth.ok") {
          accepted = true;
          clearTimeout(connectTimer);
          // Only a connection that holds resets the backoff, so a peer that accepts and then closes
          // is not retried (and the app's data reloaded) every second.
          stableTimer = setTimeout(() => {
            attempt = 0;
          }, stableMs);
          setStatus("open");
        } else if (control?.type === "auth.failed") {
          if (control.reason === "unauthorized") end(s, token);
          else fail(s);
        } else if (control?.type === "auth.ended") {
          end(s, token);
        }
        // Nothing else is delivered before auth.ok.
        return;
      }
      const control = parseControlMessage(event.data);
      if (control?.type === "auth.ended") {
        end(s, token);
        return;
      }
      const parsed = parseVenueEvent(event.data);
      if (parsed) {
        handlers.onEvent(parsed);
        return;
      }
      const changed = parseDataChangedEvent(event.data);
      if (changed) handlers.onDataChanged?.(changed);
    };
    s.onerror = () => fail(s);
    s.onclose = () => fail(s);
  }

  connect();

  return () => {
    stopped = true;
    clearTimeout(retryTimer);
    clearTimeout(connectTimer);
    clearTimeout(stableTimer);
    if (socket) release(socket);
    socket = null;
  };
}

function defaultSocket(url: string): SocketLike {
  return new globalThis.WebSocket(url) as unknown as SocketLike;
}
