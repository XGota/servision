import type { VatLetter } from "../../packages/api-client/src/index.ts";
import { CATALOG, FIRST_NAMES, LAST_NAMES, VENUE_NAMES } from "./catalog.ts";
import { createRng, hashSeed, type Rng } from "./rng.ts";

export interface PlannedTable {
  name: string;
  area: string;
  seats: number;
}

export interface PlannedItem {
  nameSq: string;
  nameEn: string;
  priceE4: number;
  vatLetter: VatLetter;
  available: boolean;
}

export interface PlannedCategory {
  nameSq: string;
  nameEn: string;
  items: PlannedItem[];
}

export interface PlannedStaff {
  displayName: string;
  role: "waiter" | "manager";
  /** 4 digits, unique within the venue. */
  pin: string;
}

export interface PlannedSection {
  name: string;
  /** The waiter's `displayName`. */
  waiter: string;
  tableNames: string[];
}

export interface VenuePlan {
  name: string;
  staffCode: string;
  owner: { displayName: string; email: string };
  tables: PlannedTable[];
  menu: PlannedCategory[];
  staff: PlannedStaff[];
  sections: PlannedSection[];
}

export interface PlanOptions {
  venues: number;
  seed: number;
}

export const OWNER_EMAIL_DOMAIN = "demo.servision.test";

/** Lower-case ASCII: accents and cedillas dropped. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

const STOP_WORDS = new Set(["te", "e"]);

/** A readable 6-letter staff code from a venue name ("Kafe Prishtina" gives KAFPRI), unique among `taken`. */
export function staffCodeFor(name: string, taken: ReadonlySet<string>): string {
  const [kind = "", ...rest] = fold(name).split(/\s+/);
  const tail = rest.filter((w) => !STOP_WORDS.has(w.toLowerCase())).join("");
  const base = (kind.slice(0, 3) + tail.slice(0, 3)).toUpperCase().replace(/[^A-Z0-9]/g, "").padEnd(6, "X");
  let code = base;
  for (let n = 2; taken.has(code); n++) code = base.slice(0, 6 - String(n).length) + n;
  return code;
}

/** The names for venue `index`: a seeded shuffle of the pool, with a number added past the end of it. */
export function venueNameAt(seed: number, index: number): string {
  const pool = createRng(hashSeed(seed, "venue-names")).shuffle(VENUE_NAMES);
  const base = pool[index % pool.length]!;
  const round = Math.floor(index / pool.length);
  return round === 0 ? base : `${base} ${round + 1}`;
}

function planTables(rng: Rng): PlannedTable[] {
  const total = rng.int(6, 14);
  let bari = rng.chance(0.65) ? rng.int(1, 2) : 0;
  let terasa = rng.chance(0.75) ? rng.int(2, 4) : 0;
  while (total - bari - terasa < 3 && terasa > 0) terasa--;
  while (total - bari - terasa < 3 && bari > 0) bari--;
  const salla = total - bari - terasa;
  const out: PlannedTable[] = [];
  for (let i = 1; i <= salla; i++) out.push({ name: `S${i}`, area: "Salla", seats: rng.pick([2, 4, 4, 4, 6, 8]) });
  for (let i = 1; i <= terasa; i++) out.push({ name: `T${i}`, area: "Terasa", seats: rng.pick([2, 4, 4, 6]) });
  for (let i = 1; i <= bari; i++) out.push({ name: `B${i}`, area: "Bari", seats: 2 });
  return out;
}

const roundCents = (cents: number): number => Math.round(cents / 10) * 10;

function planMenu(rng: Rng): PlannedCategory[] {
  // Kafe is always on the menu; two to four of the other four categories join it.
  const others = rng.sample(CATALOG.slice(1), rng.int(2, 4));
  const chosen = CATALOG.filter((c) => c === CATALOG[0] || others.includes(c));
  const menu = chosen.map((category) => {
    const picked = rng.sample(
      category.items.map((_, index) => index),
      rng.int(4, 8),
    ).sort((a, b) => a - b);
    return {
      nameSq: category.nameSq,
      nameEn: category.nameEn,
      items: picked.map((index): PlannedItem => {
        const entry = category.items[index]!;
        const steps = Math.floor((entry.maxCents - entry.minCents) / 10);
        return {
          nameSq: entry.nameSq,
          nameEn: entry.nameEn,
          priceE4: roundCents(entry.minCents + 10 * rng.int(0, steps)) * 100,
          vatLetter: entry.vat,
          available: true,
        };
      }),
    };
  });
  // A couple of items are sold out.
  const all = menu.flatMap((c) => c.items);
  for (const unavailable of rng.sample(all, 2)) unavailable.available = false;
  return menu;
}

function planPin(rng: Rng, used: Set<string>): string {
  for (;;) {
    const pin = String(rng.int(1000, 9999));
    const digits = [...pin].map(Number);
    const repeated = digits.every((d) => d === digits[0]);
    const run = digits.every((d, i) => i === 0 || d - digits[i - 1]! === 1 || d - digits[i - 1]! === -1);
    if (repeated || run || used.has(pin)) continue;
    used.add(pin);
    return pin;
  }
}

function planStaff(rng: Rng, ownerName: string): PlannedStaff[] {
  const names = new Set<string>([ownerName]);
  const fresh = (): string => {
    for (;;) {
      const name = `${rng.pick(FIRST_NAMES)} ${rng.pick(LAST_NAMES)}`;
      if (!names.has(name)) {
        names.add(name);
        return name;
      }
    }
  };
  const pins = new Set<string>();
  const waiters = rng.int(3, 5);
  const staff: PlannedStaff[] = [];
  for (let i = 0; i < waiters; i++) staff.push({ displayName: fresh(), role: "waiter", pin: planPin(rng, pins) });
  staff.push({ displayName: fresh(), role: "manager", pin: planPin(rng, pins) });
  return staff;
}

/** One section per waiter: the tables in floor order cut into consecutive, nearly equal runs. */
export function planSections(tables: readonly PlannedTable[], waiters: readonly string[]): PlannedSection[] {
  const sections: PlannedSection[] = [];
  const used = new Set<string>();
  let start = 0;
  waiters.forEach((waiter, index) => {
    const end = start + Math.floor((tables.length - start) / (waiters.length - index));
    const run = tables.slice(start, end);
    start = end;
    const areas = [...new Set(run.map((t) => t.area))];
    let name = areas.join("/");
    for (let n = 2; used.has(name); n++) name = `${areas.join("/")} ${n}`;
    used.add(name);
    sections.push({ name, waiter, tableNames: run.map((t) => t.name) });
  });
  return sections;
}

export function planVenue(seed: number, index: number, takenCodes: ReadonlySet<string> = new Set()): VenuePlan {
  const rng = createRng(hashSeed(seed, "venue", index));
  const name = venueNameAt(seed, index);
  const staffCode = staffCodeFor(name, takenCodes);
  const ownerName = `${rng.pick(FIRST_NAMES)} ${rng.pick(LAST_NAMES)}`;
  const email = `${fold(ownerName).toLowerCase().replace(/\s+/g, ".")}.${staffCode.toLowerCase()}@${OWNER_EMAIL_DOMAIN}`;
  const tables = planTables(rng);
  const menu = planMenu(rng);
  const staff = planStaff(rng, ownerName);
  const waiters = staff.filter((s) => s.role === "waiter").map((s) => s.displayName);
  return {
    name,
    staffCode,
    owner: { displayName: ownerName, email },
    tables,
    menu,
    staff,
    sections: planSections(tables, waiters),
  };
}

export function planDemo(options: PlanOptions): VenuePlan[] {
  const plans: VenuePlan[] = [];
  const codes = new Set<string>();
  for (let i = 0; i < options.venues; i++) {
    const plan = planVenue(options.seed, i, codes);
    codes.add(plan.staffCode);
    plans.push(plan);
  }
  return plans;
}

// ---- menu CSV (backend/README.md "Menu CSV import") ----

export const MENU_CSV_HEADER = ["category", "name_sq", "name_en", "price", "vat", "available"] as const;

function csvField(value: string): string {
  // Only what the ';' format needs: commas stay bare, which is the point (a decimal comma needs no quotes in a ';' file).
  return /[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** 150 cents as "1,50": the decimal comma the ';' path of the import has to accept. */
export function formatPriceComma(priceE4: number): string {
  const cents = Math.round(priceE4 / 100);
  return `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, "0")}`;
}

/** `;`-separated, comma decimals, LF line ends, header first. `available` is "po" or empty (both yes) or "jo" (no). */
export function menuCsv(menu: readonly PlannedCategory[]): string {
  const lines: string[] = [MENU_CSV_HEADER.join(";")];
  let row = 0;
  for (const category of menu) {
    for (const entry of category.items) {
      const available = entry.available ? (row % 3 === 0 ? "" : "po") : "jo";
      row++;
      lines.push(
        [category.nameSq, entry.nameSq, entry.nameEn, formatPriceComma(entry.priceE4), entry.vatLetter, available]
          .map(csvField)
          .join(";"),
      );
    }
  }
  return lines.join("\n") + "\n";
}

export function planSummary(plan: VenuePlan): { tables: number; items: number; waiters: number } {
  return {
    tables: plan.tables.length,
    items: plan.menu.reduce((sum, c) => sum + c.items.length, 0),
    waiters: plan.staff.filter((s) => s.role === "waiter").length,
  };
}
