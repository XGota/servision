import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Journal, systemClock, verifyChain, type Clock, type JournalStore } from "@servision/fiscal";
import type {
  FloorSnapshot,
  JournalStatus,
  PairRequest,
  PairResult,
  PrintResult,
  QueueStatus,
  StationConfig,
  StationEvent,
  StationStatus,
  TillKeyStatus,
  UnpairResult,
} from "../shared/ipc.ts";
import { BackendLink, type LinkOptions } from "./backend-link.ts";
import { buildTestReceipt } from "./receipt.ts";
import { SqliteJournalStore } from "./sqlite-journal.ts";
import { SqliteReceiptNumbering } from "./sqlite-numbering.ts";
import { SqliteOfflineQueue } from "./sqlite-offline-queue.ts";
import { TillKeyError, loadOrCreateTillKey, type SecretBox } from "./till-key.ts";
import { writeToVirtualPrinter } from "./virtual-printer.ts";

export interface StationOptions {
  /** Electron's userData directory (or a temp one in tests). */
  userDataPath: string;
  config: StationConfig;
  box: SecretBox;
  clock?: Clock;
  /** Progress lines (never the token). */
  log?: (line: string) => void;
  /** Tests pass a fake `fetch`, `WebSocket` and short timings; see `LinkOptions`. */
  backend?: Pick<LinkOptions, "fetch" | "webSocket" | "feed" | "resyncMs" | "logoutTimeoutMs">;
}

/**
 * The main process's state: the till key, the journal, the virtual printer and the link to the backend
 * (pairing, the station token, the venue feed). Electron-free, so it is tested under plain Node; `index.ts`
 * wires it to windows and IPC.
 */
export class Station {
  readonly #options: StationOptions;
  readonly #clock: Clock;
  readonly #printerDir: string;
  readonly #keyStatus: TillKeyStatus;
  readonly #store: SqliteJournalStore | undefined;
  readonly #journal: Journal | undefined;
  readonly #queue: SqliteOfflineQueue | undefined;
  readonly #numbering: SqliteReceiptNumbering | undefined;
  readonly #journalStatus: JournalStatus;
  readonly #brokenAt: number | null;
  readonly #link: BackendLink;
  readonly #listeners: Set<(event: StationEvent) => void>;

  /**
   * Opens the journal, then loads (or creates) the till key. The journal goes first because a
   * missing key next to a used journal must not be replaced (see `loadOrCreateTillKey`). A failure
   * of either is reported in `status()`, never thrown, so the window still opens and says what is wrong.
   */
  static async open(options: StationOptions): Promise<Station> {
    const clock = options.clock ?? systemClock;
    let store: SqliteJournalStore | undefined;
    let journal: Journal | undefined;
    let queue: SqliteOfflineQueue | undefined;
    let numbering: SqliteReceiptNumbering | undefined;
    let journalStatus: JournalStatus = { state: "error", message: "" };
    let brokenAt: number | null = null;
    try {
      mkdirSync(options.userDataPath, { recursive: true });
      const opened = new SqliteJournalStore(join(options.userDataPath, "journal.sqlite"));
      try {
        brokenAt = verifyChain(readableAsBroken(opened));
        // Only now is the journal usable: it opened, and the chain was walked to the end or to its first break.
        // The queue and the receipt counter share the journal's database file (and its handle).
        const openedQueue = new SqliteOfflineQueue(opened.database, clock);
        const openedNumbering = new SqliteReceiptNumbering(opened.database, clock);
        store = opened;
        journal = new Journal(opened, clock);
        queue = openedQueue;
        numbering = openedNumbering;
      } catch (error) {
        opened.close();
        throw error;
      }
    } catch (error) {
      store = undefined;
      journal = undefined;
      queue = undefined;
      numbering = undefined;
      journalStatus = { state: "error", message: `The journal could not be read: ${messageOf(error)}` };
    }

    let keyStatus: TillKeyStatus;
    try {
      const key = await loadOrCreateTillKey(options.userDataPath, options.box, {
        journalEntries: journal === undefined ? "unknown" : journal.count(),
      });
      keyStatus = {
        state: "ready",
        publicKeyPem: key.publicKeyPem,
        fingerprint: key.fingerprint,
        created: key.created,
        ...(key.warning === undefined ? {} : { warning: key.warning }),
      };
    } catch (error) {
      keyStatus = error instanceof TillKeyError ? { state: error.reason, message: error.message } : { state: "failed", message: messageOf(error) };
    }

    // The link may report changes while it opens, before the station exists; those need no event.
    const listeners = new Set<(event: StationEvent) => void>();
    let station: Station | undefined;
    const link = await BackendLink.open({
      userDataPath: options.userDataPath,
      apiBase: options.config.apiBase,
      box: options.box,
      publicKey: () =>
        keyStatus.state === "ready"
          ? { ok: true, pem: keyStatus.publicKeyPem }
          : { ok: false, message: `The till key is not ready (${keyStatus.state}): ${keyStatus.message}` },
      onChange: (what) => {
        if (station === undefined) return;
        if (what === "status") for (const l of listeners) l({ type: "status", status: station.status() });
        for (const l of listeners) l({ type: "floor", floor: station.floor() });
      },
      ...(options.log === undefined ? {} : { log: options.log }),
      ...options.backend,
    });
    station = new Station(options, clock, keyStatus, store, journal, queue, numbering, journalStatus, brokenAt, link, listeners);
    return station;
  }

  private constructor(
    options: StationOptions,
    clock: Clock,
    keyStatus: TillKeyStatus,
    store: SqliteJournalStore | undefined,
    journal: Journal | undefined,
    queue: SqliteOfflineQueue | undefined,
    numbering: SqliteReceiptNumbering | undefined,
    journalStatus: JournalStatus,
    brokenAt: number | null,
    link: BackendLink,
    listeners: Set<(event: StationEvent) => void>,
  ) {
    this.#options = options;
    this.#clock = clock;
    this.#printerDir = join(options.userDataPath, "printer");
    this.#keyStatus = keyStatus;
    this.#store = store;
    this.#journal = journal;
    this.#queue = queue;
    this.#numbering = numbering;
    this.#journalStatus = journalStatus;
    this.#brokenAt = brokenAt;
    this.#link = link;
    this.#listeners = listeners;
  }

  /** Never throws: a journal that cannot be read is reported in `journal`. */
  status(): StationStatus {
    return {
      config: this.#options.config,
      userDataPath: this.#options.userDataPath,
      printerDir: this.#printerDir,
      key: this.#keyStatus,
      journal: this.#journalSnapshot(),
      queue: this.#queueSnapshot(),
      pairing: this.#link.pairing(),
      feed: this.#link.feed(),
    };
  }

  /** The offline queue, or undefined when the database could not be opened. For the receipt pipeline and the retry worker. */
  get offlineQueue(): SqliteOfflineQueue | undefined {
    return this.#queue;
  }

  /** The persisted daily receipt counter, or undefined when the database could not be opened. */
  get receiptNumbering(): SqliteReceiptNumbering | undefined {
    return this.#numbering;
  }

  floor(): FloorSnapshot {
    return this.#link.floor();
  }

  /** Pairs with the code from the owner. The token stays inside; the result carries only the new status. */
  async pair(request: PairRequest): Promise<PairResult> {
    const result = await this.#link.pair(request);
    return result.ok ? { ok: true, status: this.status() } : result;
  }

  unpair(): Promise<UnpairResult> {
    return this.#link.unpair();
  }

  /** Changes the renderer should see, pushed as they happen. Returns the unsubscribe function. */
  subscribe(listener: (event: StationEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #journalSnapshot(): JournalStatus {
    const journal = this.#journal;
    if (journal === undefined) return this.#journalStatus;
    try {
      const count = journal.count();
      let headHash = "";
      try {
        headHash = journal.headHash();
      } catch (error) {
        // The last entry may be the unreadable one; the break is reported, so the head hash is just unknown.
        if (this.#brokenAt === null) throw error;
      }
      return { state: "ready", count, headHash, brokenAt: this.#brokenAt };
    } catch (error) {
      return { state: "error", message: `The journal could not be read: ${messageOf(error)}` };
    }
  }

  #queueSnapshot(): QueueStatus {
    if (this.#queue === undefined) return { state: "unavailable" };
    try {
      return { state: "ready", size: this.#queue.size(), oldestDeadlineMs: this.#queue.oldest()?.deadlineMs ?? null };
    } catch {
      return { state: "unavailable" };
    }
  }

  /**
   * A test receipt for the virtual printer. Its QR is signed with a throwaway key made for this
   * print, never the till key, so a test receipt cannot pass for a real one. It does not need the
   * till key, so the printer can be tested on a station whose key is not ready.
   */
  printTestReceipt(copy: boolean): PrintResult {
    try {
      const now = this.#clock();
      const bytes = buildTestReceipt({ now, copy });
      const path = writeToVirtualPrinter(this.#printerDir, copy ? "test-receipt-copy" : "test-receipt", bytes, now);
      return { ok: true, path, bytes: bytes.length, copy };
    } catch (error) {
      return { ok: false, message: messageOf(error) };
    }
  }

  close(): void {
    this.#link.close();
    this.#store?.close();
  }
}

/**
 * `verifyChain` treats a missing entry as a break at its index. A row that exists but cannot be
 * read (a value SQLite holds that JavaScript cannot represent, say) is the same thing for our
 * purposes, so a throwing `get` becomes "no entry here" instead of aborting the verification.
 */
function readableAsBroken(store: JournalStore): JournalStore {
  return {
    count: () => store.count(),
    get: (index) => {
      try {
        return store.get(index);
      } catch {
        return undefined;
      }
    },
    append: (entry) => store.append(entry),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
