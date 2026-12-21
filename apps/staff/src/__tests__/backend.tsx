import type { LoginResponse, Me, Membership, Role, Table, Task } from "@servision/api-client";
import { act } from "@testing-library/react-native";
import { STAFF_ID, VENUE_ID } from "./support.tsx";

/**
 * A scripted backend for the app-level tests: a fake `fetch` that answers by method and path, and a fake
 * `WebSocket` the test drives by hand. The real client, store and providers run on top of them.
 */

export interface Request {
  method: string;
  path: string;
  /** The query string with its "?", or "". */
  search: string;
  headers: Record<string, string>;
  /** The JSON body parsed; a body that is not JSON (a CSV upload) stays the text. */
  body: unknown;
}

export interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Reject the request like a dead network. */
  network?: true;
  /** Answer only once this promise settles (a request that is in flight while the test does something else). */
  hold?: Promise<unknown>;
}

type Route = Reply | ((request: Request) => Reply);

function parseBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export class FakeBackend {
  readonly requests: Request[] = [];
  private readonly routes = new Map<string, Route>();

  /** Registers the answer for `"GET /api/me"` and the like (the path without the query). */
  on(route: string, reply: Route): this {
    this.routes.set(route, reply);
    return this;
  }

  count(route: string): number {
    return this.requests.filter((r) => `${r.method} ${r.path}` === route).length;
  }

  find(route: string): Request | undefined {
    return this.requests.find((r) => `${r.method} ${r.path}` === route);
  }

  readonly fetch = async (
    input: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ) => {
    const url = new URL(input);
    const request: Request = {
      method: init?.method ?? "GET",
      path: url.pathname,
      search: url.search,
      headers: init?.headers ?? {},
      body: init?.body ? parseBody(init.body) : undefined,
    };
    this.requests.push(request);
    const route = this.routes.get(`${request.method} ${request.path}`);
    const reply: Reply = typeof route === "function" ? route(request) : (route ?? { status: 404, body: { error: "not_found" } });
    if (reply.hold) await reply.hold;
    if (reply.network) throw new TypeError("Network request failed");
    return {
      status: reply.status,
      headers: { get: (name: string) => reply.headers?.[name] ?? null },
      json: async () => {
        if (reply.body === undefined) throw new SyntaxError("empty body");
        return reply.body;
      },
    };
  };
}

export class FakeSocket {
  static instances: FakeSocket[] = [];
  static reset(): void {
    FakeSocket.instances = [];
  }
  /** The newest socket. */
  static get last(): FakeSocket {
    const s = FakeSocket.instances.at(-1);
    if (!s) throw new Error("no socket was opened");
    return s;
  }

  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: string[] = [];
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
  }
  /** Connects and answers the auth message with `auth.ok`. */
  accept(): Promise<void> {
    return act(async () => {
      this.onopen?.();
      this.onmessage?.({ data: JSON.stringify({ type: "auth.ok", venueId: VENUE_ID }) });
    });
  }
  /** A frame from the server. */
  receive(message: object): Promise<void> {
    return act(async () => {
      this.onmessage?.({ data: JSON.stringify(message) });
    });
  }
}

export const LIRIA = { venueId: VENUE_ID, venueName: "Kafe Liria" };
export const BAR = { venueId: "00000000-0000-4000-8000-000000000002", venueName: "Bar Diellit" };

export const OWNER_ID = "00000000-0000-4000-8000-000000000103";

export function me(kind: "owner" | "staff", memberships: Membership[], user?: Partial<Me["user"] & object>): Me {
  const staff = kind === "staff";
  return {
    session: {
      kind: staff ? "staff" : "user",
      admin: false,
      venueId: staff ? (memberships[0]?.venueId ?? null) : null,
      expiresAt: "2026-11-30T12:00:00Z",
    },
    user: staff
      ? { id: STAFF_ID, displayName: "Arta", email: null, isAdmin: false, ...user }
      : { id: OWNER_ID, displayName: "Drita", email: "drita@kafeliria.test", isAdmin: false, ...user },
    memberships,
    sections: [],
  };
}

export function membership(venue: { venueId: string; venueName: string }, role: Role): Membership {
  return { ...venue, role };
}

export function login(m: Me, token = "tok-" + (m.user?.id ?? "x")): LoginResponse {
  return { token, ...m };
}

export const SALLA = "00000000-0000-4000-8000-000000000011";

export const floorTables: Table[] = [
  {
    id: "00000000-0000-4000-8000-000000000201",
    name: "T1",
    areaId: SALLA,
    area: "Salla",
    seats: 4,
    state: "free",
    since: new Date().toISOString(),
  },
];

/** The usual authenticated reads: nothing to do on the floor. */
export function quietVenue(backend: FakeBackend, tasks: Task[] = []): FakeBackend {
  return backend
    .on(`GET /api/venues/${VENUE_ID}/tables`, { status: 200, body: floorTables })
    .on(`GET /api/venues/${VENUE_ID}/tasks`, { status: 200, body: tasks });
}
