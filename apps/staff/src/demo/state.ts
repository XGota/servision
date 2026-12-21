import type {
  EscalationMs,
  MenuCategoryRow,
  MenuItem,
  Role,
  StaffMember,
  Task,
  VatLetter,
} from "@servision/api-client";
import type { OccupiedState, TableState } from "@servision/domain";

/**
 * The demo venue: everything the offline demo "server" knows, in memory. It is built when the app starts and lost
 * when it quits, which is intended: every launch begins with the same café-bar and nothing a demo does lasts.
 */

/** Ids look like the backend's (UUID-shaped) and are fixed for the seed so tests and the sign-in can name them. */
export function demoId(kind: string, n: number): string {
  return `00000000-0000-4000-8000-${kind}${String(n).padStart(10, "0")}`;
}

export const KIND = { venue: "a1", area: "a2", table: "a3", task: "a4", member: "a5", section: "a6", category: "a7", item: "a8", station: "a9", order: "aa", tab: "ab" } as const;

export const DEMO_VENUE_ID = demoId(KIND.venue, 1);
/** Arta, the waiter every "Staf" sign-in becomes. */
export const DEMO_WAITER_ID = demoId(KIND.member, 1);
/** Blerim, the colleague who holds the task accepted by someone else. */
export const DEMO_COLLEAGUE_ID = demoId(KIND.member, 2);
/** Drita, the owner every "Pronar" sign-in becomes. */
export const DEMO_OWNER_ID = demoId(KIND.member, 5);

/** The session tokens of the demo. They carry the role, so `me()` can restore a stored one after a restart. */
export const DEMO_STAFF_TOKEN = "demo-staff-session";
export const DEMO_OWNER_TOKEN = "demo-owner-session";

export const STATION_STALE_MINUTES = 5;
export const DEFAULT_ESCALATION_MS: EscalationMs = { high: 60_000, medium: 120_000, low: 300_000 };

export interface DemoTable {
  id: string;
  name: string;
  areaId: string;
  seats: number;
  state: TableState;
  /** Set only while `state` is `away`. */
  previous: OccupiedState | null;
  /** When the table entered `state` (ms). */
  since: number;
  /** When the current visit began (ms); null for a table that never had one. */
  visitStart: number | null;
  qrToken: string;
}

export interface DemoMember extends Omit<StaffMember, "hasPin"> {
  /** Kept so `pin_in_use` can be answered; never sent out. */
  pin: string | null;
}

export interface DemoSection {
  id: string;
  name: string;
  userId: string | null;
  sortOrder: number;
  tableIds: string[];
}

export interface DemoStation {
  id: string;
  name: string;
  publicKeyFingerprint: string;
  pairedAt: number;
  /** Null for a station that is online: it reports in all the time, so it is always "just now". */
  lastSeen: number | null;
  revokedAt: number | null;
}

export interface DemoVenue {
  id: string;
  name: string;
  timezone: string;
  currency: string;
  languages: string[];
  staffCode: string;
  tableAlertMinutes: number;
  /** Overrides of the defaults; a missing priority uses `DEFAULT_ESCALATION_MS`. */
  escalationMs: Partial<EscalationMs>;
}

/** What "Today" counts, starting from a plausible morning and growing with what the demo does. */
export interface DemoStats {
  orders: number;
  items: number;
  revenueE4: number;
  guestCalls: number;
  billRequests: number;
  escalations: number;
  tablesTurned: number;
  /** Seconds from created to accepted, of today's tasks. */
  acceptSeconds: number[];
}

export interface DemoState {
  venue: DemoVenue;
  areas: { id: string; name: string }[];
  tables: DemoTable[];
  tasks: Task[];
  categories: MenuCategoryRow[];
  items: MenuItem[];
  members: DemoMember[];
  sections: DemoSection[];
  stations: DemoStation[];
  stats: DemoStats;
  counters: Record<string, number>;
}

export function nextId(state: DemoState, kind: string): string {
  const n = (state.counters[kind] ?? 0) + 1;
  state.counters[kind] = n;
  return demoId(kind, n);
}

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** Builds the venue as it stands at `now`: tables in mixed states, a few open tasks, a menu, a small team. */
export function buildSeed(now: number): DemoState {
  const state: DemoState = {
    venue: {
      id: DEMO_VENUE_ID,
      name: "Kafe Liria",
      timezone: "Europe/Belgrade",
      currency: "EUR",
      languages: ["sq", "en"],
      staffCode: "LIRIA",
      tableAlertMinutes: 10,
      escalationMs: {},
    },
    areas: [],
    tables: [],
    tasks: [],
    categories: [],
    items: [],
    members: [],
    sections: [],
    stations: [],
    stats: {
      orders: 38,
      items: 117,
      revenueE4: 2_635_000,
      guestCalls: 14,
      billRequests: 19,
      escalations: 4,
      tablesTurned: 22,
      acceptSeconds: [
        6, 7, 8, 9, 9, 10, 11, 12, 12, 13, 14, 15, 15, 16, 18, 19, 20, 21, 22, 24, 25, 27, 28, 30, 31, 33, 35, 38, 41, 44, 48,
        52, 57, 63, 74, 92,
      ],
    },
    counters: {},
  };

  const salla = { id: nextId(state, KIND.area), name: "Salla" };
  const tarraca = { id: nextId(state, KIND.area), name: "Tarraca" };
  state.areas.push(salla, tarraca);

  // [name, area, seats, state, minutes in that state, previous state while away]
  const floor: [string, typeof salla, number, TableState, number, OccupiedState?][] = [
    ["T1", salla, 2, "free", 40],
    ["T2", salla, 4, "ordered", 21],
    ["T3", salla, 4, "attended", 11],
    ["T4", salla, 2, "seated", 1],
    ["T5", salla, 6, "bill_requested", 2],
    ["T6", salla, 4, "needs_clearing", 12],
    ["T7", tarraca, 4, "free", 55],
    ["T8", tarraca, 2, "away", 4, "ordered"],
    ["T9", tarraca, 4, "ordered", 15],
    ["T10", tarraca, 6, "attended", 6],
  ];
  for (const [name, area, seats, tableState, minutes, previous] of floor) {
    const since = now - minutes * MIN;
    state.tables.push({
      id: nextId(state, KIND.table),
      name,
      areaId: area.id,
      seats,
      state: tableState,
      previous: previous ?? null,
      since,
      visitStart: tableState === "free" ? null : since - 18 * MIN,
      qrToken: `liria-${name.toLowerCase()}`,
    });
  }
  const table = (name: string) => state.tables.find((t) => t.name === name)!;
  // The visit of a table that was just seated begins when it was seated.
  table("T4").visitStart = table("T4").since;

  const member = (
    displayName: string,
    role: Role,
    pin: string | null,
    extra: { email?: string; phone?: string; daysAgo: number },
  ): DemoMember => ({
    userId: nextId(state, KIND.member),
    displayName,
    email: extra.email ?? null,
    phone: extra.phone ?? null,
    role,
    pin,
    disabled: false,
    createdAt: iso(now - extra.daysAgo * DAY),
  });
  state.members.push(
    member("Arta Krasniqi", "waiter", "1234", { phone: "+383 44 111 222", daysAgo: 64 }),
    member("Blerim Hoxha", "waiter", "5678", { phone: "+383 44 333 444", daysAgo: 64 }),
    member("Era Berisha", "waiter", "2468", { phone: "+383 45 555 666", daysAgo: 21 }),
    member("Besnik Gashi", "manager", "1357", { phone: "+383 49 777 888", daysAgo: 90 }),
    member("Drita Morina", "owner", null, { email: "drita@kafeliria.demo", daysAgo: 120 }),
  );

  const [arta, blerim] = state.members;
  state.sections.push(
    {
      id: nextId(state, KIND.section),
      name: "Salla",
      userId: arta!.userId,
      sortOrder: 1,
      tableIds: state.tables.filter((t) => t.areaId === salla.id).map((t) => t.id),
    },
    {
      id: nextId(state, KIND.section),
      name: "Tarraca",
      userId: blerim!.userId,
      sortOrder: 2,
      tableIds: state.tables.filter((t) => t.areaId === tarraca.id).map((t) => t.id),
    },
  );

  const menu: [string, string, [string, string, number, VatLetter][]][] = [
    [
      "Kafe",
      "Coffee",
      [
        ["Espresso", "Espresso", 8000, "E"],
        ["Makiato", "Macchiato", 10_000, "E"],
        ["Kapuçino", "Cappuccino", 15_000, "E"],
        ["Latte", "Latte", 18_000, "E"],
        ["Çaj mali", "Mountain tea", 12_000, "E"],
      ],
    ],
    [
      "Pije",
      "Drinks",
      [
        ["Coca-Cola 0,33 l", "Coca-Cola 0.33 l", 20_000, "E"],
        ["Ujë Rugove 0,5 l", "Rugove water 0.5 l", 10_000, "E"],
        ["Birrë Peja 0,5 l", "Peja beer 0.5 l", 25_000, "E"],
        ["Limonadë shtëpie", "Homemade lemonade", 30_000, "E"],
      ],
    ],
    [
      "Ushqim",
      "Food",
      [
        ["Toast i përzier", "Ham and cheese toast", 35_000, "D"],
        ["Sallatë Cezar", "Caesar salad", 65_000, "D"],
        ["Pica Margherita", "Pizza Margherita", 60_000, "D"],
        ["Burger shtëpie", "House burger", 75_000, "D"],
      ],
    ],
    [
      "Ëmbëlsira",
      "Desserts",
      [
        ["Bakllava", "Baklava", 25_000, "D"],
        ["Tiramisu", "Tiramisu", 35_000, "D"],
        ["Cheesecake", "Cheesecake", 35_000, "D"],
      ],
    ],
  ];
  menu.forEach(([nameSq, nameEn, items], c) => {
    const categoryId = nextId(state, KIND.category);
    state.categories.push({ id: categoryId, nameSq, nameEn, sortOrder: c + 1 });
    items.forEach(([itemSq, itemEn, priceE4, vatLetter], i) => {
      state.items.push({
        id: nextId(state, KIND.item),
        categoryId,
        nameSq: itemSq,
        nameEn: itemEn,
        priceE4,
        vatLetter,
        available: true,
        sortOrder: i + 1,
      });
    });
  });

  state.stations.push({
    id: nextId(state, KIND.station),
    name: "Kasa 1",
    publicKeyFingerprint: "9f2c41b07a3de85c6b1f0e4d27a8935cd01b64e7f3a2958c7d0e16b4a39f5c28",
    pairedAt: now - 12 * DAY,
    lastSeen: null,
    revokedAt: null,
  });

  const task = (t: DemoTable, type: Task["type"], priority: Task["priority"], minutesAgo: number, rest: Partial<Task> = {}) => {
    state.tasks.push({
      id: nextId(state, KIND.task),
      venueId: state.venue.id,
      tableId: t.id,
      tableName: t.name,
      type,
      priority,
      status: "open",
      escalationLevel: 0,
      createdAt: iso(now - minutesAgo * MIN),
      acceptedBy: null,
      acceptedAt: null,
      doneAt: null,
      doneBy: null,
      ...rest,
    });
  };
  task(table("T3"), "call", "high", 3, { status: "escalated", escalationLevel: 2 });
  task(table("T4"), "greet", "medium", 1);
  task(table("T5"), "bring_bill", "high", 1);
  // created when the table became dirty, so finishing it frees the table (see Floor.done)
  task(table("T6"), "clear", "low", 12, { status: "escalated", escalationLevel: 2 });
  task(table("T9"), "confirm_order", "medium", 7, {
    status: "accepted",
    acceptedBy: DEMO_COLLEAGUE_ID,
    acceptedAt: iso(now - 6 * MIN),
  });

  return state;
}
