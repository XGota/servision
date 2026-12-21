import {
  ApiError,
  VAT_LETTERS,
  type CategoryInput,
  type DataChangedEvent,
  type ItemInput,
  type Menu,
  type MenuCategoryRow,
  type MenuItem,
  type NewStaffMember,
  type Role,
  type Section,
  type SectionInput,
  type SettingsUpdate,
  type StaffMember,
  type VenueSettings,
} from "@servision/api-client";
import { DEFAULT_ESCALATION_MS, KIND, iso, nextId, type DemoMember, type DemoSection, type DemoState } from "./state.ts";

/**
 * The owner's side of the demo: menu, staff, sections and settings, with the backend's validation and error codes
 * (`MenuAdmin`, `StaffAdmin`, `VenueAdmin`). Failures are `ApiError`s whose `message` is the backend's code, so the
 * screens show the same texts as against the real server.
 */

export const invalid = (field: string) => new ApiError("bad_request", 422, `invalid_${field}`);
export const conflict = (code: string) => new ApiError("conflict", 409, code);
export const notFound = (code: string) => new ApiError("not_found", 404, code);
export const forbidden = () => new ApiError("forbidden", 403, "forbidden");

const MAX_NAME = 80;
const MAX_PHONE = 30;
const MAX_MEMBERS = 60;
const MAX_PRICE_E4 = 100_000_000;
const MAX_SORT = 1_000_000;
const MIN_THRESHOLD_MS = 1000;
const MAX_THRESHOLD_MS = 86_400_000;
const PIN_FORMAT = /^\d{4,6}$/;
const LANGUAGE = /^[a-z]{2}$/;
const SAFE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

const ROLE_RANK: Record<Role, number> = { owner: 0, manager: 1, waiter: 2 };

/** Who is asking: the signed-in user. */
export interface Actor {
  userId: string;
  role: Role;
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw invalid(field);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max) throw invalid(field);
  return trimmed;
}

/** Optional text: absent is undefined, null or blank is null (cleared). */
function optionalText(value: unknown, field: string, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string" || value.trim().length > max) throw invalid(field);
  return value.trim() === "" ? null : value.trim();
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw invalid(field);
  return value;
}

export function randomCode(length: number, random: () => number): string {
  let code = "";
  for (let i = 0; i < length; i++) code += SAFE_ALPHABET[Math.floor(random() * SAFE_ALPHABET.length)];
  return code;
}

export class Owner {
  private readonly state: DemoState;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly changed: (event: DataChangedEvent) => void;

  constructor(state: DemoState, now: () => number, random: () => number, changed: (event: DataChangedEvent) => void) {
    this.state = state;
    this.now = now;
    this.random = random;
    this.changed = changed;
  }

  // ---- menu ----

  getMenu(): Menu {
    const byOrder = <T extends { sortOrder: number; nameSq: string }>(a: T, b: T) =>
      a.sortOrder - b.sortOrder || (a.nameSq < b.nameSq ? -1 : a.nameSq > b.nameSq ? 1 : 0);
    return {
      categories: [...this.state.categories].sort(byOrder).map((category) => ({
        ...category,
        items: this.state.items
          .filter((item) => item.categoryId === category.id)
          .sort(byOrder)
          .map((item) => ({ ...item })),
      })),
    };
  }

  createCategory(input: CategoryInput): MenuCategoryRow {
    const nameSq = text(input.nameSq, "nameSq", MAX_NAME);
    const nameEn = optionalText(input.nameEn, "nameEn", MAX_NAME) ?? null;
    const sortOrder = input.sortOrder === undefined ? 0 : integer(input.sortOrder, "sortOrder", -MAX_SORT, MAX_SORT);
    const category: MenuCategoryRow = { id: nextId(this.state, KIND.category), nameSq, nameEn, sortOrder };
    this.state.categories.push(category);
    this.changed({ type: "menu.changed" });
    return { ...category };
  }

  updateCategory(id: string, input: Partial<CategoryInput>): MenuCategoryRow {
    const nameSq = input.nameSq === undefined ? undefined : text(input.nameSq, "nameSq", MAX_NAME);
    const nameEn = optionalText(input.nameEn, "nameEn", MAX_NAME);
    const sortOrder = input.sortOrder === undefined ? undefined : integer(input.sortOrder, "sortOrder", -MAX_SORT, MAX_SORT);
    const category = this.state.categories.find((c) => c.id === id);
    if (!category) throw notFound("category_not_found");
    if (nameSq !== undefined) category.nameSq = nameSq;
    if (nameEn !== undefined) category.nameEn = nameEn;
    if (sortOrder !== undefined) category.sortOrder = sortOrder;
    this.changed({ type: "menu.changed" });
    return { ...category };
  }

  /** Deleting a category takes its items with it. */
  deleteCategory(id: string): void {
    if (!this.state.categories.some((c) => c.id === id)) throw notFound("category_not_found");
    this.state.categories = this.state.categories.filter((c) => c.id !== id);
    this.state.items = this.state.items.filter((item) => item.categoryId !== id);
    this.changed({ type: "menu.changed" });
  }

  createItem(input: ItemInput): MenuItem {
    if (typeof input.categoryId !== "string") throw invalid("categoryId");
    const nameSq = text(input.nameSq, "nameSq", MAX_NAME);
    const nameEn = optionalText(input.nameEn, "nameEn", MAX_NAME) ?? null;
    const priceE4 = integer(input.priceE4, "priceE4", 0, MAX_PRICE_E4);
    if (!VAT_LETTERS.includes(input.vatLetter)) throw invalid("vatLetter");
    const sortOrder = input.sortOrder === undefined ? 0 : integer(input.sortOrder, "sortOrder", -MAX_SORT, MAX_SORT);
    if (!this.state.categories.some((c) => c.id === input.categoryId)) throw invalid("categoryId");
    const item: MenuItem = {
      id: nextId(this.state, KIND.item),
      categoryId: input.categoryId,
      nameSq,
      nameEn,
      priceE4,
      vatLetter: input.vatLetter,
      available: input.available ?? true,
      sortOrder,
    };
    this.state.items.push(item);
    this.changed({ type: "menu.changed" });
    return { ...item };
  }

  updateItem(id: string, input: Partial<ItemInput>): MenuItem {
    const nameSq = input.nameSq === undefined ? undefined : text(input.nameSq, "nameSq", MAX_NAME);
    const nameEn = optionalText(input.nameEn, "nameEn", MAX_NAME);
    const priceE4 = input.priceE4 === undefined ? undefined : integer(input.priceE4, "priceE4", 0, MAX_PRICE_E4);
    if (input.vatLetter !== undefined && !VAT_LETTERS.includes(input.vatLetter)) throw invalid("vatLetter");
    const sortOrder = input.sortOrder === undefined ? undefined : integer(input.sortOrder, "sortOrder", -MAX_SORT, MAX_SORT);
    if (input.categoryId !== undefined && !this.state.categories.some((c) => c.id === input.categoryId)) {
      throw invalid("categoryId");
    }
    const item = this.state.items.find((x) => x.id === id);
    if (!item) throw notFound("item_not_found");
    if (input.categoryId !== undefined) item.categoryId = input.categoryId;
    if (nameSq !== undefined) item.nameSq = nameSq;
    if (nameEn !== undefined) item.nameEn = nameEn;
    if (priceE4 !== undefined) item.priceE4 = priceE4;
    if (input.vatLetter !== undefined) item.vatLetter = input.vatLetter;
    if (input.available !== undefined) item.available = input.available;
    if (sortOrder !== undefined) item.sortOrder = sortOrder;
    this.changed({ type: "menu.changed" });
    return { ...item };
  }

  deleteItem(id: string): void {
    if (!this.state.items.some((x) => x.id === id)) throw notFound("item_not_found");
    this.state.items = this.state.items.filter((x) => x.id !== id);
    this.changed({ type: "menu.changed" });
  }

  // ---- staff ----

  private view(member: DemoMember): StaffMember {
    const { pin, ...rest } = member;
    return { ...rest, hasPin: pin !== null };
  }

  listStaff(): StaffMember[] {
    return [...this.state.members]
      .sort((a, b) => ROLE_RANK[a.role] - ROLE_RANK[b.role] || (a.displayName < b.displayName ? -1 : a.displayName > b.displayName ? 1 : 0))
      .map((member) => this.view(member));
  }

  private pinInUse(pin: string, except: string | null): boolean {
    return this.state.members.some((m) => !m.disabled && m.userId !== except && m.pin === pin);
  }

  addStaff(actor: Actor, input: NewStaffMember): StaffMember {
    const displayName = text(input.displayName, "displayName", MAX_NAME);
    const phone = optionalText(input.phone, "phone", MAX_PHONE) ?? null;
    if (input.role !== "waiter" && input.role !== "manager") throw invalid("role");
    const pin = this.pin(input.pin);
    if (input.role === "manager" && actor.role !== "owner") throw forbidden();
    if (this.state.members.length >= MAX_MEMBERS) throw conflict("staff_limit");
    if (this.pinInUse(pin, null)) throw conflict("pin_in_use");
    const member: DemoMember = {
      userId: nextId(this.state, KIND.member),
      displayName,
      email: null,
      phone,
      role: input.role,
      pin,
      disabled: false,
      createdAt: iso(this.now()),
    };
    this.state.members.push(member);
    return this.view(member);
  }

  private pin(value: unknown): string {
    if (typeof value !== "string" || !PIN_FORMAT.test(value)) throw invalid("pin");
    return value;
  }

  /** The member an owner or manager may change: not the owner, and a manager only by the owner. */
  private target(actor: Actor, userId: string): DemoMember {
    const member = this.state.members.find((m) => m.userId === userId);
    if (!member) throw notFound("staff_not_found");
    if (member.role === "owner") throw conflict("cannot_modify_owner");
    if (member.role === "manager" && actor.role !== "owner") throw forbidden();
    return member;
  }

  setStaffPin(actor: Actor, userId: string, pin: string): StaffMember {
    const valid = this.pin(pin);
    const member = this.target(actor, userId);
    if (member.disabled) throw conflict("staff_disabled");
    if (this.pinInUse(valid, member.userId)) throw conflict("pin_in_use");
    member.pin = valid;
    return this.view(member);
  }

  /** No access, no PIN login, and out of their sections. */
  disableStaff(actor: Actor, userId: string): StaffMember {
    const member = this.target(actor, userId);
    member.disabled = true;
    for (const section of this.state.sections) if (section.userId === userId) section.userId = null;
    return this.view(member);
  }

  /** The old PIN is discarded: set a new one with `setStaffPin`. */
  enableStaff(actor: Actor, userId: string): StaffMember {
    const member = this.target(actor, userId);
    if (member.disabled) {
      member.disabled = false;
      member.pin = null;
    }
    return this.view(member);
  }

  // ---- sections ----

  private sectionView(section: DemoSection): Section {
    const member = this.state.members.find((m) => m.userId === section.userId);
    return {
      id: section.id,
      name: section.name,
      userId: section.userId,
      userName: member ? member.displayName : null,
      sortOrder: section.sortOrder,
      tableIds: this.state.tables.filter((t) => section.tableIds.includes(t.id)).map((t) => t.id),
    };
  }

  listSections(): Section[] {
    return [...this.state.sections]
      .sort((a, b) => a.sortOrder - b.sortOrder || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((section) => this.sectionView(section));
  }

  private checkSection(userId: string | null | undefined, tableIds: string[] | undefined): void {
    if (userId !== undefined && userId !== null && !this.state.members.some((m) => m.userId === userId && !m.disabled)) {
      throw invalid("userId");
    }
    if (tableIds !== undefined) {
      const known = new Set(this.state.tables.map((t) => t.id));
      if (!Array.isArray(tableIds) || tableIds.some((id) => typeof id !== "string" || !known.has(id))) {
        throw invalid("tableIds");
      }
    }
  }

  createSection(input: SectionInput): Section {
    const name = text(input.name, "name", MAX_NAME);
    const sortOrder = input.sortOrder === undefined ? 0 : integer(input.sortOrder, "sortOrder", -MAX_SORT, MAX_SORT);
    this.checkSection(input.userId, input.tableIds);
    if (this.state.sections.some((s) => s.name === name)) throw conflict("section_exists");
    const section: DemoSection = {
      id: nextId(this.state, KIND.section),
      name,
      userId: input.userId ?? null,
      sortOrder,
      tableIds: [...new Set(input.tableIds ?? [])],
    };
    this.state.sections.push(section);
    return this.sectionView(section);
  }

  /** Partial: absent fields stay; `userId: null` unassigns; `tableIds` replaces the list. */
  updateSection(id: string, input: Partial<SectionInput>): Section {
    const name = input.name === undefined ? undefined : text(input.name, "name", MAX_NAME);
    const sortOrder = input.sortOrder === undefined ? undefined : integer(input.sortOrder, "sortOrder", -MAX_SORT, MAX_SORT);
    this.checkSection(input.userId, input.tableIds);
    const section = this.state.sections.find((s) => s.id === id);
    if (!section) throw notFound("section_not_found");
    if (name !== undefined && this.state.sections.some((s) => s.name === name && s.id !== id)) throw conflict("section_exists");
    if (name !== undefined) section.name = name;
    if (input.userId !== undefined) section.userId = input.userId;
    if (sortOrder !== undefined) section.sortOrder = sortOrder;
    if (input.tableIds !== undefined) section.tableIds = [...new Set(input.tableIds)];
    return this.sectionView(section);
  }

  deleteSection(id: string): void {
    if (!this.state.sections.some((s) => s.id === id)) throw notFound("section_not_found");
    this.state.sections = this.state.sections.filter((s) => s.id !== id);
  }

  // ---- settings ----

  getSettings(): VenueSettings {
    const { venue } = this.state;
    return {
      name: venue.name,
      timezone: venue.timezone,
      staffCode: venue.staffCode,
      languages: [...venue.languages],
      escalationMs: { ...DEFAULT_ESCALATION_MS, ...venue.escalationMs },
      escalationDefaultsMs: { ...DEFAULT_ESCALATION_MS },
      tableAlertMinutes: venue.tableAlertMinutes,
    };
  }

  /** Partial: absent fields stay; an escalation priority set to null goes back to the default. */
  updateSettings(input: SettingsUpdate): VenueSettings {
    const name = input.name === undefined ? undefined : text(input.name, "name", MAX_NAME);
    let languages: string[] | undefined;
    if (input.languages !== undefined) {
      const list = input.languages;
      if (
        !Array.isArray(list) ||
        list.length === 0 ||
        list.length > 4 ||
        list.some((l) => typeof l !== "string" || !LANGUAGE.test(l)) ||
        new Set(list).size !== list.length
      ) {
        throw invalid("languages");
      }
      languages = [...list];
    }
    const alert = input.tableAlertMinutes === undefined ? undefined : integer(input.tableAlertMinutes, "tableAlertMinutes", 1, 240);
    const escalation = input.escalationMs;
    if (escalation !== undefined && (typeof escalation !== "object" || escalation === null)) throw invalid("escalationMs");
    const thresholds: Partial<Record<"high" | "medium" | "low", number | null>> = {};
    for (const priority of ["high", "medium", "low"] as const) {
      const value = escalation?.[priority];
      if (value === undefined) continue;
      thresholds[priority] = value === null ? null : integer(value, priority, MIN_THRESHOLD_MS, MAX_THRESHOLD_MS);
    }

    const { venue } = this.state;
    if (name !== undefined) venue.name = name;
    if (languages !== undefined) venue.languages = languages;
    if (alert !== undefined) venue.tableAlertMinutes = alert;
    for (const priority of ["high", "medium", "low"] as const) {
      const value = thresholds[priority];
      if (value === undefined) continue;
      if (value === null) delete venue.escalationMs[priority];
      else venue.escalationMs[priority] = value;
    }
    this.changed({ type: "config.changed" });
    return this.getSettings();
  }

  rotateStaffCode(): { staffCode: string } {
    // a rotation always gives a different code (a few tries are plenty: there are 31^6 of them)
    let code = randomCode(6, this.random);
    for (let attempt = 0; attempt < 20 && code === this.state.venue.staffCode; attempt++) {
      code = randomCode(6, this.random);
    }
    this.state.venue.staffCode = code;
    return { staffCode: code };
  }
}
