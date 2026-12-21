import type { FetchLike, SocketLike, Table } from "@servision/api-client";

/** A tiny in-memory stand-in for the backend's station endpoints and venue feed, for the pairing tests. */

export const VENUE = "00000000-0000-4000-8000-0000000000b2";
export const GOOD_CODE = "K7M2QXWA";
export const TOKEN = "stationTOKEN-0123456789-abcdefghijklmnopqrstu";

export interface Sent {
  method: string;
  path: string;
  authorization: string | undefined;
  body: unknown;
}

export class FakeSocket implements SocketLike {
  onopen: ((event?: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event?: unknown) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  readonly received: unknown[] = [];
  closed = false;

  readonly url: string;
  readonly #backend: FakeBackend;

  constructor(url: string, backend: FakeBackend) {
    this.url = url;
    this.#backend = backend;
    queueMicrotask(() => this.onopen?.());
  }

  send(data: string): void {
    const message = JSON.parse(data) as { type: string; token?: string };
    this.received.push(message);
    if (message.type !== "auth") return;
    const ok = message.token === this.#backend.validToken && !this.#backend.revoked;
    if (this.#backend.authFailure !== null) {
      this.push({ type: "auth.failed", reason: this.#backend.authFailure });
      return;
    }
    this.push(ok ? { type: "auth.ok", venueId: VENUE } : { type: "auth.failed", reason: "unauthorized" });
  }

  /** The server sends a frame. */
  push(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  close(): void {
    this.closed = true;
  }
}

export class FakeBackend {
  readonly sent: Sent[] = [];
  readonly sockets: FakeSocket[] = [];
  validToken = TOKEN;
  revoked = false;
  /** Codes that pair; each works once. */
  codes = new Set([GOOD_CODE]);
  /** Answer to `GET /tables` for a station: 403 as the real backend does today, or a list. */
  tables: Table[] | "forbidden" | "unauthorized" = "forbidden";
  /** Set to make every request fail like a down network. */
  down = false;
  /** How many `GET /tables` requests still fail like a down network (`Infinity` for all). */
  tablesNetworkFailures = 0;
  /** Makes every socket answer its auth message with `auth.failed` and this reason (`timeout`, `unavailable`, ...). */
  authFailure: string | null = null;
  rateLimited = false;

  readonly fetch: FetchLike = async (url, init) => {
    const path = new URL(url).pathname;
    const headers = init?.headers ?? {};
    const body: unknown = init?.body === undefined ? undefined : JSON.parse(init.body);
    this.sent.push({ method: init?.method ?? "GET", path, authorization: headers["Authorization"], body });
    if (this.down || (path.endsWith("/tables") && this.tablesNetworkFailures > 0)) {
      if (path.endsWith("/tables")) this.tablesNetworkFailures -= 1;
      throw new TypeError("fetch failed");
    }
    const reply = (status: number, json?: unknown, extra: Record<string, string> = {}) => ({
      status,
      headers: { get: (name: string) => extra[name] ?? null },
      json: async () => {
        if (json === undefined) throw new SyntaxError("empty");
        return json;
      },
    });
    const bearer = headers["Authorization"] === `Bearer ${this.validToken}` && !this.revoked;

    if (path === "/api/stations/pair" && init?.method === "POST") {
      if (this.rateLimited) return reply(429, { error: "rate_limited" }, { "Retry-After": "30" });
      const input = body as { code: string; publicKeyPem: string; name: string };
      if (!this.codes.has(input.code)) return reply(404, { error: "invalid_code" });
      this.codes.delete(input.code);
      return reply(201, { token: this.validToken, stationId: "st-1", venueId: VENUE, name: input.name, publicKeyFingerprint: "ab".repeat(32) });
    }
    if (path === "/api/auth/logout" && init?.method === "POST") return bearer ? reply(204) : reply(401, { error: "unauthorized" });
    if (path === `/api/venues/${VENUE}/tables`) {
      if (!bearer) return reply(401, { error: "unauthorized" });
      if (this.tables === "forbidden") return reply(403, { error: "forbidden" });
      if (this.tables === "unauthorized") return reply(401, { error: "unauthorized" });
      return reply(200, this.tables);
    }
    return reply(404, { error: "not_found" });
  };

  readonly webSocket = (url: string): SocketLike => {
    const socket = new FakeSocket(url, this);
    this.sockets.push(socket);
    return socket;
  };

  /** What the pairing and the feed sent with a token, for "the token only goes where it should". */
  withAuthorization(): Sent[] {
    return this.sent.filter((s) => s.authorization !== undefined);
  }
}

export function table(id: string, state: Table["state"] = "free", area = "Salla"): Table {
  return { id, name: id.toUpperCase(), areaId: area.toLowerCase(), area, seats: 4, state, since: "2026-10-31T10:00:00Z" };
}
