import {
  ApiError,
  createClient,
  subscribeVenue,
  type Client,
  type FetchLike,
  type SubscribeOptions,
  type Table,
} from "@servision/api-client";
import type { FeedState, FloorSnapshot, PairFailure, PairRequest, PairingState, UnpairResult } from "../shared/ipc.ts";
import { cleanPairingCode, cleanStationName } from "../shared/pairing-code.ts";
import {
  TokenStoreError,
  canEncrypt,
  deleteStationToken,
  loadStationToken,
  saveStationToken,
  type StoredPairing,
} from "./station-token.ts";
import type { SecretBox } from "./till-key.ts";

/**
 * The station's link to the backend, all in the main process: it pairs, holds the station token, follows the
 * venue feed with first-message auth and keeps the floor, and tells the renderer only what changed. The token
 * is a private field and appears in no value that leaves this class except the `Authorization` header and the
 * feed's first message. Electron-free, so it is tested under plain Node.
 */

export interface LinkOptions {
  userDataPath: string;
  apiBase: string;
  box: SecretBox;
  /** The till key's public half (SPKI PEM), or why there is none. Read at pairing time. */
  publicKey(): { ok: true; pem: string } | { ok: false; message: string };
  /** Something the renderer shows changed: the pairing or the feed (`status`, which includes the floor), or just the tables (`floor`). */
  onChange(what: "status" | "floor"): void;
  log?: (line: string) => void;
  /** Tests pass fakes; the default is the global `fetch` and `WebSocket`, which Electron's main process has (Node 24). */
  fetch?: FetchLike;
  webSocket?: SubscribeOptions["webSocket"];
  /** Reconnect timings of the feed, for tests. */
  feed?: Pick<SubscribeOptions, "minDelayMs" | "maxDelayMs" | "connectTimeoutMs" | "stableMs" | "random">;
  /** Re-list the tables this often while the full list is readable; a silently dead socket is not detected (api-client/live.ts). */
  resyncMs?: number;
  /** Bound on the best-effort logout when unpairing. Default 3 s. */
  logoutTimeoutMs?: number;
}

const REVOKED_MESSAGE = "The backend ended this station's session (revoked, expired or refused). Pair it again with a new code.";

export class BackendLink {
  readonly #options: LinkOptions;
  readonly #log: (line: string) => void;
  readonly #client: Client;
  #token: string | null = null;
  #pairing: PairingState = { state: "unpaired", notice: null };
  #feed: FeedState = "off";
  readonly #tables = new Map<string, Table>();
  #complete = false;
  /** The last attempt to list the tables was refused with 403: expected for a station session today, so it is not polled. */
  #listForbidden = false;
  #listing = false;
  #error: string | null = null;
  #stopFeed: (() => void) | null = null;
  #resync: ReturnType<typeof setInterval> | undefined;
  #generation = 0;
  #busy = false;

  /** Loads the stored token, if any, and starts the feed. Never throws: a token that cannot be read is reported in `pairing()`. */
  static async open(options: LinkOptions): Promise<BackendLink> {
    const link = new BackendLink(options);
    try {
      const stored = await loadStationToken(options.userDataPath, options.box);
      if (stored !== null) link.#adopt(stored);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      link.#log(`station token: ${message}`);
      link.#pairing = { state: "unpaired", notice: { kind: "unreadable", message } };
    }
    return link;
  }

  private constructor(options: LinkOptions) {
    this.#options = options;
    this.#log = options.log ?? (() => undefined);
    this.#client = createClient({
      baseUrl: options.apiBase,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      getToken: () => this.#token,
      onUnauthorized: () => this.#sessionEnded("a request was answered 401"),
    });
  }

  pairing(): PairingState {
    return this.#pairing;
  }

  feed(): FeedState {
    return this.#feed;
  }

  floor(): FloorSnapshot {
    const tables = [...this.#tables.values()];
    // The feed sends changes in no particular order; a full list keeps the backend's own order.
    if (!this.#complete) tables.sort((a, b) => a.area.localeCompare(b.area) || a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { tables, feed: this.#feed, complete: this.#complete, error: this.#error };
  }

  /**
   * Trades a pairing code for the station token, stores it encrypted and starts the feed. Everything that can be
   * checked without spending the code is checked first (the form, the till key, that the OS can encrypt), because
   * a code is single-use and a token that cannot be stored would be a station nobody can reach.
   */
  async pair(request: PairRequest): Promise<
    | { ok: true }
    | { ok: false; reason: PairFailure; message: string; retryAfterSeconds?: number }
  > {
    const fail = (reason: PairFailure, message: string, retryAfterSeconds?: number) =>
      ({ ok: false as const, reason, message, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) });
    if (this.#pairing.state === "paired") return fail("already_paired", "This station is already paired. Unpair it first.");
    if (this.#busy) return fail("busy", "Pairing is already in progress.");
    this.#busy = true;
    try {
      const code = cleanPairingCode(request.code);
      if (code === null) return fail("invalid_code", "A pairing code is 8 characters from 23456789 and A-Z without I, L and O.");
      const name = cleanStationName(request.name);
      if (name === null) return fail("invalid_name", "The station name is 1 to 60 characters.");
      const key = this.#options.publicKey();
      if (!key.ok) return fail("key_not_ready", key.message);
      if (!(await canEncrypt(this.#options.box))) {
        return fail("storage_unavailable", "The operating system cannot encrypt secrets (safeStorage is unavailable), so the station token could not be kept. The code was not used.");
      }

      const result = await this.#client.pairStation({ code, publicKeyPem: key.pem, name });
      if (!result.ok) {
        switch (result.reason) {
          case "network":
            // The reply may have been lost after the backend spent the code and made the station.
            return fail("network", "No answer from the backend. The code may already have been used: check the owner's stations list, or ask for a new code.");
          case "invalid_code":
          case "invalid_name":
          case "invalid_public_key":
          case "server":
            return fail(result.reason, `The backend answered: ${result.reason}`);
          case "rate_limited":
            return fail("rate_limited", "Too many attempts.", result.retryAfterSeconds);
          case "bad_request":
            return fail("server", "The backend refused the request as malformed.");
        }
      }

      const paired: StoredPairing = {
        token: result.station.token,
        stationId: result.station.stationId,
        stationName: result.station.name,
        venueId: result.station.venueId,
        publicKeyFingerprint: result.station.publicKeyFingerprint,
      };
      try {
        await saveStationToken(this.#options.userDataPath, this.#options.box, paired);
      } catch (error) {
        // The code is spent. Do not leave a live token nobody holds: end the session on the backend, best effort.
        await this.#logout(paired.token);
        const reason: PairFailure = error instanceof TokenStoreError && error.reason === "unavailable" ? "storage_unavailable" : "storage_failed";
        return fail(reason, error instanceof Error ? error.message : String(error));
      }
      this.#adopt(paired);
      this.#log(`paired as "${paired.stationName}" at venue ${paired.venueId}`);
      this.#options.onChange("status");
      return { ok: true };
    } finally {
      this.#busy = false;
    }
  }

  /**
   * Forgets the pairing: the stored token is deleted first (that is what matters), then the backend is told, if it
   * can be reached quickly (`POST /api/auth/logout` with the station token ends the session). A station that is
   * unpaired this way still shows in the owner's list until they revoke it.
   */
  async unpair(): Promise<UnpairResult> {
    const token = this.#token;
    if (this.#pairing.state !== "paired" || token === null) return { ok: true, backendNotified: false };
    try {
      deleteStationToken(this.#options.userDataPath);
    } catch (error) {
      return { ok: false, message: `The stored station token could not be deleted: ${error instanceof Error ? error.message : String(error)}` };
    }
    this.#forget({ state: "unpaired", notice: null });
    this.#log("unpaired");
    this.#options.onChange("status");
    return { ok: true, backendNotified: await this.#logout(token) };
  }

  close(): void {
    this.#stop();
  }

  /** Takes a pairing (just made, or read from disk) and follows its venue's feed. */
  #adopt(paired: StoredPairing): void {
    this.#stop();
    this.#token = paired.token;
    this.#pairing = {
      state: "paired",
      stationId: paired.stationId,
      stationName: paired.stationName,
      venueId: paired.venueId,
      publicKeyFingerprint: paired.publicKeyFingerprint,
    };
    this.#tables.clear();
    this.#complete = false;
    this.#listForbidden = false;
    this.#listing = false;
    this.#error = null;
    const generation = ++this.#generation;
    const options = this.#options;
    this.#stopFeed = subscribeVenue(
      paired.venueId,
      {
        onEvent: (event) => {
          if (generation !== this.#generation) return;
          if (event.type === "table.updated") {
            this.#tables.set(event.table.id, event.table);
            options.onChange("floor");
          }
        },
        onStatus: (status) => {
          if (generation !== this.#generation) return;
          this.#feed = status;
          if (status === "open") this.#loadTables(generation);
          options.onChange("status");
        },
      },
      {
        baseUrl: options.apiBase,
        getToken: () => this.#token,
        onUnauthorized: () => {
          if (generation === this.#generation) this.#sessionEnded("the feed said the session is over");
        },
        ...(options.webSocket === undefined ? {} : { webSocket: options.webSocket }),
        ...options.feed,
      },
    );
    this.#resync = setInterval(() => {
      // Re-list while the list is readable, and retry after a failure that was not a 403 (a 403 is not polled).
      if (this.#complete || !this.#listForbidden) this.#loadTables(generation);
    }, options.resyncMs ?? 30_000);
    this.#resync.unref();
  }

  /**
   * The snapshot the feed does not replay. A station session is refused the table list today (403), so this
   * usually leaves the floor incomplete; if the backend ever allows it, the floor becomes complete by itself.
   */
  #loadTables(generation: number): void {
    const pairing = this.#pairing;
    if (pairing.state !== "paired" || this.#listing) return;
    this.#listing = true;
    const before = new Map(this.#tables);
    this.#client.listTables(pairing.venueId).then(
      (list) => {
        if (generation !== this.#generation) return;
        this.#listing = false;
        this.#listForbidden = false;
        // A table the feed reported while the request was in flight is newer than the list; keep it.
        const newer = (id: string): Table | undefined => {
          const now = this.#tables.get(id);
          return now !== before.get(id) ? now : undefined;
        };
        const merged = new Map<string, Table>();
        for (const table of list) merged.set(table.id, newer(table.id) ?? table);
        for (const id of this.#tables.keys()) {
          const table = newer(id);
          if (table !== undefined && !merged.has(id)) merged.set(id, table);
        }
        this.#tables.clear();
        for (const [id, table] of merged) this.#tables.set(id, table);
        this.#complete = true;
        this.#error = null;
        this.#options.onChange("floor");
      },
      (cause: unknown) => {
        if (generation !== this.#generation) return;
        this.#listing = false;
        if (cause instanceof ApiError && cause.kind === "forbidden") {
          this.#listForbidden = true; // expected for a station session until the backend allows it
          return;
        }
        if (cause instanceof ApiError && cause.kind === "unauthorized") return; // onUnauthorized handles it
        this.#error = cause instanceof Error ? cause.message : "Could not load the tables";
        this.#options.onChange("floor");
      },
    );
  }

  /** The backend ended the session: delete the token and go back to the pairing screen with a notice. */
  #sessionEnded(why: string): void {
    if (this.#token === null) return;
    this.#log(`session ended (${why}); deleting the station token`);
    try {
      deleteStationToken(this.#options.userDataPath);
    } catch (error) {
      // The in-memory state is already unpaired; a token left on disk is refused again at the next start.
      this.#log(`could not delete the station token: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.#forget({ state: "unpaired", notice: { kind: "revoked", message: REVOKED_MESSAGE } });
    this.#options.onChange("status");
  }

  #forget(next: PairingState): void {
    this.#stop();
    this.#token = null;
    this.#pairing = next;
    this.#tables.clear();
    this.#complete = false;
    this.#listForbidden = false;
    this.#listing = false;
    this.#error = null;
    this.#feed = "off";
  }

  #stop(): void {
    this.#generation += 1;
    this.#stopFeed?.();
    this.#stopFeed = null;
    clearInterval(this.#resync);
    this.#resync = undefined;
  }

  /** Best-effort `POST /api/auth/logout` with `token`. True if the backend answered (an already dead session counts). */
  async #logout(token: string): Promise<boolean> {
    try {
      const client = createClient({
        baseUrl: this.#options.apiBase,
        ...(this.#options.fetch === undefined ? {} : { fetch: this.#options.fetch }),
        timeoutMs: this.#options.logoutTimeoutMs ?? 3000,
        getToken: () => token,
      });
      return (await client.logout()).ok;
    } catch {
      return false;
    }
  }
}
