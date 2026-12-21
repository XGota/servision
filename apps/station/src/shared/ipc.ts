import type { Table } from "@servision/api-client";

export { PAIRING_CODE_ALPHABET, PAIRING_CODE_LENGTH, STATION_NAME_MAX } from "./pairing-code.ts";

/**
 * The contract between the main process, the preload script and the renderer. Types and
 * constants only (no imports from the fiscal package or Node), so the renderer can import it.
 *
 * Nothing here carries the station token: it lives in the main process and never crosses this boundary.
 */

/** Where the backend runs on the dev machine (port 8080 is taken by other projects). */
export const DEFAULT_API_BASE = "http://127.0.0.1:18080";

export const IPC_CHANNELS = {
  status: "station:status",
  floor: "station:floor",
  pair: "station:pair",
  unpair: "station:unpair",
  printTestReceipt: "station:print-test-receipt",
  /** Main to renderer: a `StationEvent`. */
  event: "station:event",
} as const;

export interface StationConfig {
  /** The backend the main process talks to, from `SERVISION_API_URL`. The renderer never connects to it (its CSP allows no connections). */
  apiBase: string;
}

/**
 * Why a station that was paired is not any more, or could not read its pairing. `revoked`: the backend ended the
 * session (revoked, expired, or the token was refused). `unreadable`: the stored token could not be decrypted or parsed.
 */
export type PairingNoticeKind = "revoked" | "unreadable";

export interface PairingNotice {
  kind: PairingNoticeKind;
  message: string;
}

/** Who this station is, as the backend told it when it paired. No token. */
export type PairingState =
  | { state: "unpaired"; notice: PairingNotice | null }
  | {
      state: "paired";
      stationId: string;
      stationName: string;
      /** The venue's id. The backend gives a station session no venue name (a station has no memberships). */
      venueId: string;
      /** Lower-case hex SHA-256 of the till key's public key, as the backend recorded it. */
      publicKeyFingerprint: string;
    };

/** The venue feed, as the main process sees it. `off` while unpaired. */
export type FeedState = "off" | "connecting" | "open" | "closed";

/** The floor the main process keeps from the venue feed. */
export interface FloorSnapshot {
  tables: Table[];
  feed: FeedState;
  /**
   * True once the whole table list is known. A station session may not read `GET /venues/{id}/tables` (403,
   * backend/README.md "Station pairing"), and the feed only sends changes, so until the backend gives stations a
   * list this is false and `tables` holds only the tables that changed since the station connected.
   */
  complete: boolean;
  /** The last problem reaching the backend, or null. */
  error: string | null;
}

export type PairFailure =
  | "already_paired"
  | "busy"
  | "key_not_ready"
  | "storage_unavailable"
  | "storage_failed"
  | "invalid_code"
  | "invalid_name"
  | "invalid_public_key"
  | "rate_limited"
  | "network"
  | "server";

export interface PairRequest {
  /** As typed; the main process normalises it. */
  code: string;
  name: string;
}

export type PairResult =
  | { ok: true; status: StationStatus }
  | {
      ok: false;
      reason: PairFailure;
      /** Technical detail (a storage error, the till key's problem), when there is one. */
      message: string;
      retryAfterSeconds?: number;
    };

export type UnpairResult =
  | {
      ok: true;
      /** False if the backend could not be told (offline, token already dead): the token is gone from this machine either way. */
      backendNotified: boolean;
    }
  | { ok: false; message: string };

/** Pushed from the main process whenever something the renderer shows changes. */
export type StationEvent = { type: "status"; status: StationStatus } | { type: "floor"; floor: FloorSnapshot };

/**
 * Why the station has no till key. `unavailable`: the OS cannot encrypt. `unreadable`: the stored
 * key failed to decrypt or parse. `unwritable`: a new key could not be encrypted or stored.
 * `missing`: the key file is gone but the journal shows the station has been used. `failed`: anything else.
 */
export type TillKeyFailure = "unavailable" | "unreadable" | "unwritable" | "missing" | "failed";

export type TillKeyStatus =
  | {
      state: "ready";
      /** SPKI PEM. The private key never leaves the main process. */
      publicKeyPem: string;
      /** SHA-256 of the SPKI DER, in groups of four hex digits. */
      fingerprint: string;
      /** True if this start generated the key. */
      created: boolean;
      /** Set when the key works but something needs attention (e.g. re-encrypting it failed). */
      warning?: string;
    }
  | { state: TillKeyFailure; message: string };

export type JournalStatus =
  | {
      state: "ready";
      count: number;
      /** SHA-256 of the last entry. */
      headHash: string;
      /** Index of the first broken entry found when the station started, or null if the chain is intact. */
      brokenAt: number | null;
    }
  | { state: "error"; message: string };

/**
 * The fiscal offline queue: receipts issued while ATK was unreachable that still have to be sent (within 48 h).
 * `unavailable` when the database could not be opened. Counts and a time only, never a coupon.
 */
export type QueueStatus =
  | {
      state: "ready";
      /** Receipts waiting to be sent. */
      size: number;
      /** Deadline (epoch ms) of the oldest waiting receipt, or null when nothing waits. */
      oldestDeadlineMs: number | null;
    }
  | { state: "unavailable" };

export interface StationStatus {
  config: StationConfig;
  /** Electron's userData directory. */
  userDataPath: string;
  /** Where the virtual printer writes its ESC/POS files. */
  printerDir: string;
  key: TillKeyStatus;
  journal: JournalStatus;
  queue: QueueStatus;
  pairing: PairingState;
  /** The venue feed's state; the same value as `FloorSnapshot.feed`. */
  feed: FeedState;
}

export type PrintResult =
  | {
      ok: true;
      /** The ESC/POS file written to the virtual printer. */
      path: string;
      bytes: number;
      copy: boolean;
    }
  | { ok: false; message: string };

/** What the preload script puts on `window.station`. */
export interface StationBridge {
  getStatus(): Promise<StationStatus>;
  getFloor(): Promise<FloorSnapshot>;
  /** Trades a pairing code for the station token, which the main process keeps. */
  pair(request: PairRequest): Promise<PairResult>;
  /** Forgets the pairing: deletes the stored token (after asking for confirmation in the UI). */
  unpair(): Promise<UnpairResult>;
  /** Subscribes to changes pushed by the main process. Returns the unsubscribe function. */
  onEvent(listener: (event: StationEvent) => void): () => void;
  /** Writes an 80 mm test receipt to the virtual printer. `copy` adds "KOPJE E KUPONIT". */
  printTestReceipt(options: { copy: boolean }): Promise<PrintResult>;
}
