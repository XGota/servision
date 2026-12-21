import { TASK_STATES, type TaskState } from "@servision/domain";
import type {
  AcceptResult,
  AdminCredentials,
  AdminVenueDetail,
  AdminVenueSummary,
  Alerts,
  Bill,
  CategoryInput,
  ChangePasswordInput,
  ChangePasswordResult,
  CreatedVenue,
  DisabledUser,
  DoneResult,
  EnabledUser,
  GuestActionReceipt,
  GuestOrderReceipt,
  GuestResult,
  GuestView,
  GuestWriteOptions,
  Health,
  Incident,
  ItemInput,
  ListBillsOptions,
  LoginResponse,
  LoginResult,
  LogoutResult,
  Me,
  Menu,
  MenuCategoryRow,
  MenuImportReport,
  MenuItem,
  NewStaffMember,
  NewVenue,
  OrderLine,
  OverrideState,
  OwnerCredentials,
  PairedStation,
  PairingCode,
  PairStationInput,
  PairStationResult,
  PasswordReset,
  PushTokenInput,
  PushTokenRegistered,
  QrCode,
  Section,
  SectionInput,
  SettingsUpdate,
  Station,
  StaffCredentials,
  StaffMember,
  StationEvent,
  SyncFailureReason,
  SyncResult,
  Table,
  Task,
  TaskListOptions,
  TodaySummary,
  VenueConfig,
  VenueSettings,
} from "./types.ts";

/** The subset of `fetch` the client needs, so tests can pass a stub. */
export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{
  status: number;
  /** Optional so test stubs stay small; only the guest client reads `Retry-After`. */
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface ClientOptions {
  baseUrl: string;
  /** Defaults to the global `fetch`. */
  fetch?: FetchLike;
  /** Per-request timeout; a timeout is reported as a network failure. Default 10 s. */
  timeoutMs?: number;
  /**
   * The bearer token, read on every request. Without one (or when it returns null) no `Authorization`
   * header is sent. The guest endpoints and the logins never send it.
   */
  getToken?: () => string | null;
  /**
   * Called when a request that carried the token is answered 401: the session is over (expired,
   * revoked or signed out elsewhere). Not called when the token has changed since the request was sent.
   */
  onUnauthorized?: () => void;
  /**
   * Called when a request that carried the token is answered 403: the session lacks the role or the venue
   * (for example the user's membership at the venue ended). Unlike a 401 the session itself still stands, so
   * the app decides what to do; the error is thrown or returned as usual. Not called when the token changed.
   */
  onForbidden?: () => void;
}

export type ApiErrorKind =
  | "network"
  | "server"
  | "not_found"
  | "bad_request"
  /** 401: no valid session (`onUnauthorized` has been called). */
  | "unauthorized"
  /** 403: the session lacks the role or the venue. */
  | "forbidden"
  /** 409: the request conflicts with the current state; `message` is the backend's error code. */
  | "conflict"
  /** 429; see `retryAfterSeconds`. */
  | "rate_limited";

/**
 * Thrown by the read endpoints and the owner and admin APIs. `message` is the backend's error code
 * (`invalid_priceE4`, `pin_in_use`, ...) when there is one. `accept`, `done`, the guest writes and the logins
 * return a result instead of throwing.
 */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  /** Seconds from `Retry-After`, when the backend sent it. */
  readonly retryAfterSeconds: number | undefined;
  constructor(kind: ApiErrorKind, status: number | null, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface Client {
  health(): Promise<Health>;

  // ---- identity ----
  /** Owners and managers with a password. Wrong credentials, lockouts and rate limits are returned, not thrown. */
  loginOwner(credentials: OwnerCredentials): Promise<LoginResult>;
  /** Staff: venue code and PIN. */
  loginStaff(credentials: StaffCredentials): Promise<LoginResult>;
  /** Platform admins: password and TOTP code. */
  loginAdmin(credentials: AdminCredentials): Promise<LoginResult>;
  /** The current session. Throws `ApiError` (`unauthorized` when the token is gone). */
  me(): Promise<Me>;
  /** Revokes the session. An already ended session counts as signed out. */
  logout(): Promise<LogoutResult>;
  /**
   * Owners, managers and admins: changes the signed-in user's own password. The user's other sessions end.
   * Failures, including `wrong_password` (a 403 that does not call `onForbidden`) and `locked`, are returned, not thrown.
   */
  changePassword(input: ChangePasswordInput): Promise<ChangePasswordResult>;
  /**
   * A station trades a one-time pairing code for its token. Sends no token (the code is the credential).
   * Failures, including `404 invalid_code` and `429`, are returned, not thrown.
   */
  pairStation(input: PairStationInput): Promise<PairStationResult>;

  // ---- floor and tasks (any member of the venue) ----
  listTables(venueId: string): Promise<Table[]>;
  /** `statuses` is sent as a comma-separated list, e.g. ["open", "escalated"]. */
  listTasks(venueId: string, statuses: readonly TaskState[], options?: TaskListOptions): Promise<Task[]>;
  /** The tasks `staffId` has accepted and not finished: `listTasks(["accepted"])` filtered by `acceptedBy`. */
  listAcceptedBy(venueId: string, staffId: string): Promise<Task[]>;
  /** The acting user is the session's user. */
  acceptTask(taskId: string): Promise<AcceptResult>;
  /** Marks an accepted task done. Only the member who accepted it may. */
  doneTask(taskId: string): Promise<DoneResult>;
  /** Owner or manager: sets the table's state, breaking the diagram if need be. */
  overrideTable(tableId: string, state: OverrideState): Promise<Table>;

  // ---- owner APIs (backend/README.md "Owner APIs"); each throws `ApiError` ----
  getMenu(venueId: string): Promise<Menu>;
  createCategory(venueId: string, input: CategoryInput): Promise<MenuCategoryRow>;
  updateCategory(venueId: string, categoryId: string, input: Partial<CategoryInput>): Promise<MenuCategoryRow>;
  deleteCategory(venueId: string, categoryId: string): Promise<void>;
  createItem(venueId: string, input: ItemInput): Promise<MenuItem>;
  updateItem(venueId: string, itemId: string, input: Partial<ItemInput>): Promise<MenuItem>;
  deleteItem(venueId: string, itemId: string): Promise<void>;

  listStaff(venueId: string): Promise<StaffMember[]>;
  /** A manager needs an owner. `pin_in_use` is a 409 (`conflict`). */
  addStaff(venueId: string, input: NewStaffMember): Promise<StaffMember>;
  setStaffPin(venueId: string, userId: string, pin: string): Promise<StaffMember>;
  disableStaff(venueId: string, userId: string): Promise<StaffMember>;
  /** Re-enables a disabled member. Their old PIN is discarded (`hasPin` is false): set a new one with `setStaffPin`. */
  enableStaff(venueId: string, userId: string): Promise<StaffMember>;

  listSections(venueId: string): Promise<Section[]>;
  createSection(venueId: string, input: SectionInput): Promise<Section>;
  /** `tableIds` replaces the list; `userId: null` unassigns. */
  updateSection(venueId: string, sectionId: string, input: Partial<SectionInput>): Promise<Section>;
  deleteSection(venueId: string, sectionId: string): Promise<void>;

  getSettings(venueId: string): Promise<VenueSettings>;
  updateSettings(venueId: string, input: SettingsUpdate): Promise<VenueSettings>;
  /** Gives the venue a new staff code; the old one stops working for logins at once. */
  rotateStaffCode(venueId: string): Promise<{ staffCode: string }>;

  /** `date` is `YYYY-MM-DD` in the venue's timezone; default today. */
  getToday(venueId: string, date?: string): Promise<TodaySummary>;
  getAlerts(venueId: string): Promise<Alerts>;
  listQrCodes(venueId: string): Promise<QrCode[]>;
  rotateQrCode(venueId: string, tableId: string): Promise<QrCode>;

  /** Owner only. The code is valid 15 minutes. */
  createPairingCode(venueId: string): Promise<PairingCode>;
  listStations(venueId: string): Promise<Station[]>;
  /** Owner only. */
  revokeStation(venueId: string, stationId: string): Promise<Station>;

  // ---- station sync, bills and push (backend/README.md "Station sync", "Bills", "Push notifications") ----
  /**
   * A station session sends an ordered batch (1 to 200 events) for its own venue. Events whose id was applied before
   * are skipped and reported as such. A gap in `seq` (`sequence_gap`, with `expectedSeq`), a reused event id (`event_id_conflict`) or a bad event
   * (`invalid_event`) rejects the whole batch and applies nothing. Expected failures are returned, not thrown.
   */
  syncEvents(venueId: string, events: readonly StationEvent[]): Promise<SyncResult>;
  /** The venue's name, timezone, currency and languages: readable by a station of the venue and by members. */
  getVenueConfig(venueId: string): Promise<VenueConfig>;
  /** Any member: the bills a station has synced, newest first, with lines, parts, payments and receipts. */
  listBills(venueId: string, options?: ListBillsOptions): Promise<Bill[]>;
  /** Registers (or replaces) this device's Expo push token for the signed-in user. Not for stations. */
  registerPushToken(input: PushTokenInput): Promise<PushTokenRegistered>;
  /** Forgets this device's token (idempotent). Signing out does this for the session's tokens anyway. */
  removePushToken(deviceId: string): Promise<void>;

  // ---- admin APIs (backend/README.md "Admin APIs"); need an admin session ----
  adminCreateVenue(input: NewVenue): Promise<CreatedVenue>;
  adminListVenues(): Promise<AdminVenueSummary[]>;
  adminGetVenue(venueId: string): Promise<AdminVenueDetail>;
  adminCreatePairingCode(venueId: string): Promise<PairingCode>;
  /**
   * Imports a menu CSV. `dryRun` defaults to true on the backend and here: nothing is written unless
   * `dryRun: false`. A file with errors answers 422 with the same report; it is returned (`ok: false`), not thrown.
   */
  adminImportMenu(venueId: string, csv: string, options?: { dryRun?: boolean }): Promise<MenuImportReport>;
  adminListIncidents(): Promise<Incident[]>;
  adminDisableUser(userId: string): Promise<DisabledUser>;
  adminEnableUser(userId: string): Promise<EnabledUser>;
  /** Gives an owner a new temporary password, returned once; their sessions end. */
  adminResetOwnerPassword(userId: string): Promise<PasswordReset>;

  // ---- guest QR page (no session) ----
  /** Guest QR page: venue, table and menu. Throws `ApiError` (`not_found` for an unknown token). */
  guestView(qrToken: string): Promise<GuestView>;
  /** With `options.idempotencyKey` a retry of the same order is answered with the original receipt. */
  guestOrder(qrToken: string, lines: readonly OrderLine[], options?: GuestWriteOptions): Promise<GuestResult<GuestOrderReceipt>>;
  guestCall(qrToken: string, options?: GuestWriteOptions): Promise<GuestResult<GuestActionReceipt>>;
  guestBill(qrToken: string, options?: GuestWriteOptions): Promise<GuestResult<GuestActionReceipt>>;
}

interface RawResponse {
  status: number;
  body: unknown;
  retryAfterSeconds?: number;
}

interface RequestInit {
  method: string;
  body?: string;
  contentType?: string;
  /** Send the bearer token and treat 401 as the end of the session. Default true. */
  auth?: boolean;
  /** Skip `onUnauthorized` for a 401 (logout: an ended session is what we wanted). */
  quiet401?: boolean;
  /** Skip `onForbidden` for a 403 (a wrong current password is not a lost role). */
  quiet403?: boolean;
  /** Extra request headers. */
  headers?: Record<string, string>;
  /** Overrides the client's timeout for this request. */
  timeoutMs?: number;
}

/** Pairing spends a one-time code, so it waits longer for the reply than other calls: a lost reply loses the token. */
export const PAIR_STATION_TIMEOUT_MS = 30_000;

export function createClient(options: ClientOptions): Client {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 10_000;

  async function request(path: string, init?: RequestInit): Promise<RawResponse> {
    const doFetch: FetchLike = options.fetch ?? ((input, i) => globalThis.fetch(input, i));
    const token = init?.auth === false ? null : (options.getToken?.() ?? null);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (init?.body !== undefined) headers["Content-Type"] = init.contentType ?? "application/json";
    if (token) headers.Authorization = `Bearer ${token}`;
    Object.assign(headers, init?.headers);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init?.timeoutMs ?? timeoutMs);
    try {
      const res = await doFetch(baseUrl + path, {
        // GET is fetch's default, so it is left out.
        ...(init && init.method !== "GET" ? { method: init.method } : {}),
        ...(init?.body !== undefined ? { body: init.body } : {}),
        headers,
        signal: controller.signal,
      });
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        // Empty or non-JSON body; the status decides.
      }
      if (res.status === 401 && token && !init?.quiet401 && options.getToken?.() === token) {
        options.onUnauthorized?.();
      }
      if (res.status === 403 && token && !init?.quiet403 && options.getToken?.() === token) {
        options.onForbidden?.();
      }
      const retryAfter = Number(res.headers?.get("Retry-After") ?? Number.NaN);
      return Number.isFinite(retryAfter) && retryAfter >= 0
        ? { status: res.status, body, retryAfterSeconds: Math.ceil(retryAfter) }
        : { status: res.status, body };
    } catch (cause) {
      throw new ApiError("network", null, cause instanceof Error ? cause.message : "network error");
    } finally {
      clearTimeout(timer);
    }
  }

  function failure(res: RawResponse): ApiError {
    const code = errorCode(res.body);
    switch (res.status) {
      case 401:
        return new ApiError("unauthorized", 401, code ?? "unauthorized");
      case 403:
        return new ApiError("forbidden", 403, code ?? "forbidden");
      case 404:
        return new ApiError("not_found", 404, code ?? "not_found");
      case 409:
        return new ApiError("conflict", 409, code ?? "conflict");
      case 429:
        return new ApiError("rate_limited", 429, code ?? "rate_limited", res.retryAfterSeconds);
      default:
        return res.status >= 400 && res.status < 500
          ? new ApiError("bad_request", res.status, code ?? "bad_request")
          : new ApiError("server", res.status, code ?? `HTTP ${res.status}`);
    }
  }

  /** One authenticated call that answers 2xx with a JSON body (or 204 with none); anything else throws. */
  async function call<T>(method: string, path: string, body?: unknown, init?: Partial<RequestInit>): Promise<T> {
    const res = await request(path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...init,
    });
    if (res.status < 200 || res.status >= 300) throw failure(res);
    if (res.status === 204) return undefined as T;
    if (res.body === null) throw failure(res);
    return res.body as T;
  }

  const getJson = <T,>(path: string, init?: Partial<RequestInit>): Promise<T> => call<T>("GET", path, undefined, init);

  /** POST to a guest endpoint and map the documented statuses (backend/README.md "Guest API"). */
  async function guestPost<T>(path: string, body?: unknown, writeOptions?: GuestWriteOptions): Promise<GuestResult<T>> {
    let res: RawResponse;
    try {
      res = await request(path, {
        method: "POST",
        body: body === undefined ? "" : JSON.stringify(body),
        auth: false,
        ...(writeOptions?.idempotencyKey === undefined ? {} : { headers: { "Idempotency-Key": writeOptions.idempotencyKey } }),
      });
    } catch {
      return { ok: false, reason: "network" };
    }
    switch (res.status) {
      case 201:
        return res.body === null ? { ok: false, reason: "server" } : { ok: true, value: res.body as T };
      case 404:
        return { ok: false, reason: "not_found" };
      case 409:
        return { ok: false, reason: errorCode(res.body) === "idempotency_conflict" ? "idempotency_conflict" : "table_closed" };
      case 429:
        if (errorCode(res.body) === "too_many_visits") return { ok: false, reason: "too_many_visits" };
        return res.retryAfterSeconds === undefined
          ? { ok: false, reason: "rate_limited" }
          : { ok: false, reason: "rate_limited", retryAfterSeconds: res.retryAfterSeconds };
      case 422:
        return { ok: false, reason: errorCode(res.body) === "unknown_menu_item" ? "unknown_menu_item" : "invalid_order" };
      case 400:
        return { ok: false, reason: "invalid_order" };
      default:
        return { ok: false, reason: "server" };
    }
  }

  /** POST to a login endpoint (backend/README.md "Auth"). */
  async function login(path: string, credentials: object): Promise<LoginResult> {
    let res: RawResponse;
    try {
      res = await request(path, { method: "POST", body: JSON.stringify(credentials), auth: false });
    } catch {
      return { ok: false, reason: "network" };
    }
    switch (res.status) {
      case 200:
        return isLoginResponse(res.body) ? { ok: true, login: res.body } : { ok: false, reason: "server" };
      case 401:
        return { ok: false, reason: "invalid_credentials" };
      case 429: {
        const seconds = retryAfterOf(res);
        const reason = errorCode(res.body) === "locked" ? "locked" : "rate_limited";
        return seconds === undefined ? { ok: false, reason } : { ok: false, reason, retryAfterSeconds: seconds };
      }
      case 503:
        return { ok: false, reason: "busy" };
      case 400:
        return { ok: false, reason: "bad_request" };
      default:
        return { ok: false, reason: "server" };
    }
  }

  const venuePath = (venueId: string) => `/api/venues/${encodeURIComponent(venueId)}`;
  const enc = encodeURIComponent;

  const listTasks = (venueId: string, statuses: readonly TaskState[], options: TaskListOptions = {}) => {
    const query = [`status=${statuses.map(enc).join(",")}`];
    if (options.limit !== undefined) query.push(`limit=${enc(String(options.limit))}`);
    if (options.since !== undefined) query.push(`since=${enc(options.since)}`);
    if (options.before !== undefined) query.push(`before=${enc(options.before)}`);
    if (options.beforeId !== undefined) query.push(`beforeId=${enc(options.beforeId)}`);
    return getJson<Task[]>(`${venuePath(venueId)}/tasks?${query.join("&")}`);
  };

  const guestPath = (qrToken: string) => `/api/guest/${enc(qrToken)}`;

  /** accept and done share their status mapping apart from the 409. */
  async function taskAction<R>(
    action: "accept" | "done",
    taskId: string,
    conflict: (body: unknown) => R,
  ): Promise<{ ok: true; task: Task } | R | { ok: false; reason: "not_found" | "bad_request" | "unauthorized" | "forbidden" | "network" | "server" }> {
    let res: RawResponse;
    try {
      res = await request(`/api/tasks/${enc(taskId)}/${action}`, { method: "POST" });
    } catch {
      return { ok: false, reason: "network" };
    }
    switch (res.status) {
      case 200:
        return res.body === null ? { ok: false, reason: "server" } : { ok: true, task: res.body as Task };
      case 409:
        return conflict(res.body);
      case 401:
        return { ok: false, reason: "unauthorized" };
      case 403:
        return { ok: false, reason: "forbidden" };
      case 404:
        return { ok: false, reason: "not_found" };
      case 400:
        return { ok: false, reason: "bad_request" };
      default:
        return { ok: false, reason: res.status >= 400 && res.status < 500 ? "bad_request" : "server" };
    }
  }

  return {
    health: () => getJson<Health>("/health", { auth: false }),

    loginOwner: (credentials) => login("/api/auth/owner", credentials),
    loginStaff: (credentials) => login("/api/auth/staff", credentials),
    loginAdmin: (credentials) => login("/api/auth/admin", credentials),
    me: () => getJson<Me>("/api/me"),

    async pairStation(input) {
      let res: RawResponse;
      try {
        res = await request("/api/stations/pair", {
          method: "POST",
          body: JSON.stringify(input),
          auth: false,
          timeoutMs: Math.max(timeoutMs, PAIR_STATION_TIMEOUT_MS),
        });
      } catch {
        return { ok: false, reason: "network" };
      }
      switch (res.status) {
        case 201:
          return isPairedStation(res.body) ? { ok: true, station: res.body } : { ok: false, reason: "server" };
        case 404:
          return { ok: false, reason: "invalid_code" };
        case 422: {
          const code = errorCode(res.body);
          return { ok: false, reason: code === "invalid_name" ? "invalid_name" : code === "invalid_public_key" ? "invalid_public_key" : "bad_request" };
        }
        case 429: {
          const seconds = retryAfterOf(res);
          return seconds === undefined ? { ok: false, reason: "rate_limited" } : { ok: false, reason: "rate_limited", retryAfterSeconds: seconds };
        }
        case 400:
          return { ok: false, reason: "bad_request" };
        default:
          return { ok: false, reason: "server" };
      }
    },

    async logout() {
      let res: RawResponse;
      try {
        res = await request("/api/auth/logout", { method: "POST", quiet401: true });
      } catch {
        return { ok: false, reason: "network" };
      }
      // 204 revoked it; 401 means it had ended already.
      if (res.status === 204 || res.status === 200 || res.status === 401) return { ok: true };
      return { ok: false, reason: "server" };
    },

    async changePassword(input) {
      let res: RawResponse;
      try {
        res = await request("/api/me/password", { method: "POST", body: JSON.stringify(input), quiet403: true });
      } catch {
        return { ok: false, reason: "network" };
      }
      switch (res.status) {
        case 200:
          return isRecord(res.body) && typeof res.body.sessionsRevoked === "number"
            ? { ok: true, sessionsRevoked: res.body.sessionsRevoked }
            : { ok: false, reason: "server" };
        case 401:
          return { ok: false, reason: "unauthorized" };
        case 403:
          return { ok: false, reason: errorCode(res.body) === "wrong_password" ? "wrong_password" : "forbidden" };
        case 422:
        case 400:
          return { ok: false, reason: "invalid_password" };
        case 429: {
          const seconds = retryAfterOf(res);
          return seconds === undefined ? { ok: false, reason: "locked" } : { ok: false, reason: "locked", retryAfterSeconds: seconds };
        }
        default:
          return { ok: false, reason: "server" };
      }
    },

    listTables: (venueId) => getJson<Table[]>(`${venuePath(venueId)}/tables`),

    listTasks,

    listAcceptedBy: async (venueId, staffId) =>
      (await listTasks(venueId, ["accepted"])).filter((task) => task.acceptedBy === staffId),

    acceptTask: (taskId) =>
      taskAction<AcceptResult>("accept", taskId, (body) => ({
        ok: false,
        reason: "already_accepted",
        acceptedBy: acceptedByOf(body),
      })) as Promise<AcceptResult>,

    doneTask: (taskId) =>
      taskAction<DoneResult>("done", taskId, (body) => ({
        ok: false,
        reason: errorCode(body) === "accepted_by_other" ? "accepted_by_other" : "not_accepted",
        status: statusOf(body),
        acceptedBy: acceptedByOf(body),
      })) as Promise<DoneResult>,

    overrideTable: (tableId, state) => call<Table>("POST", `/api/tables/${enc(tableId)}/state`, { state }),

    getMenu: (v) => getJson<Menu>(`${venuePath(v)}/menu`),
    createCategory: (v, input) => call("POST", `${venuePath(v)}/menu/categories`, input),
    updateCategory: (v, id, input) => call("PUT", `${venuePath(v)}/menu/categories/${enc(id)}`, input),
    deleteCategory: (v, id) => call("DELETE", `${venuePath(v)}/menu/categories/${enc(id)}`),
    createItem: (v, input) => call("POST", `${venuePath(v)}/menu/items`, input),
    updateItem: (v, id, input) => call("PUT", `${venuePath(v)}/menu/items/${enc(id)}`, input),
    deleteItem: (v, id) => call("DELETE", `${venuePath(v)}/menu/items/${enc(id)}`),

    listStaff: (v) => getJson(`${venuePath(v)}/staff`),
    addStaff: (v, input) => call("POST", `${venuePath(v)}/staff`, input),
    setStaffPin: (v, userId, pin) => call("PUT", `${venuePath(v)}/staff/${enc(userId)}/pin`, { pin }),
    disableStaff: (v, userId) => call("POST", `${venuePath(v)}/staff/${enc(userId)}/disable`),
    enableStaff: (v, userId) => call("POST", `${venuePath(v)}/staff/${enc(userId)}/enable`),

    listSections: (v) => getJson(`${venuePath(v)}/sections`),
    createSection: (v, input) => call("POST", `${venuePath(v)}/sections`, input),
    updateSection: (v, id, input) => call("PUT", `${venuePath(v)}/sections/${enc(id)}`, input),
    deleteSection: (v, id) => call("DELETE", `${venuePath(v)}/sections/${enc(id)}`),

    getSettings: (v) => getJson(`${venuePath(v)}/settings`),
    updateSettings: (v, input) => call("PUT", `${venuePath(v)}/settings`, input),
    rotateStaffCode: (v) => call("POST", `${venuePath(v)}/settings/staff-code/rotate`),

    getToday: (v, date) => getJson(`${venuePath(v)}/today${date === undefined ? "" : `?date=${enc(date)}`}`),
    getAlerts: (v) => getJson(`${venuePath(v)}/alerts`),
    listQrCodes: (v) => getJson(`${venuePath(v)}/qr`),
    rotateQrCode: (v, tableId) => call("POST", `${venuePath(v)}/tables/${enc(tableId)}/qr/rotate`),

    createPairingCode: (v) => call("POST", `${venuePath(v)}/stations/pairing-codes`),
    listStations: (v) => getJson(`${venuePath(v)}/stations`),
    revokeStation: (v, stationId) => call("POST", `${venuePath(v)}/stations/${enc(stationId)}/revoke`),

    async syncEvents(venueId, events) {
      let res: RawResponse;
      try {
        res = await request(`${venuePath(venueId)}/sync/events`, { method: "POST", body: JSON.stringify({ events }) });
      } catch {
        return { ok: false, reason: "network" };
      }
      const body = isRecord(res.body) ? res.body : {};
      switch (res.status) {
        case 200:
          return typeof body.applied === "number" && typeof body.lastSeq === "number" && Array.isArray(body.results)
            ? ({ ok: true, ...body } as SyncResult)
            : { ok: false, reason: "server" };
        case 409: {
          const reason: SyncFailureReason =
            body.error === "event_id_conflict" ? "event_id_conflict" : body.error === "sequence_conflict" ? "sequence_conflict" : "sequence_gap";
          return {
            ok: false,
            reason,
            ...(typeof body.expectedSeq === "number" ? { expectedSeq: body.expectedSeq } : {}),
            ...(typeof body.appliedSeq === "number" ? { appliedSeq: body.appliedSeq } : {}),
            ...(typeof body.receivedSeq === "number" ? { receivedSeq: body.receivedSeq } : {}),
            ...(typeof body.index === "number" ? { index: body.index } : {}),
            ...(typeof body.eventId === "string" ? { eventId: body.eventId } : {}),
          };
        }
        case 422:
          return {
            ok: false,
            reason: "invalid_event",
            ...(typeof body.index === "number" ? { index: body.index } : {}),
            ...(typeof body.eventId === "string" ? { eventId: body.eventId } : {}),
            ...(typeof body.type === "string" ? { eventType: body.type } : {}),
            ...(typeof body.field === "string" ? { field: body.field } : {}),
            ...(typeof body.reason === "string" ? { detail: body.reason } : {}),
          };
        case 401:
          return { ok: false, reason: "unauthorized" };
        case 403:
          return { ok: false, reason: "forbidden" };
        case 400:
          return { ok: false, reason: "bad_request" };
        default:
          return { ok: false, reason: "server" };
      }
    },
    getVenueConfig: (v) => getJson(`${venuePath(v)}/config`),
    listBills: (v, listOptions) => {
      const query = [
        listOptions?.status === undefined ? null : `status=${enc(listOptions.status)}`,
        listOptions?.limit === undefined ? null : `limit=${listOptions.limit}`,
      ].filter((part) => part !== null);
      return getJson(`${venuePath(v)}/bills${query.length === 0 ? "" : `?${query.join("&")}`}`);
    },
    registerPushToken: (input) => call("POST", "/api/me/push-tokens", input),
    removePushToken: (deviceId) => call("DELETE", `/api/me/push-tokens/${enc(deviceId)}`),

    adminCreateVenue: (input) => call("POST", "/api/admin/venues", input),
    adminListVenues: () => getJson("/api/admin/venues"),
    adminGetVenue: (v) => getJson(`/api/admin/venues/${enc(v)}`),
    adminCreatePairingCode: (v) => call("POST", `/api/admin/venues/${enc(v)}/pairing-codes`),
    async adminImportMenu(venueId, csv, importOptions) {
      const dryRun = importOptions?.dryRun ?? true;
      const res = await request(`/api/admin/venues/${enc(venueId)}/menu/import?dryRun=${dryRun}`, {
        method: "POST",
        body: csv,
        contentType: "text/csv; charset=utf-8",
      });
      // 200 (dry run, or applied) and 422 (apply with errors) both carry the report.
      if ((res.status === 200 || res.status === 422) && isImportReport(res.body)) return res.body;
      throw failure(res);
    },
    adminListIncidents: () => getJson("/api/admin/incidents"),
    adminDisableUser: (userId) => call("POST", `/api/admin/users/${enc(userId)}/disable`),
    adminEnableUser: (userId) => call("POST", `/api/admin/users/${enc(userId)}/enable`),
    adminResetOwnerPassword: (userId) => call("POST", `/api/admin/users/${enc(userId)}/reset-password`),

    guestView: (qrToken) => getJson<GuestView>(guestPath(qrToken), { auth: false }),

    guestOrder: (qrToken, lines, writeOptions) =>
      guestPost<GuestOrderReceipt>(`${guestPath(qrToken)}/orders`, { lines }, writeOptions),

    guestCall: (qrToken, writeOptions) => guestPost<GuestActionReceipt>(`${guestPath(qrToken)}/call`, undefined, writeOptions),

    guestBill: (qrToken, writeOptions) => guestPost<GuestActionReceipt>(`${guestPath(qrToken)}/bill`, undefined, writeOptions),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isLoginResponse(body: unknown): body is LoginResponse {
  return (
    isRecord(body) &&
    typeof body.token === "string" &&
    body.token.length > 0 &&
    isRecord(body.session) &&
    Array.isArray(body.memberships)
  );
}

function isPairedStation(body: unknown): body is PairedStation {
  return (
    isRecord(body) &&
    typeof body.token === "string" &&
    body.token.length > 0 &&
    typeof body.stationId === "string" &&
    typeof body.venueId === "string" &&
    typeof body.name === "string" &&
    typeof body.publicKeyFingerprint === "string"
  );
}

function isImportReport(body: unknown): body is MenuImportReport {
  return isRecord(body) && typeof body.ok === "boolean" && Array.isArray(body.errors);
}

/** The lockout wait: the body's `retryAfter`, else the `Retry-After` header, in whole seconds. */
function retryAfterOf(res: RawResponse): number | undefined {
  if (isRecord(res.body) && typeof res.body.retryAfter === "number" && res.body.retryAfter >= 0) {
    return Math.ceil(res.body.retryAfter);
  }
  return res.retryAfterSeconds;
}

function errorCode(body: unknown): string | null {
  if (isRecord(body) && "error" in body && typeof body.error === "string") {
    return body.error;
  }
  return null;
}

function acceptedByOf(body: unknown): string | null {
  if (isRecord(body) && "acceptedBy" in body && typeof body.acceptedBy === "string") {
    return body.acceptedBy;
  }
  return null;
}

function statusOf(body: unknown): TaskState | null {
  if (isRecord(body) && "status" in body) {
    const status = (body as { status: unknown }).status;
    return TASK_STATES.find((s) => s === status) ?? null;
  }
  return null;
}
