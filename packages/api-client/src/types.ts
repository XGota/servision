import type { TableState, TaskState } from "@servision/domain";

/** Wire shapes of the backend (backend/README.md "API"). JSON is camelCase, timestamps are ISO-8601 UTC. */

export const TASK_TYPES = ["greet", "confirm_order", "call", "bring_bill", "clear"] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const TASK_PRIORITIES = ["high", "medium", "low"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export interface Table {
  id: string;
  name: string;
  areaId: string;
  area: string;
  seats: number;
  state: TableState;
  since: string;
}

export interface Task {
  id: string;
  venueId: string;
  tableId: string;
  tableName: string;
  type: TaskType;
  priority: TaskPriority;
  status: TaskState;
  escalationLevel: number;
  createdAt: string;
  acceptedBy: string | null;
  acceptedAt: string | null;
  /** Set once the task is done (null before). */
  doneAt: string | null;
  doneBy: string | null;
}

export interface Health {
  status: string;
}

export type AcceptFailureReason =
  | "not_found"
  | "bad_request"
  /** 401: the session is gone (the client's `onUnauthorized` has been called). */
  | "unauthorized"
  /** 403: no role at the task's venue. */
  | "forbidden"
  | "network"
  | "server";

/** Outcome of POST /api/tasks/{id}/accept. A 409 is an expected outcome, not an error. */
export type AcceptResult =
  | { ok: true; task: Task }
  | { ok: false; reason: "already_accepted"; acceptedBy: string | null }
  | { ok: false; reason: AcceptFailureReason };

export type DoneFailureReason = AcceptFailureReason;

/**
 * Outcome of POST /api/tasks/{id}/done. A 409 is an expected outcome, not an error:
 * `not_accepted` (still open or escalated, or already done; `status` says which) and
 * `accepted_by_other` (a colleague holds it).
 */
export type DoneResult =
  | { ok: true; task: Task }
  | { ok: false; reason: "not_accepted"; status: TaskState | null; acceptedBy: string | null }
  | { ok: false; reason: "accepted_by_other"; status: TaskState | null; acceptedBy: string | null }
  | { ok: false; reason: DoneFailureReason };

/** Guest QR API (backend/README.md "Guest API"). Money is integer e4 (EUR 0.0001). */

export interface GuestMenuItem {
  id: string;
  name: string;
  priceE4: number;
  vatLetter: string;
}

export interface GuestCategory {
  id: string;
  name: string;
  items: GuestMenuItem[];
}

export interface GuestView {
  venue: { id: string; name: string; currency: string };
  table: { id: string; name: string };
  menu: GuestCategory[];
}

export interface OrderLine {
  menuItemId: string;
  quantity: number;
}

/** The task behind a guest request, as the guest sees it: no priority, table or staff ids. */
export interface GuestTask {
  id: string;
  type: TaskType;
  status: TaskState;
}

export interface GuestOrderReceipt {
  orderId: string;
  tabId: string;
  totalE4: number;
  task: GuestTask;
  tableState: TableState;
}

export interface GuestActionReceipt {
  task: GuestTask;
  tableState: TableState;
}

export type GuestFailureReason =
  | "not_found"
  | "rate_limited"
  | "table_closed"
  /**
   * 429 `too_many_visits`: this table's QR code has started its quota of visits for the hour. Waiting does not help
   * (there is no `retryAfterSeconds`); ask the staff to seat the table.
   */
  | "too_many_visits"
  /** 409: this `Idempotency-Key` was already used for a different request; use a new key. */
  | "idempotency_conflict"
  | "invalid_order"
  | "unknown_menu_item"
  | "network"
  | "server";

/** Options of the guest writes. */
export interface GuestWriteOptions {
  /**
   * Sent as `Idempotency-Key` (a UUID). The backend applies a request with a given key once per QR token for 24 hours
   * and answers a retry with the original response, so reuse the key when retrying the same cart or action and use a
   * new one after a success.
   */
  idempotencyKey?: string;
}

/** Outcome of a guest write. Rejections are expected outcomes, so they are returned, not thrown. */
export type GuestResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      reason: GuestFailureReason;
      /** Seconds from the `Retry-After` header; set for `rate_limited` when the header was readable. */
      retryAfterSeconds?: number;
    };


/** Identity (backend/README.md "Auth"). */

export const ROLES = ["owner", "manager", "waiter"] as const;
export type Role = (typeof ROLES)[number];

export type SessionKind = "user" | "staff" | "station";

export interface SessionInfo {
  kind: SessionKind;
  admin: boolean;
  /** Set for staff and station sessions. */
  venueId: string | null;
  expiresAt: string;
}

export interface AuthUser {
  id: string;
  displayName: string;
  email: string | null;
  isAdmin: boolean;
}

export interface Membership {
  venueId: string;
  venueName: string;
  role: Role;
}

/** A group of tables assigned to the signed-in user. */
export interface MySection {
  id: string;
  venueId: string;
  name: string;
  tableIds: string[];
}

/** `GET /api/me`. A station session has no user and no memberships. */
export interface Me {
  session: SessionInfo;
  user: AuthUser | null;
  memberships: Membership[];
  sections: MySection[];
}

/** A login answer: `/api/me` plus the bearer token (shown once). */
export interface LoginResponse extends Me {
  token: string;
}

export type LoginFailureReason =
  | "invalid_credentials"
  | "locked"
  | "rate_limited"
  | "busy"
  | "bad_request"
  | "network"
  | "server";

/** Outcome of a login. Wrong credentials and lockouts are expected outcomes, so they are returned, not thrown. */
export type LoginResult =
  | { ok: true; login: LoginResponse }
  | {
      ok: false;
      reason: LoginFailureReason;
      /** Seconds, for `locked` and `rate_limited` (body `retryAfter`, else the `Retry-After` header). */
      retryAfterSeconds?: number;
    };

export interface OwnerCredentials {
  email: string;
  password: string;
}

export interface StaffCredentials {
  venueCode: string;
  /** 4 to 6 digits. */
  pin: string;
}

export interface AdminCredentials extends OwnerCredentials {
  /** The current 6-digit TOTP code. */
  totp: string;
}

export type LogoutResult = { ok: true } | { ok: false; reason: "network" | "server" };

/** Owner APIs (backend/README.md "Owner APIs"). `...E4` fields are EUR 0.0001 units. */

export const VAT_LETTERS = ["A", "C", "D", "E"] as const;
export type VatLetter = (typeof VAT_LETTERS)[number];

export interface MenuItem {
  id: string;
  categoryId: string;
  nameSq: string;
  nameEn: string | null;
  priceE4: number;
  vatLetter: VatLetter;
  available: boolean;
  sortOrder: number;
}

export interface MenuCategory {
  id: string;
  nameSq: string;
  nameEn: string | null;
  sortOrder: number;
  items: MenuItem[];
}

export interface Menu {
  categories: MenuCategory[];
}

/** A category as the create and update answers return it (no items). */
export type MenuCategoryRow = Omit<MenuCategory, "items">;

export interface CategoryInput {
  nameSq: string;
  nameEn?: string | null;
  sortOrder?: number;
}

export interface ItemInput {
  categoryId: string;
  nameSq: string;
  nameEn?: string | null;
  priceE4: number;
  vatLetter: VatLetter;
  available?: boolean;
  sortOrder?: number;
}

export interface StaffMember {
  userId: string;
  displayName: string;
  email: string | null;
  phone: string | null;
  role: Role;
  hasPin: boolean;
  disabled: boolean;
  createdAt: string;
}

export interface NewStaffMember {
  displayName: string;
  phone?: string | null;
  role: "waiter" | "manager";
  /** 4 to 6 digits, unique among the venue's active members. */
  pin: string;
}

export interface Section {
  id: string;
  name: string;
  userId: string | null;
  userName: string | null;
  sortOrder: number;
  tableIds: string[];
}

export interface SectionInput {
  name: string;
  userId?: string | null;
  tableIds?: string[];
  sortOrder?: number;
}

export type EscalationMs = Record<TaskPriority, number>;

export interface VenueSettings {
  name: string;
  timezone: string;
  staffCode: string;
  languages: string[];
  escalationMs: EscalationMs;
  escalationDefaultsMs: EscalationMs;
  tableAlertMinutes: number;
}

export interface SettingsUpdate {
  name?: string;
  languages?: string[];
  tableAlertMinutes?: number;
  /** A priority set to `null` goes back to the server default. */
  escalationMs?: { [P in TaskPriority]?: number | null };
}

export interface TodaySummary {
  date: string;
  timezone: string;
  from: string;
  to: string;
  orders: number;
  items: number;
  revenueE4: number;
  guestCalls: number;
  billRequests: number;
  timeToAccept: { count: number; medianSeconds: number | null; p90Seconds: number | null };
  escalations: number;
  tablesTurned: number;
}

export interface StuckTable {
  tableId: string;
  tableName: string;
  state: TableState;
  since: string;
  minutes: number;
}

export interface StaleStation {
  id: string;
  name: string;
  lastSeen: string | null;
  minutes: number;
}

/** A table whose QR code was refused (`too_many_visits`) in the last hour: someone may hold a photo of it. Rotate its code. */
export interface QrMisuse {
  tableId: string;
  tableName: string;
  refusals: number;
  since: string;
  last: string;
}

export interface Alerts {
  escalatedTasks: Task[];
  tables: StuckTable[];
  stations: StaleStation[];
  tableAlertMinutes: number;
  stationStaleMinutes: number;
  /** Absent from servers older than this field. */
  qrMisuse?: QrMisuse[];
}

/** Bounds of `listTasks`: at most `limit` tasks (server default 200, maximum 500) created at or after `since` and before `before`. */
export interface TaskListOptions {
  limit?: number;
  /** ISO instant, inclusive. */
  since?: string;
  /** ISO instant, exclusive: the `createdAt` of the last task of the previous page. Finished statuses list newest first. */
  before?: string;
  /** With `before`: the id of that last task, so tasks sharing a `createdAt` are neither skipped nor repeated. */
  beforeId?: string;
}

export interface QrCode {
  tableId: string;
  tableName: string;
  area: string;
  token: string;
}

export interface PairingCode {
  /** 8 characters, shown once. */
  code: string;
  expiresAt: string;
}

/** What a station sends to trade a pairing code for its token (`POST /api/stations/pair`, no session). */
export interface PairStationInput {
  /** The 8-character code from the owner; case, spaces and dashes are forgiven by the backend. */
  code: string;
  /** SPKI PEM of the station's public key (`-----BEGIN PUBLIC KEY-----`). */
  publicKeyPem: string;
  /** 1 to 60 characters. */
  name: string;
}

/** The `201` of pairing. `token` is a bearer for 365 days, shown once. */
export interface PairedStation {
  token: string;
  stationId: string;
  venueId: string;
  name: string;
  /** Lower-case hex SHA-256 of the public key's DER. */
  publicKeyFingerprint: string;
}

export type PairStationFailureReason =
  /** 404: unknown, expired or already used (the backend makes them look alike). */
  | "invalid_code"
  | "invalid_public_key"
  | "invalid_name"
  | "rate_limited"
  | "bad_request"
  | "network"
  | "server";

/** Outcome of pairing. Expected failures are returned, not thrown. */
export type PairStationResult =
  | { ok: true; station: PairedStation }
  | {
      ok: false;
      reason: PairStationFailureReason;
      /** Seconds, for `rate_limited`. */
      retryAfterSeconds?: number;
    };

export type StationStatus = "online" | "stale" | "revoked";

export interface Station {
  id: string;
  name: string;
  publicKeyFingerprint: string;
  pairedAt: string;
  lastSeen: string | null;
  revokedAt: string | null;
  status: StationStatus;
}

/** Overridable states: everything but `away` (backend/README.md "POST /api/tables/{tableId}/state"). */
export type OverrideState = Exclude<TableState, "away">;

/** Admin APIs (backend/README.md "Admin APIs"). */

export interface NewVenue {
  name: string;
  timezone?: string;
  staffCode?: string;
  owner: { displayName: string; email: string };
  tables?: { name: string; area?: string; seats?: number }[];
}

export interface CreatedVenue {
  venue: { id: string; name: string; timezone: string; staffCode: string };
  owner: {
    userId: string;
    displayName: string;
    email: string;
    existingUser: boolean;
    /** Shown once; null for an existing user. */
    temporaryPassword: string | null;
  };
  tables: { id: string; name: string; area: string; seats: number; qrToken: string }[];
}

export interface AdminVenueSummary {
  id: string;
  name: string;
  timezone: string;
  lifecycle: string;
  staffCode: string;
  owners: { userId: string; displayName: string; email: string }[];
  stations: { online: number; stale: number; revoked: number };
  lastActivity: string | null;
  openIncidents: number;
  createdAt: string;
}

export type IncidentKind = "task_escalated" | "table_stuck" | "station_offline";

export interface Incident {
  venueId: string;
  venueName: string;
  kind: IncidentKind;
  since: string;
  details: Record<string, unknown>;
}

export interface AdminVenueDetail {
  id: string;
  name: string;
  timezone: string;
  lifecycle: string;
  staffCode: string;
  languages: string[];
  createdAt: string;
  /** Counts of active tables and of menu items (deleted ones left out). */
  tables: number;
  menuItems: number;
  members: { userId: string; displayName: string; email: string | null; role: Role; disabled: boolean }[];
  stationCounts: { online: number; stale: number; revoked: number };
  stations: Station[];
  lastActivity: string | null;
  incidents: Incident[];
}

export interface MenuImportReport {
  ok: boolean;
  dryRun: boolean;
  applied: boolean;
  rows: number;
  categoriesToCreate: number;
  itemsToCreate: number;
  skipped: { line: number; category: string; nameSq: string }[];
  errors: { line: number; column: string | null; message: string }[];
  errorsTruncated: boolean;
}

export interface DisabledUser {
  userId: string;
  sessionsRevoked: number;
}

export interface ChangePasswordInput {
  currentPassword: string;
  /** 10 to 200 characters. */
  newPassword: string;
}

/** The session that changed the password stays; the user's other sessions ended. */
export interface PasswordChanged {
  sessionsRevoked: number;
}

export type ChangePasswordResult =
  | ({ ok: true } & PasswordChanged)
  | {
      ok: false;
      reason: "wrong_password" | "invalid_password" | "locked" | "forbidden" | "unauthorized" | "network" | "server";
      /** Set for `locked`. */
      retryAfterSeconds?: number;
    };

/** `temporaryPassword` is shown once; hand it to the owner, who changes it after signing in. */
export interface PasswordReset {
  userId: string;
  email: string;
  temporaryPassword: string;
  sessionsRevoked: number;
}

export interface EnabledUser {
  userId: string;
  /** False when the user was not disabled and nothing changed. */
  wasDisabled: boolean;
}

// ---- station sync, bills and push (backend/README.md "Station sync", "Bills", "Push notifications") ----

export type BillKind = "table" | "counter" | "takeaway";
export type BillStatus = "open" | "paying" | "paid" | "cancelled";
export type SplitKind = "whole" | "by_item" | "equal" | "per_guest";
export type PaymentMethod = "cash" | "card" | "other";
export type ReceiptType = "sale" | "cancel" | "return";
export type ReceiptStatus = "queued" | "sent" | "rejected";

export interface BillPartInput {
  partId: string;
  partNo: number;
  split: SplitKind;
  discountMinor?: number;
  totalMinor: number;
}

/** The data of each station event, by event type. Money is in minor units (cents); `*E4` is EUR 0.0001. */
export interface StationEventData {
  "bill.opened": { billId: string; kind: BillKind; tabId?: string; tableId?: string };
  "bill.line_added": {
    billId: string;
    lineId: string;
    orderLineId?: string;
    /** e.g. `{ sq: "Makiato", en: "Macchiato" }`. */
    nameI18n: Record<string, string>;
    qtyMilli: number;
    unitPriceE4: number;
    vatLetter: "A" | "C" | "D" | "E";
  };
  "bill.line_sent": { lineId: string; sentAt?: string };
  "bill.line_voided": { lineId: string; reason?: string };
  "bill.line_comped": { lineId: string; reason?: string };
  "bill.split": { billId: string; parts: BillPartInput[] };
  "payment.taken": {
    paymentId: string;
    billPartId: string;
    method: PaymentMethod;
    amountMinor: number;
    tenderedMinor?: number;
    changeMinor?: number;
    tipMinor?: number;
    terminalRef?: string;
    operatorId?: string;
  };
  "fiscal.receipt_signed": {
    receiptId: string;
    /** The bill; taken from the part when `billPartId` is given. */
    billId?: string;
    billPartId?: string;
    type: ReceiptType;
    /** Required for `cancel` and `return`, forbidden for `sale`. */
    referenceReceiptId?: string;
    couponId?: string;
    receiptNo: string;
    dailyNo?: number;
    totalMinor: number;
    taxGroups?: unknown;
    /** The signed coupon as issued, Base64. */
    payloadB64: string;
    signature: string;
    qrPayload?: string;
    issuedOffline?: boolean;
    signedAt?: string;
  };
  "fiscal.receipt_sent": { receiptId: string; transactionNo?: string; sentAt?: string };
  "fiscal.receipt_rejected": { receiptId: string; reason?: string };
  "fiscal.offline_started": Record<string, unknown>;
  "fiscal.offline_ended": Record<string, unknown>;
  "shift.opened": { shiftId: string; openedBy?: string; floatMinor?: number };
  "shift.closed": { shiftId: string; expectedCashMinor: number; countedCashMinor: number };
  "cash.moved": Record<string, unknown>;
}

export type StationEventType = keyof StationEventData;

/** One event of a sync batch. `id` is the idempotency key; `seq` is the station's own counter, starting at 1. */
export type StationEvent = {
  [T in StationEventType]: {
    id: string;
    seq: number;
    type: T;
    /** ISO-8601 UTC. */
    occurredAt: string;
    data: StationEventData[T];
  };
}[StationEventType];

export interface SyncEventResult {
  id: string;
  seq: number;
  /** `refused`: the cloud could not apply the event; it is kept in the log, the sequence moved on (see `code`). */
  status: "applied" | "skipped" | "refused";
  /** For `refused`: `invalid_field`, `unknown_event_type`, `part_has_payment`, `part_has_receipt`, `already_exists`, ... */
  code?: string;
  /** For `refused`: the field at fault, when there is one. */
  field?: string;
  /** True when a refused event was sent again: it was answered as before, not evaluated again. */
  repeated?: boolean;
}

/** The `200` of a sync batch. */
export interface SyncApplied {
  applied: number;
  skipped: number;
  /** Events the cloud refused (resends of refused events included). They still advance `lastSeq`. */
  refused: number;
  /** The station's last sequence number in the cloud's log, refused events included. */
  lastSeq: number;
  results: SyncEventResult[];
}

export type SyncFailureReason =
  /** 409: the batch skips a sequence number; `expectedSeq` is the one to send next. Nothing was applied. */
  | "sequence_gap"
  /** 409: a new event id reuses a sequence number. */
  | "sequence_conflict"
  /** 409: an event id that was applied before is sent again as a different event (`appliedSeq` says which seq it had). */
  | "event_id_conflict"
  /** 422: the envelope of an event cannot be read (`index`, `eventId` and `field` say which). Nothing was applied. */
  | "invalid_event"
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "network"
  | "server";

export type SyncResult =
  | ({ ok: true } & SyncApplied)
  | {
      ok: false;
      reason: SyncFailureReason;
      expectedSeq?: number;
      appliedSeq?: number;
      receivedSeq?: number;
      /** Position of the offending event in the batch. */
      index?: number;
      eventId?: string;
      eventType?: string;
      field?: string;
      /** For `invalid_event`, why a field was refused, e.g. `part_has_payment`. */
      detail?: string;
    };

/** `GET /api/venues/{venueId}/config`. */
export interface VenueConfig {
  id: string;
  name: string;
  timezone: string;
  currency: string;
  languages: string[];
  tableAlertMinutes: number;
}

export interface BillLine {
  id: string;
  orderLineId: string | null;
  nameI18n: Record<string, string>;
  qtyMilli: number;
  unitPriceE4: number;
  vatLetter: "A" | "C" | "D" | "E";
  status: "draft" | "sent" | "voided" | "comped";
  sentAt: string | null;
  reason: string | null;
}

export interface Payment {
  id: string;
  method: PaymentMethod;
  amountMinor: number;
  tenderedMinor: number | null;
  changeMinor: number | null;
  tipMinor: number;
  terminalRef: string | null;
  operatorId: string | null;
  paidAt: string;
}

export interface BillPart {
  id: string;
  partNo: number;
  split: SplitKind;
  discountMinor: number;
  totalMinor: number;
  payments: Payment[];
}

/** The cloud's copy of a receipt as the station issued it; `payloadB64` is the signed coupon. */
export interface FiscalReceipt {
  id: string;
  billId: string | null;
  billPartId: string | null;
  type: ReceiptType;
  referenceReceiptId: string | null;
  couponId: string | null;
  receiptNo: string;
  dailyNo: number | null;
  totalMinor: number;
  taxGroups: unknown;
  payloadB64: string;
  signature: string;
  qrPayload: string | null;
  transactionNo: string | null;
  issuedOffline: boolean;
  issuedAt: string;
  sentAt: string | null;
  status: ReceiptStatus;
  failureReason: string | null;
  stationId: string;
}

export interface Bill {
  id: string;
  stationId: string;
  tabId: string | null;
  tableId: string | null;
  kind: BillKind;
  status: BillStatus;
  openedAt: string;
  closedAt: string | null;
  lines: BillLine[];
  parts: BillPart[];
  receipts: FiscalReceipt[];
}

export interface ListBillsOptions {
  status?: BillStatus;
  /** 1 to 200; the backend default is 50. */
  limit?: number;
}

export interface PushTokenInput {
  /** `ExponentPushToken[...]`. */
  token: string;
  /** Stable per installation; registering the same device again replaces its token. */
  deviceId: string;
  platform?: "ios" | "android";
}

export interface PushTokenRegistered {
  deviceId: string;
  platform: "ios" | "android" | null;
}
