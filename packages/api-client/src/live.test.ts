import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseControlMessage,
  parseVenueEvent,
  subscribeVenue,
  venueSocketUrl,
  type ConnectionStatus,
  type SocketLike,
  type Table,
  type Task,
  type VenueEvent,
} from "./index.ts";

const VENUE = "00000000-0000-4000-8000-000000000001";

const task: Task = {
  id: "00000000-0000-4000-8000-000000000501",
  venueId: VENUE,
  tableId: "00000000-0000-4000-8000-000000000203",
  tableName: "T3",
  type: "call",
  priority: "high",
  status: "open",
  escalationLevel: 0,
  createdAt: "2026-10-31T09:14:15.805175Z",
  acceptedBy: null,
  acceptedAt: null,
  doneAt: null,
  doneBy: null,
};

const table: Table = {
  id: "00000000-0000-4000-8000-000000000203",
  name: "T3",
  areaId: "a",
  area: "Salla",
  seats: 4,
  state: "attended",
  since: "2026-10-31T09:14:15Z",
};

class FakeSocket implements SocketLike {
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  closed = false;
  /** What the client sent. */
  readonly sent: string[] = [];
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  close() {
    this.closed = true;
  }
  send(data: string) {
    this.sent.push(data);
  }
  /** The transport connects; the client's auth message goes out. */
  open() {
    this.onopen?.();
  }
  /** The server accepts the token. */
  authenticate() {
    this.receive(JSON.stringify({ type: "auth.ok", venueId: VENUE }));
  }
  /** Connects and authenticates: what a healthy connection does. */
  ready() {
    this.open();
    this.authenticate();
  }
  /** A frame from the server. */
  receive(data: unknown) {
    this.onmessage?.({ data });
  }
}

const TOKEN = "tok-43-chars-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function setup(options: { random?: () => number; token?: string | null } = {}) {
  let token = options.token === undefined ? TOKEN : options.token;
  const unauthorized: (string | null)[] = [];
  const sockets: FakeSocket[] = [];
  const events: VenueEvent[] = [];
  const statuses: ConnectionStatus[] = [];
  const unsubscribe = subscribeVenue(
    VENUE,
    { onEvent: (e) => events.push(e), onStatus: (s) => statuses.push(s) },
    {
      baseUrl: "http://127.0.0.1:18080/",
      getToken: () => token,
      onUnauthorized: () => unauthorized.push(token),
      webSocket: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      random: options.random ?? (() => 0),
    },
  );
  return {
    sockets,
    events,
    statuses,
    unsubscribe,
    unauthorized,
    /** The app replaces the token (another sign-in). */
    setToken: (next: string | null) => {
      token = next;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("venueSocketUrl", () => {
  it("derives ws from http and wss from https", () => {
    expect(venueSocketUrl("http://127.0.0.1:18080/", VENUE)).toBe(`ws://127.0.0.1:18080/ws/venues/${VENUE}`);
    expect(venueSocketUrl("https://api.example.com", VENUE)).toBe(`wss://api.example.com/ws/venues/${VENUE}`);
  });
});

describe("parseVenueEvent", () => {
  it("parses the three event types", () => {
    expect(parseVenueEvent(JSON.stringify({ type: "task.upserted", task }))).toEqual({ type: "task.upserted", task });
    expect(parseVenueEvent(JSON.stringify({ type: "task.removed", id: task.id, reason: "done" }))).toEqual({
      type: "task.removed",
      id: task.id,
      reason: "done",
    });
    expect(parseVenueEvent(JSON.stringify({ type: "table.updated", table }))).toEqual({ type: "table.updated", table });
  });

  it.each([
    ["malformed JSON", "{nope"],
    ["a binary frame", new ArrayBuffer(2)],
    ["not an object", "42"],
    ["an unknown type", JSON.stringify({ type: "venue.renamed", name: "x" })],
    ["an upsert without a task", JSON.stringify({ type: "task.upserted" })],
    ["a removal with an unknown reason", JSON.stringify({ type: "task.removed", id: "x", reason: "teleported" })],
    ["a removal without an id", JSON.stringify({ type: "task.removed", reason: "done" })],
    ["a table update without a table", JSON.stringify({ type: "table.updated", table: 3 })],
  ])("ignores %s", (_name, data) => {
    expect(parseVenueEvent(data)).toBeNull();
  });
});

describe("subscribeVenue", () => {
  it("connects to the venue URL and reports connecting, then open once the server accepts the token", () => {
    const { sockets, statuses } = setup();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe(`ws://127.0.0.1:18080/ws/venues/${VENUE}`);
    expect(statuses).toEqual(["connecting"]);
    sockets[0]?.open();
    expect(statuses).toEqual(["connecting"]);
    sockets[0]?.authenticate();
    expect(statuses).toEqual(["connecting", "open"]);
  });

  it("delivers parsed events and skips unknown or malformed frames", () => {
    const { sockets, events } = setup();
    const s = sockets[0]!;
    s.ready();
    s.receive(JSON.stringify({ type: "task.upserted", task }));
    s.receive("garbage");
    s.receive(JSON.stringify({ type: "who.knows" }));
    s.receive(JSON.stringify({ type: "task.removed", id: task.id, reason: "accepted" }));
    expect(events).toEqual([
      { type: "task.upserted", task },
      { type: "task.removed", id: task.id, reason: "accepted" },
    ]);
  });

  it("reconnects with backoff after a close, and reports closed in between", () => {
    const { sockets, statuses } = setup();
    sockets[0]!.ready();
    sockets[0]!.onclose?.();
    expect(statuses).toEqual(["connecting", "open", "closed"]);
    expect(sockets[0]!.closed).toBe(true);

    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    expect(statuses.at(-1)).toBe("connecting");
    sockets[1]!.ready();
    expect(statuses.at(-1)).toBe("open");
  });

  it("doubles the delay per failed attempt up to the cap, and resets after an open", () => {
    const { sockets } = setup();
    const delays = [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000];
    delays.forEach((delay, i) => {
      sockets[i]!.onerror?.();
      vi.advanceTimersByTime(delay - 1);
      expect(sockets).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(i + 2);
    });
    const last = sockets.length - 1;
    sockets[last]!.ready();
    vi.advanceTimersByTime(5000); // it held for 5 s, so the backoff starts over
    sockets[last]!.onclose?.();
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(last + 2);
  });

  it("keeps backing off against a peer that accepts and closes at once", () => {
    const { sockets } = setup();
    for (const delay of [1000, 2000, 4000]) {
      const i = sockets.length - 1;
      sockets[i]!.ready();
      vi.advanceTimersByTime(4999); // closed before the 5 s are up
      sockets[i]!.onclose?.();
      vi.advanceTimersByTime(delay - 1);
      expect(sockets).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(i + 2);
    }
  });

  it("adds jitter but never goes past the cap", () => {
    const { sockets } = setup({ random: () => 0.999 });
    sockets[0]!.onclose?.();
    vi.advanceTimersByTime(1248);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    // Attempts 1..5 wait 2, 4, 8, 16 and 30 s (jitter included, capped); later ones stay at 30 s.
    for (const [i, delay] of [2499, 4999, 9998, 19_996, 30_000, 30_000].entries()) {
      sockets[i + 1]!.onclose?.();
      vi.advanceTimersByTime(delay - 1);
      expect(sockets).toHaveLength(i + 2);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(i + 3);
    }
  });

  it("treats an error followed by a close as one failure", () => {
    const { sockets, statuses } = setup();
    sockets[0]!.ready();
    sockets[0]!.onerror?.();
    sockets[0]!.onclose?.();
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
    expect(statuses.filter((s) => s === "closed")).toHaveLength(1);
  });

  it("abandons a socket that never opens", () => {
    const { sockets, statuses } = setup();
    vi.advanceTimersByTime(10_000);
    expect(sockets[0]!.closed).toBe(true);
    expect(statuses).toEqual(["connecting", "closed"]);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
  });

  it("retries when the socket constructor throws", () => {
    let calls = 0;
    const statuses: ConnectionStatus[] = [];
    const unsubscribe = subscribeVenue(
      VENUE,
      { onEvent: () => {}, onStatus: (s) => statuses.push(s) },
      {
        baseUrl: "http://h",
        getToken: () => TOKEN,
        random: () => 0,
        webSocket: () => {
          calls += 1;
          throw new Error("bad url");
        },
      },
    );
    expect(statuses).toEqual(["connecting", "closed"]);
    vi.advanceTimersByTime(1000);
    expect(calls).toBe(2);
    unsubscribe();
  });

  it("stops everything on unsubscribe: closes the socket, no reconnect, no late callbacks", () => {
    const { sockets, events, statuses, unsubscribe } = setup();
    const s = sockets[0]!;
    s.ready();
    unsubscribe();
    expect(s.closed).toBe(true);
    s.receive(JSON.stringify({ type: "task.upserted", task }));
    s.onclose?.();
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    expect(events).toEqual([]);
    expect(statuses).toEqual(["connecting", "open"]);
  });

  it("cancels a pending reconnect on unsubscribe", () => {
    const { sockets, unsubscribe } = setup();
    sockets[0]!.onclose?.();
    unsubscribe();
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("creates no socket or timer when unsubscribing from inside onStatus", () => {
    for (const trigger of ["connecting", "closed"] as const) {
      const sockets: FakeSocket[] = [];
      let unsubscribe: () => void = () => {};
      const statuses: ConnectionStatus[] = [];
      unsubscribe = subscribeVenue(
        VENUE,
        {
          onEvent: () => {},
          onStatus: (status) => {
            statuses.push(status);
            // The first "connecting" fires before subscribeVenue returns, so use the reconnect's.
            const nth = trigger === "connecting" ? 2 : 1;
            if (status === trigger && statuses.filter((x) => x === trigger).length === nth) unsubscribe();
          },
        },
        {
          baseUrl: "http://h",
          getToken: () => TOKEN,
          random: () => 0,
          webSocket: (url) => {
            const s = new FakeSocket(url);
            sockets.push(s);
            return s;
          },
        },
      );
      sockets[0]!.onclose?.();
      vi.advanceTimersByTime(120_000);
      expect(sockets).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(statuses).toEqual(trigger === "connecting" ? ["connecting", "closed", "connecting"] : ["connecting", "closed"]);
    }
  });
});

describe("subscribeVenue authentication", () => {
  it("sends the token as the first message and never puts it in the URL", () => {
    const { sockets } = setup();
    expect(sockets[0]!.sent).toEqual([]);
    sockets[0]!.open();
    expect(sockets[0]!.sent).toEqual([JSON.stringify({ type: "auth", token: TOKEN })]);
    expect(sockets[0]!.url).not.toContain(TOKEN);
  });

  it("delivers nothing before auth.ok", () => {
    const { sockets, events } = setup();
    sockets[0]!.open();
    sockets[0]!.receive(JSON.stringify({ type: "task.upserted", task }));
    expect(events).toEqual([]);
    sockets[0]!.authenticate();
    sockets[0]!.receive(JSON.stringify({ type: "task.upserted", task }));
    expect(events).toEqual([{ type: "task.upserted", task }]);
  });

  it("reads the token again on every reconnect", () => {
    const { sockets, setToken } = setup();
    sockets[0]!.ready();
    setToken("second-token");
    sockets[0]!.onclose?.();
    vi.advanceTimersByTime(1000);
    sockets[1]!.open();
    expect(sockets[1]!.sent).toEqual([JSON.stringify({ type: "auth", token: "second-token" })]);
  });

  it("does not count a connection as open while the token is unanswered, and abandons it after the timeout", () => {
    const { sockets, statuses } = setup();
    sockets[0]!.open();
    vi.advanceTimersByTime(10_000);
    expect(sockets[0]!.closed).toBe(true);
    expect(statuses).toEqual(["connecting", "closed"]);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
  });

  it("treats auth.failed unauthorized as terminal: no reconnect, onUnauthorized once", () => {
    const { sockets, statuses, unauthorized } = setup();
    sockets[0]!.open();
    sockets[0]!.receive(JSON.stringify({ type: "auth.failed", reason: "unauthorized" }));
    sockets[0]!.onclose?.();
    vi.advanceTimersByTime(120_000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closed).toBe(true);
    expect(statuses).toEqual(["connecting", "closed"]);
    expect(unauthorized).toEqual([TOKEN]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["timeout", "invalid_message", "something_new"])("retries with backoff after auth.failed %s", (reason) => {
    const { sockets, statuses, unauthorized } = setup();
    sockets[0]!.open();
    sockets[0]!.receive(JSON.stringify({ type: "auth.failed", reason }));
    expect(statuses).toEqual(["connecting", "closed"]);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
    expect(unauthorized).toEqual([]);
  });

  it.each(["logout", "expired", "revoked"])("treats auth.ended %s on an open feed as terminal", (reason) => {
    const { sockets, statuses, unauthorized } = setup();
    sockets[0]!.ready();
    sockets[0]!.receive(JSON.stringify({ type: "auth.ended", reason }));
    sockets[0]!.onclose?.();
    vi.advanceTimersByTime(120_000);
    expect(sockets).toHaveLength(1);
    expect(statuses).toEqual(["connecting", "open", "closed"]);
    expect(unauthorized).toEqual([TOKEN]);
  });

  it("does not report onUnauthorized when the token was replaced meanwhile", () => {
    const { sockets, unauthorized, setToken } = setup();
    sockets[0]!.ready();
    setToken("new-session");
    sockets[0]!.receive(JSON.stringify({ type: "auth.ended", reason: "logout" }));
    expect(unauthorized).toEqual([]);
    vi.advanceTimersByTime(120_000);
    expect(sockets).toHaveLength(1);
  });

  it("stops at once without a token and tells the app", () => {
    const { sockets, statuses, unauthorized } = setup({ token: null });
    expect(sockets).toHaveLength(0);
    expect(statuses).toEqual(["connecting", "closed"]);
    expect(unauthorized).toEqual([null]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is silent after unsubscribe, even if the server then ends the session", () => {
    const { sockets, unauthorized, unsubscribe } = setup();
    sockets[0]!.ready();
    const onmessage = sockets[0]!.onmessage;
    unsubscribe();
    onmessage?.({ data: JSON.stringify({ type: "auth.ended", reason: "logout" }) });
    expect(unauthorized).toEqual([]);
  });

  it("keeps the handshake out of the event stream", () => {
    const { sockets, events } = setup();
    sockets[0]!.ready();
    expect(events).toEqual([]);
    expect(parseControlMessage(JSON.stringify({ type: "auth.ok", venueId: VENUE }))).toEqual({ type: "auth.ok" });
    expect(parseControlMessage(JSON.stringify({ type: "auth.ended", reason: "revoked" }))).toEqual({
      type: "auth.ended",
      reason: "revoked",
    });
    expect(parseControlMessage("nope")).toBeNull();
    expect(parseControlMessage(JSON.stringify({ type: "task.upserted", task }))).toBeNull();
  });
});
