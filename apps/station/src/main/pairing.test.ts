import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_API_BASE, type PairResult, type StationEvent } from "../shared/ipc.ts";
import { FakeBackend, GOOD_CODE, TOKEN, VENUE, table } from "./fake-backend-test-util.ts";
import { Station } from "./station.ts";
import { STATION_TOKEN_FILE } from "./station-token.ts";
import type { SecretBox } from "./till-key.ts";

/** A reversible "encryption" that makes plaintext on disk detectable: the bytes are reversed. */
function makeBox(state: { available: boolean; failEncrypt?: boolean } = { available: true }): SecretBox {
  return {
    isAsyncEncryptionAvailable: async () => state.available,
    encryptStringAsync: async (s) => {
      if (state.failEncrypt === true && !s.includes("PRIVATE KEY")) throw new Error("Keychain access denied");
      return Buffer.from(s, "utf8").reverse();
    },
    decryptStringAsync: async (b) => ({ shouldReEncrypt: false, result: Buffer.from(b).reverse().toString("utf8") }),
  };
}

const dirs: string[] = [];
const stations: Station[] = [];
afterEach(() => {
  while (stations.length > 0) stations.pop()!.close();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

interface Setup {
  backend: FakeBackend;
  dir: string;
  box?: SecretBox;
}

async function open(setup: Setup): Promise<{ station: Station; events: StationEvent[] }> {
  const station = await Station.open({
    userDataPath: setup.dir,
    config: { apiBase: DEFAULT_API_BASE },
    box: setup.box ?? makeBox(),
    backend: {
      fetch: setup.backend.fetch,
      webSocket: setup.backend.webSocket,
      feed: { minDelayMs: 5, maxDelayMs: 10, connectTimeoutMs: 500, stableMs: 5 },
      resyncMs: 40,
      logoutTimeoutMs: 200,
    },
  });
  stations.push(station);
  const events: StationEvent[] = [];
  station.subscribe((e) => events.push(e));
  return { station, events };
}

function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "servision-station-pair-"));
  dirs.push(dir);
  return dir;
}

/** Every file under `dir`, as bytes. */
function allFiles(dir: string): Array<{ path: string; bytes: Buffer }> {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? allFiles(path) : [{ path, bytes: readFileSync(path) }];
  });
}

const pairOk = async (station: Station, name = "Banaku"): Promise<PairResult> => station.pair({ code: GOOD_CODE, name });

describe("pairing", () => {
  it("starts unpaired with the feed off and opens no socket", async () => {
    const backend = new FakeBackend();
    const { station } = await open({ backend, dir: freshDir() });
    expect(station.status().pairing).toEqual({ state: "unpaired", notice: null });
    expect(station.status().feed).toBe("off");
    expect(backend.sockets).toHaveLength(0);
    expect(backend.sent).toHaveLength(0);
  });

  it("success: sends the till key's public key without a token, stores the token encrypted, and starts the feed with first-message auth", async () => {
    const backend = new FakeBackend();
    const dir = freshDir();
    const { station, events } = await open({ backend, dir });
    const key = station.status().key;
    if (key.state !== "ready") throw new Error("test needs a till key");

    const result = await station.pair({ code: "k7m2-qxwa", name: "  Banaku " });
    expect(result).toMatchObject({ ok: true });

    const pairRequest = backend.sent.find((s) => s.path === "/api/stations/pair")!;
    expect(pairRequest.authorization).toBeUndefined();
    expect(pairRequest.body).toEqual({ code: GOOD_CODE, publicKeyPem: key.publicKeyPem, name: "Banaku" });
    expect(key.publicKeyPem).toContain("BEGIN PUBLIC KEY");

    expect(station.status().pairing).toEqual({
      state: "paired",
      stationId: "st-1",
      stationName: "Banaku",
      venueId: VENUE,
      publicKeyFingerprint: "ab".repeat(32),
    });

    // The token file exists, is private, and nothing on disk holds the token (or the PEM of the private key) in plaintext.
    const tokenFile = join(dir, STATION_TOKEN_FILE);
    expect(existsSync(tokenFile)).toBe(true);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    for (const file of allFiles(dir)) {
      expect(file.bytes.includes(TOKEN), file.path).toBe(false);
    }
    expect(readFileSync(tokenFile).toString("latin1")).not.toContain("stationTOKEN");
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);

    // The feed: one socket, to the venue, no token in the URL, token as the first message.
    await vi.waitFor(() => expect(station.status().feed).toBe("open"));
    expect(backend.sockets).toHaveLength(1);
    const socket = backend.sockets[0]!;
    expect(socket.url).toBe(`ws://127.0.0.1:18080/ws/venues/${VENUE}`);
    expect(socket.url).not.toContain(TOKEN);
    expect(socket.received[0]).toEqual({ type: "auth", token: TOKEN });

    // Status events were pushed.
    expect(events.some((e) => e.type === "status" && e.status.pairing.state === "paired")).toBe(true);
  });

  it("a bad code: shows invalid_code, stores nothing and opens no feed", async () => {
    const backend = new FakeBackend();
    const dir = freshDir();
    const { station } = await open({ backend, dir });
    const result = await station.pair({ code: "ZZZZZZZZ", name: "Banaku" });
    expect(result).toMatchObject({ ok: false, reason: "invalid_code" });
    expect(existsSync(join(dir, STATION_TOKEN_FILE))).toBe(false);
    expect(station.status().pairing).toEqual({ state: "unpaired", notice: null });
    expect(backend.sockets).toHaveLength(0);
  });

  it("a code or name that cannot be right is refused before anything is sent (the code is not spent)", async () => {
    const backend = new FakeBackend();
    const { station } = await open({ backend, dir: freshDir() });
    expect(await station.pair({ code: "K7M2QXWO", name: "x" })).toMatchObject({ ok: false, reason: "invalid_code" });
    expect(await station.pair({ code: "K7M2QXW", name: "x" })).toMatchObject({ ok: false, reason: "invalid_code" });
    expect(await station.pair({ code: GOOD_CODE, name: "   " })).toMatchObject({ ok: false, reason: "invalid_name" });
    expect(await station.pair({ code: GOOD_CODE, name: "x".repeat(61) })).toMatchObject({ ok: false, reason: "invalid_name" });
    expect(backend.sent).toHaveLength(0);
  });

  it("reports a rate limit with its retry time, and a network failure", async () => {
    const backend = new FakeBackend();
    const { station } = await open({ backend, dir: freshDir() });
    backend.rateLimited = true;
    expect(await pairOk(station)).toMatchObject({ ok: false, reason: "rate_limited", retryAfterSeconds: 30 });
    backend.rateLimited = false;
    backend.down = true;
    const lost = await pairOk(station);
    expect(lost).toMatchObject({ ok: false, reason: "network" });
    // The reply may have been lost after the backend spent the code: say so.
    expect(lost.ok ? "" : lost.message).toMatch(/may already have been used/);
    expect(station.status().pairing.state).toBe("unpaired");
    backend.down = false;
    expect(await pairOk(station)).toMatchObject({ ok: true }); // the code was never spent
  });

  it("with no usable till key it says so and does not call the backend", async () => {
    const backend = new FakeBackend();
    const dir = freshDir();
    const { station } = await open({ backend, dir, box: makeBox({ available: false }) });
    expect(station.status().key.state).toBe("unavailable");
    const result = await pairOk(station);
    expect(result).toMatchObject({ ok: false, reason: "key_not_ready" });
    expect(backend.sent).toHaveLength(0);
    expect(readdirSync(dir).filter((f) => f.endsWith(".enc"))).toEqual([]);
  });

  it("safeStorage unavailable at pairing time: refuses to store, writes nothing, and does not spend the code", async () => {
    const backend = new FakeBackend();
    const dir = freshDir();
    const state = { available: true };
    const { station } = await open({ backend, dir, box: makeBox(state) });
    expect(station.status().key.state).toBe("ready");
    state.available = false; // e.g. the Keychain locked after the till key was made
    const result = await pairOk(station);
    expect(result).toMatchObject({ ok: false, reason: "storage_unavailable" });
    expect(backend.sent.filter((s) => s.path === "/api/stations/pair")).toHaveLength(0);
    expect(existsSync(join(dir, STATION_TOKEN_FILE))).toBe(false);
    expect(allFiles(dir).some((f) => f.bytes.includes(TOKEN))).toBe(false);
    expect(station.status().pairing.state).toBe("unpaired");
    expect(backend.codes.has(GOOD_CODE)).toBe(true);
  });

  it("encryption failing after the code was spent: nothing stored, no feed, and the new session is ended on the backend", async () => {
    const backend = new FakeBackend();
    const dir = freshDir();
    const state = { available: true, failEncrypt: false };
    const { station } = await open({ backend, dir, box: makeBox(state) });
    state.failEncrypt = true;
    const result = await pairOk(station);
    expect(result).toMatchObject({ ok: false, reason: "storage_failed" });
    expect(existsSync(join(dir, STATION_TOKEN_FILE))).toBe(false);
    expect(existsSync(join(dir, `${STATION_TOKEN_FILE}.tmp`))).toBe(false);
    expect(backend.sockets).toHaveLength(0);
    expect(station.status().pairing.state).toBe("unpaired");
    const logout = backend.sent.find((s) => s.path === "/api/auth/logout");
    expect(logout?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("a paired station refuses to pair again", async () => {
    const backend = new FakeBackend();
    const { station } = await open({ backend, dir: freshDir() });
    await pairOk(station);
    backend.codes.add("ABCDEFGH");
    expect(await station.pair({ code: "ABCDEFGH", name: "Other" })).toMatchObject({ ok: false, reason: "already_paired" });
  });
});

describe("the stored pairing", () => {
  it("survives a restart: the token is read back and the feed reconnects with it", async () => {
    const backend = new FakeBackend();
    const dir = freshDir();
    const first = await open({ backend, dir });
    await pairOk(first.station);
    first.station.close();

    const second = await open({ backend, dir });
    expect(second.station.status().pairing).toMatchObject({ state: "paired", stationName: "Banaku", venueId: VENUE });
    await vi.waitFor(() => expect(backend.sockets.length).toBe(2));
    expect(backend.sockets[1]!.received[0]).toEqual({ type: "auth", token: TOKEN });
  });

  it("an unreadable token file leaves the station unpaired with a notice, and the file alone", async () => {
    const backend = new FakeBackend();
    const dir = freshDir();
    writeFileSync(join(dir, STATION_TOKEN_FILE), "garbage that does not decrypt to JSON");
    const { station } = await open({ backend, dir });
    expect(station.status().pairing).toMatchObject({ state: "unpaired", notice: { kind: "unreadable" } });
    expect(existsSync(join(dir, STATION_TOKEN_FILE))).toBe(true);
    expect(backend.sockets).toHaveLength(0);
  });
});

describe("revocation", () => {
  async function paired(): Promise<{ backend: FakeBackend; dir: string; station: Station; events: StationEvent[] }> {
    const backend = new FakeBackend();
    const dir = freshDir();
    const { station, events } = await open({ backend, dir });
    await pairOk(station);
    await vi.waitFor(() => expect(station.status().feed).toBe("open"));
    return { backend, dir, station, events };
  }

  it("auth.ended revoked: the token is deleted and the pairing screen comes back with a notice; no reconnect", async () => {
    const { backend, dir, station, events } = await paired();
    backend.sockets[0]!.push({ type: "auth.ended", reason: "revoked" });
    await vi.waitFor(() => expect(station.status().pairing.state).toBe("unpaired"));

    expect(station.status().pairing).toMatchObject({ state: "unpaired", notice: { kind: "revoked" } });
    expect(station.status().feed).toBe("off");
    expect(station.floor()).toMatchObject({ tables: [], feed: "off" });
    expect(existsSync(join(dir, STATION_TOKEN_FILE))).toBe(false);
    expect(events.at(-1)?.type).toBe("floor");
    expect(events.some((e) => e.type === "status" && e.status.pairing.state === "unpaired")).toBe(true);

    await new Promise((r) => setTimeout(r, 60));
    expect(backend.sockets).toHaveLength(1); // the feed stopped for good

    // And after a restart it is still unpaired.
    station.close();
    const again = await open({ backend, dir });
    expect(again.station.status().pairing).toEqual({ state: "unpaired", notice: null });
  });

  it("a token the backend refuses (auth.failed unauthorized at reconnect) is revoked too", async () => {
    const { backend, dir, station } = await paired();
    backend.revoked = true; // the token now answers 401
    backend.sockets[0]!.onclose?.(); // the connection drops; the reconnect is refused
    await vi.waitFor(() => expect(station.status().pairing.state).toBe("unpaired"));
    expect(station.status().pairing).toMatchObject({ notice: { kind: "revoked" } });
    expect(existsSync(join(dir, STATION_TOKEN_FILE))).toBe(false);
  });

  it("a REST 401 revokes it as well", async () => {
    const backend = new FakeBackend();
    backend.tables = "unauthorized";
    const dir = freshDir();
    const { station } = await open({ backend, dir });
    await pairOk(station);
    // The tables request is answered 401 once the socket is open, even though the socket accepted the token.
    backend.sent.length = 0;
    await vi.waitFor(() => expect(station.status().pairing.state).toBe("unpaired"));
    expect(station.status().pairing).toMatchObject({ notice: { kind: "revoked" } });
    expect(existsSync(join(dir, STATION_TOKEN_FILE))).toBe(false);
  });

  it("starting with a stored token the backend has revoked ends on the pairing screen", async () => {
    const backend = new FakeBackend();
    const dir = freshDir();
    const first = await open({ backend, dir });
    await pairOk(first.station);
    first.station.close();
    backend.revoked = true;
    const { station } = await open({ backend, dir });
    await vi.waitFor(() => expect(station.status().pairing.state).toBe("unpaired"));
    expect(station.status().pairing).toMatchObject({ notice: { kind: "revoked" } });
    expect(existsSync(join(dir, STATION_TOKEN_FILE))).toBe(false);
  });

  it("can be paired again afterwards with a new code", async () => {
    const { backend, station } = await paired();
    backend.sockets[0]!.push({ type: "auth.ended", reason: "revoked" });
    await vi.waitFor(() => expect(station.status().pairing.state).toBe("unpaired"));
    backend.revoked = false;
    backend.codes.add("ABCDEFGH");
    expect(await station.pair({ code: "ABCDEFGH", name: "Banaku" })).toMatchObject({ ok: true });
    expect(station.status().pairing).toMatchObject({ state: "paired", stationName: "Banaku" });
    expect(station.status().pairing).toHaveProperty("state", "paired");
  });
});

describe("unpair", () => {
  it("deletes the token, stops the feed, ends the session on the backend, and shows the pairing screen without a notice", async () => {
    const backend = new FakeBackend();
    const dir = freshDir();
    const { station } = await open({ backend, dir });
    await pairOk(station);
    await vi.waitFor(() => expect(station.status().feed).toBe("open"));

    const result = await station.unpair();
    expect(result).toEqual({ ok: true, backendNotified: true });
    expect(existsSync(join(dir, STATION_TOKEN_FILE))).toBe(false);
    expect(station.status().pairing).toEqual({ state: "unpaired", notice: null });
    expect(station.status().feed).toBe("off");
    expect(backend.sent.find((s) => s.path === "/api/auth/logout")?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("still forgets the token when the backend cannot be reached", async () => {
    const backend = new FakeBackend();
    const dir = freshDir();
    const { station } = await open({ backend, dir });
    await pairOk(station);
    backend.down = true;
    expect(await station.unpair()).toEqual({ ok: true, backendNotified: false });
    expect(existsSync(join(dir, STATION_TOKEN_FILE))).toBe(false);
    expect(station.status().pairing.state).toBe("unpaired");
  });

  it("unpairing an unpaired station is a no-op", async () => {
    const { station } = await open({ backend: new FakeBackend(), dir: freshDir() });
    expect(await station.unpair()).toEqual({ ok: true, backendNotified: false });
  });
});

describe("the floor", () => {
  it("is built from the feed's table.updated events when the backend gives a station no table list (403)", async () => {
    const backend = new FakeBackend();
    const { station, events } = await open({ backend, dir: freshDir() });
    await pairOk(station);
    await vi.waitFor(() => expect(station.status().feed).toBe("open"));
    await vi.waitFor(() => expect(backend.sent.some((s) => s.path.endsWith("/tables"))).toBe(true));

    const socket = backend.sockets[0]!;
    socket.push({ type: "table.updated", table: table("t2", "seated") });
    socket.push({ type: "table.updated", table: table("t1", "ordered") });
    socket.push({ type: "table.updated", table: table("t2", "bill_requested") });
    socket.push({ type: "task.upserted", task: { id: "x" } }); // not a floor event
    const floor = station.floor();
    expect(floor.complete).toBe(false);
    expect(floor.error).toBeNull(); // a 403 on the list is expected, not an error to show
    expect(floor.tables.map((t) => [t.id, t.state])).toEqual([["t1", "ordered"], ["t2", "bill_requested"]]);
    expect(events.filter((e) => e.type === "floor")).not.toHaveLength(0);
  });

  it("becomes complete by itself if the backend ever lets the station read the list, and keeps newer feed updates", async () => {
    const backend = new FakeBackend();
    backend.tables = [table("t1"), table("t2"), table("t3")];
    const { station } = await open({ backend, dir: freshDir() });
    await pairOk(station);
    await vi.waitFor(() => expect(station.floor().complete).toBe(true));
    expect(station.floor().tables.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);

    backend.sockets[0]!.push({ type: "table.updated", table: table("t2", "ordered") });
    expect(station.floor().tables.find((t) => t.id === "t2")?.state).toBe("ordered");
    // The next re-list (resyncMs) replaces it with the backend's current answer.
    backend.tables = [table("t1"), table("t2", "free")];
    await vi.waitFor(() => expect(station.floor().tables.map((t) => t.id)).toEqual(["t1", "t2"]));
  });
});

describe("the table list", () => {
  const tablesRequests = (backend: FakeBackend): number => backend.sent.filter((s) => s.path.endsWith("/tables")).length;

  it("a list that fails once (network) is retried by the resync and the floor completes without a reconnect", async () => {
    const backend = new FakeBackend();
    backend.tables = [table("t1"), table("t2")];
    backend.tablesNetworkFailures = 1;
    const { station, events } = await open({ backend, dir: freshDir() });
    await pairOk(station);
    await vi.waitFor(() => expect(station.floor().complete).toBe(true), { timeout: 2000 });
    // The first list failed (the error was pushed to the renderer) and a later one filled the floor.
    expect(events.some((e) => e.type === "floor" && e.floor.error !== null && !e.floor.complete)).toBe(true);
    expect(backend.tablesNetworkFailures).toBe(0);
    expect(station.floor().error).toBeNull();
    expect(station.floor().tables.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(backend.sockets).toHaveLength(1);
  });

  it("a 403 is not polled", async () => {
    const backend = new FakeBackend(); // tables: "forbidden"
    const { station } = await open({ backend, dir: freshDir() });
    await pairOk(station);
    await vi.waitFor(() => expect(tablesRequests(backend)).toBe(1));
    await new Promise((r) => setTimeout(r, 200)); // five resync intervals
    expect(tablesRequests(backend)).toBe(1);
    expect(station.floor().complete).toBe(false);
  });
});

describe("a station keeps its token through anything that is not the session ending", () => {
  async function pairedOpen(backend: FakeBackend): Promise<{ station: Station; tokenFile: string }> {
    const dir = freshDir();
    const { station } = await open({ backend, dir });
    await pairOk(station);
    await vi.waitFor(() => expect(station.status().feed).toBe("open"));
    return { station, tokenFile: join(dir, STATION_TOKEN_FILE) };
  }
  const stillPaired = (station: Station, tokenFile: string): void => {
    expect(station.status().pairing).toMatchObject({ state: "paired", stationName: "Banaku" });
    expect(existsSync(tokenFile)).toBe(true);
  };

  it("a dropped socket reconnects with the same token", async () => {
    const backend = new FakeBackend();
    const { station, tokenFile } = await pairedOpen(backend);
    backend.sockets[0]!.onclose?.();
    await vi.waitFor(() => expect(backend.sockets.length).toBeGreaterThan(1));
    await vi.waitFor(() => expect(station.status().feed).toBe("open"));
    expect(backend.sockets[1]!.received[0]).toEqual({ type: "auth", token: TOKEN });
    stillPaired(station, tokenFile);
  });

  it.each(["timeout", "unavailable", "invalid_message"])("auth.failed %s is retried, not treated as a revoked token", async (reason) => {
    const backend = new FakeBackend();
    const { station, tokenFile } = await pairedOpen(backend);
    backend.authFailure = reason;
    backend.sockets[0]!.onclose?.();
    await vi.waitFor(() => expect(backend.sockets.length).toBeGreaterThanOrEqual(3), { timeout: 2000 }); // it keeps trying
    expect(station.status().pairing.state).toBe("paired");
    stillPaired(station, tokenFile);
    backend.authFailure = null; // the backend recovers
    await vi.waitFor(() => expect(station.status().feed).toBe("open"), { timeout: 2000 });
    stillPaired(station, tokenFile);
  });

  it("a network failure on the table list keeps the pairing and shows the error", async () => {
    const backend = new FakeBackend();
    backend.tables = [table("t1")];
    backend.tablesNetworkFailures = Infinity;
    const dir = freshDir();
    const { station } = await open({ backend, dir });
    await pairOk(station);
    await vi.waitFor(() => expect(station.floor().error).not.toBeNull());
    await new Promise((r) => setTimeout(r, 120)); // several failed resyncs
    expect(station.floor().error).not.toBeNull();
    stillPaired(station, join(dir, STATION_TOKEN_FILE));
    expect(station.status().feed).toBe("open");
  });

  it("losing the network entirely keeps the pairing", async () => {
    const backend = new FakeBackend();
    const { station, tokenFile } = await pairedOpen(backend);
    backend.down = true;
    backend.sockets[0]!.onclose?.();
    await new Promise((r) => setTimeout(r, 120));
    stillPaired(station, tokenFile);
  });
});

describe("what the renderer can see", () => {
  it("never receives the token: not in the status, the floor, the pairing result, any pushed event or the log", async () => {
    const backend = new FakeBackend();
    backend.tables = [table("t1")];
    const dir = freshDir();
    const log: string[] = [];
    const station = await Station.open({
      userDataPath: dir,
      config: { apiBase: DEFAULT_API_BASE },
      box: makeBox(),
      log: (line) => log.push(line),
      backend: { fetch: backend.fetch, webSocket: backend.webSocket, feed: { minDelayMs: 5, maxDelayMs: 10, stableMs: 5 } },
    });
    stations.push(station);
    const events: StationEvent[] = [];
    station.subscribe((e) => events.push(e));

    const result = await pairOk(station);
    await vi.waitFor(() => expect(station.status().feed).toBe("open"));
    backend.sockets[0]!.push({ type: "table.updated", table: table("t9", "ordered") });
    backend.sockets[0]!.push({ type: "auth.ended", reason: "revoked" });
    await vi.waitFor(() => expect(station.status().pairing.state).toBe("unpaired"));

    const everything = JSON.stringify({ result, status: station.status(), floor: station.floor(), events, log });
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain("stationTOKEN");
    expect(everything.toLowerCase()).not.toContain("bearer");
    expect(everything).not.toContain("PRIVATE KEY");
    expect(events.length).toBeGreaterThan(3);
  });

  it("the paired state carries exactly the facts for display, and no token field", async () => {
    const backend = new FakeBackend();
    const { station } = await open({ backend, dir: freshDir() });
    await pairOk(station);
    const pairing = station.status().pairing;
    expect(Object.keys(pairing).sort()).toEqual(["publicKeyFingerprint", "state", "stationId", "stationName", "venueId"]);
  });

  it("the token goes only in the Authorization header of backend calls and in the feed's first message", async () => {
    const backend = new FakeBackend();
    backend.tables = [table("t1")];
    const { station } = await open({ backend, dir: freshDir() });
    await pairOk(station);
    await vi.waitFor(() => expect(station.floor().complete).toBe(true));
    for (const sent of backend.sent) {
      expect(JSON.stringify(sent.body ?? null)).not.toContain(TOKEN);
      expect(sent.path).not.toContain(TOKEN);
    }
    expect(backend.withAuthorization().every((s) => s.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });
});
