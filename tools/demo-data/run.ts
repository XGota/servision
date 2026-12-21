import {
  ApiError,
  createClient,
  type Client,
  type GuestResult,
  type LoginResult,
  type OrderLine,
  type Table,
  type Task,
} from "../../packages/api-client/src/index.ts";
import type { VenueCredentials } from "./credentials.ts";
import { menuCsv, type VenuePlan } from "./plan.ts";
import { createRng, hashSeed, type Rng } from "./rng.ts";
import { realSleep, TokenWindow, withRateLimitRetry, type Sleep } from "./retry.ts";
import { base32Decode, msToNextStep, totp } from "./totp.ts";

export interface RunOptions {
  api: string;
  plans: VenuePlan[];
  seed: number;
  /** Rounds of guest and staff activity; 0 creates the venues only. */
  activity: number;
  adminEmail: string;
  adminPassword: string;
  totpSecretBase32: string;
  log: (line: string) => void;
  sleep?: Sleep;
  /** Receives each venue's credentials as soon as they exist, so a later failure loses nothing. */
  credentials: VenueCredentials[];
  /** Venues of earlier runs on this backend, from the credentials file: tells "skipped" from "incomplete". */
  known?: readonly VenueCredentials[];
}

export interface RunSummary {
  venuesCreated: number;
  venuesSkipped: string[];
  /** On the backend but without staff in the credentials file: nothing to sign in with, so no activity either. */
  venuesIncomplete: string[];
  venuesFailed: string[];
  tables: number;
  categories: number;
  items: number;
  waiters: number;
  managers: number;
  sections: number;
  pairingCodes: number;
  guestOrders: number;
  guestCalls: number;
  guestBills: number;
  guestSkipped: number;
  guestFailed: number;
  tasksCreated: number;
  accepted: number;
  done: number;
  rejected: number;
  openTasksLeft: number;
  billRequestedTables: number;
  needsClearingTables: number;
  errors: string[];
}

interface Session {
  client: Client;
  setToken(token: string | null): void;
}

function newSession(api: string): Session {
  let token: string | null = null;
  return {
    client: createClient({ baseUrl: api, getToken: () => token, timeoutMs: 30_000 }),
    setToken: (next) => {
      token = next;
    },
  };
}

interface Waiter {
  displayName: string;
  userId: string;
  session: Session;
}

interface VenueRun {
  plan: VenuePlan;
  venueId: string;
  staffCode: string;
  tables: { id: string; name: string; qrToken: string }[];
  owner: Session | null;
  waiters: Waiter[];
  /** Available items, as the guest page lists them. */
  menuItems: string[];
  window: TokenWindow;
  rng: Rng;
}

const FREE_STATES: readonly Table["state"][] = ["free", "seated", "attended", "ordered", "away"];

const errorText = (error: unknown): string => (error instanceof ApiError ? `${error.message} (${error.status ?? error.kind})` : String(error));

export async function run(options: RunOptions): Promise<RunSummary> {
  const { log } = options;
  const sleep = options.sleep ?? realSleep;
  const summary: RunSummary = {
    venuesCreated: 0,
    venuesSkipped: [],
    venuesIncomplete: [],
    venuesFailed: [],
    tables: 0,
    categories: 0,
    items: 0,
    waiters: 0,
    managers: 0,
    sections: 0,
    pairingCodes: 0,
    guestOrders: 0,
    guestCalls: 0,
    guestBills: 0,
    guestSkipped: 0,
    guestFailed: 0,
    tasksCreated: 0,
    accepted: 0,
    done: 0,
    rejected: 0,
    openTasksLeft: 0,
    billRequestedTables: 0,
    needsClearingTables: 0,
    errors: [],
  };
  const taskIds = new Set<string>();
  const sessions: Session[] = [];

  const onWait = (what: string) => (seconds: number, attempt: number) =>
    log(`  rate limited (${what}): waiting ${seconds}s, retry ${attempt}`);

  // ---- admin session: one login, reused ----
  const admin = newSession(options.api);
  sessions.push(admin);
  const secret = base32Decode(options.totpSecretBase32);
  log(`Signing in as ${options.adminEmail} ...`);
  let adminLogin: LoginResult | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    adminLogin = await withRateLimitRetry(
      () => admin.client.loginAdmin({ email: options.adminEmail, password: options.adminPassword, totp: totp(secret, Date.now()) }),
      { sleep, onWait: onWait("admin login") },
    );
    if (adminLogin.ok || adminLogin.reason !== "invalid_credentials") break;
    // The server refuses a TOTP step it has already accepted for this admin: try the next step once.
    const wait = msToNextStep(Date.now()) + 1000;
    log(`  login refused; if the last run was under 30 s ago the code was a replay, waiting ${Math.ceil(wait / 1000)}s for the next step`);
    await sleep(wait);
  }
  if (!adminLogin?.ok) {
    throw new Error(
      `admin login failed (${adminLogin?.reason ?? "unknown"}); the backend needs SERVISION_SEED=true and no SERVISION_SECRET_KEY for the dev admin`,
    );
  }
  admin.setToken(adminLogin.login.token);

  const existing = new Set((await admin.client.adminListVenues()).map((v) => v.name.trim().toLowerCase()));

  // ---- venues ----
  const runs: VenueRun[] = [];
  for (const plan of options.plans) {
    if (existing.has(plan.name.trim().toLowerCase())) {
      const earlier = options.known?.find((v) => v.name.trim().toLowerCase() === plan.name.trim().toLowerCase());
      if (earlier && earlier.waiters.length > 0) {
        log(`Venue "${plan.name}" already exists: skipped`);
        summary.venuesSkipped.push(plan.name);
      } else {
        log(`Venue "${plan.name}" already exists but the credentials file has no staff for it: incomplete, skipped`);
        summary.venuesIncomplete.push(plan.name);
      }
      continue;
    }
    try {
      const venue = await setUpVenue(plan);
      runs.push(venue);
      summary.venuesCreated++;
    } catch (error) {
      log(`  FAILED "${plan.name}": ${errorText(error)}`);
      summary.venuesFailed.push(plan.name);
      summary.errors.push(`${plan.name}: ${errorText(error)}`);
    }
  }

  async function setUpVenue(plan: VenuePlan): Promise<VenueRun> {
    log(`Creating venue "${plan.name}" (${plan.tables.length} tables) ...`);
    let staffCode = plan.staffCode;
    let created: Awaited<ReturnType<Client["adminCreateVenue"]>> | null = null;
    for (let n = 2; created === null; n++) {
      try {
        created = await admin.client.adminCreateVenue({
          name: plan.name,
          staffCode,
          owner: plan.owner,
          tables: plan.tables,
        });
      } catch (error) {
        if (!(error instanceof ApiError) || error.message !== "staff_code_taken" || n > 9) throw error;
        staffCode = plan.staffCode.slice(0, 5) + n;
        log(`  staff code taken, trying ${staffCode}`);
      }
    }
    const venueId = created.venue.id;
    summary.tables += created.tables.length;
    const creds: VenueCredentials = {
      api: options.api,
      name: plan.name,
      venueId,
      staffCode: created.venue.staffCode,
      owner: {
        displayName: created.owner.displayName,
        email: created.owner.email,
        temporaryPassword: created.owner.temporaryPassword,
      },
      manager: null,
      waiters: [],
      pairingCode: null,
      tables: created.tables.map((t) => ({ name: t.name, area: t.area, seats: t.seats, qrToken: t.qrToken })),
    };
    options.credentials.push(creds);

    // Menu: dry run first, then apply.
    const csv = menuCsv(plan.menu);
    const dry = await admin.client.adminImportMenu(venueId, csv, { dryRun: true });
    if (!dry.ok) throw new Error(`menu dry run failed: ${dry.errors.map((e) => `line ${e.line}: ${e.message}`).join("; ")}`);
    log(`  menu dry run ok: ${dry.rows} rows, ${dry.categoriesToCreate} categories, ${dry.itemsToCreate} items`);
    const applied = await admin.client.adminImportMenu(venueId, csv, { dryRun: false });
    if (!applied.ok || !applied.applied) throw new Error("menu import was not applied");
    summary.categories += applied.categoriesToCreate;
    summary.items += applied.itemsToCreate;

    const run: VenueRun = {
      plan,
      venueId,
      staffCode: created.venue.staffCode,
      tables: created.tables.map((t) => ({ id: t.id, name: t.name, qrToken: t.qrToken })),
      owner: null,
      waiters: [],
      menuItems: [],
      window: new TokenWindow(),
      rng: createRng(hashSeed(options.seed, "activity", plan.name)),
    };

    if (created.owner.temporaryPassword === null) {
      log(`  owner ${created.owner.email} already existed: no password, so no staff, sections or pairing code`);
      return run;
    }
    const owner = newSession(options.api);
    sessions.push(owner);
    const ownerLogin = await withRateLimitRetry(
      () => owner.client.loginOwner({ email: created.owner.email, password: created.owner.temporaryPassword! }),
      { sleep, onWait: onWait("owner login") },
    );
    if (!ownerLogin.ok) throw new Error(`owner login failed (${ownerLogin.reason})`);
    owner.setToken(ownerLogin.login.token);
    run.owner = owner;

    // Staff, then one section per waiter.
    const userIds = new Map<string, string>();
    for (const member of plan.staff) {
      const added = await owner.client.addStaff(venueId, { displayName: member.displayName, role: member.role, pin: member.pin });
      userIds.set(member.displayName, added.userId);
      if (member.role === "manager") {
        creds.manager = { displayName: member.displayName, pin: member.pin };
        summary.managers++;
      } else {
        creds.waiters.push({ displayName: member.displayName, pin: member.pin });
        summary.waiters++;
      }
    }
    const tableIds = new Map(created.tables.map((t) => [t.name, t.id]));
    for (const section of plan.sections) {
      await owner.client.createSection(venueId, {
        name: section.name,
        userId: userIds.get(section.waiter)!,
        tableIds: section.tableNames.map((name) => tableIds.get(name)!),
      });
      summary.sections++;
    }
    const pairing = await owner.client.createPairingCode(venueId);
    creds.pairingCode = { code: pairing.code, expiresAt: pairing.expiresAt };
    summary.pairingCodes++;
    log(`  ${creds.waiters.length} waiters + 1 manager, ${plan.sections.length} sections, station pairing code (in the credentials file, valid 15 min)`);

    // Remember who the first waiters are; they sign in only when there is activity.
    run.waiters = plan.staff
      .filter((s) => s.role === "waiter")
      .slice(0, 2)
      .map((s) => ({ displayName: s.displayName, userId: userIds.get(s.displayName)!, session: newSession(options.api) }));
    return run;
  }

  // ---- activity ----
  if (options.activity > 0 && runs.length > 0) {
    await signInWaiters();
    for (let round = 1; round <= options.activity; round++) {
      for (const venue of runs) {
        if (venue.waiters.length === 0) continue;
        log(`Round ${round}/${options.activity}: ${venue.plan.name}`);
        try {
          await playRound(venue, round);
        } catch (error) {
          log(`  round failed: ${errorText(error)}`);
          summary.errors.push(`${venue.plan.name} round ${round}: ${errorText(error)}`);
        }
      }
    }
    for (const venue of runs) {
      if (venue.waiters.length === 0) continue;
      try {
        await finale(venue);
      } catch (error) {
        log(`  finale failed: ${errorText(error)}`);
        summary.errors.push(`${venue.plan.name} finale: ${errorText(error)}`);
      }
    }
  }

  // ---- what is left on the floor ----
  for (const venue of runs) {
    const reader = venue.waiters[0]?.session.client ?? venue.owner?.client;
    if (!reader) continue;
    try {
      const tables = await reader.listTables(venue.venueId);
      const open = await reader.listTasks(venue.venueId, ["open", "escalated"]);
      const billing = tables.filter((t) => t.state === "bill_requested").length;
      const clearing = tables.filter((t) => t.state === "needs_clearing").length;
      summary.openTasksLeft += open.length;
      summary.billRequestedTables += billing;
      summary.needsClearingTables += clearing;
      log(`${venue.plan.name}: ${open.length} unclaimed tasks, ${billing} tables waiting for the bill, ${clearing} needing clearing`);
    } catch (error) {
      summary.errors.push(`${venue.plan.name} summary: ${errorText(error)}`);
    }
  }

  // Sessions are revoked again; the credentials files are what stays.
  for (const session of sessions) await session.client.logout().catch(() => undefined);
  summary.tasksCreated = taskIds.size;
  return summary;

  async function signInWaiters(): Promise<void> {
    for (const venue of runs) {
      for (const waiter of venue.waiters) {
        const pin = venue.plan.staff.find((s) => s.displayName === waiter.displayName)!.pin;
        log(`Signing in ${waiter.displayName} at ${venue.plan.name} ...`);
        const login = await withRateLimitRetry(() => waiter.session.client.loginStaff({ venueCode: venue.staffCode, pin }), {
          sleep,
          onWait: onWait("staff login"),
        });
        if (!login.ok) {
          log(`  staff login failed (${login.reason}): ${waiter.displayName} sits this out`);
          summary.errors.push(`${venue.plan.name}: staff login ${waiter.displayName} ${login.reason}`);
          continue;
        }
        waiter.session.setToken(login.login.token);
        sessions.push(waiter.session);
        waiter.userId = login.login.user?.id ?? waiter.userId;
      }
      venue.waiters = venue.waiters.filter((w) => sessions.includes(w.session));
      if (venue.waiters.length === 0) continue;
      const view = await venue.waiters[0]!.session.client.guestView(venue.tables[0]!.qrToken);
      venue.menuItems = view.menu.flatMap((c) => c.items.map((i) => i.id));
    }
  }

  type Kind = "order" | "call" | "bill";

  /** One guest action on a table, unless the token has no actions left in its minute. Returns the task it created. */
  async function guest(venue: VenueRun, table: { qrToken: string; name: string }, kind: Kind): Promise<Task | null> {
    const now = Date.now();
    if (venue.window.remaining(table.qrToken, now) < 1) {
      summary.guestSkipped++;
      return null;
    }
    venue.window.record(table.qrToken, now);
    const client = venue.waiters[0]!.session.client;
    let result: GuestResult<{ task: Task }>;
    if (kind === "order") {
      const items = venue.rng.sample(venue.menuItems, venue.rng.int(1, 4));
      const lines: OrderLine[] = items.map((menuItemId) => ({ menuItemId, quantity: venue.rng.int(1, 3) }));
      result = await withRateLimitRetry(() => client.guestOrder(table.qrToken, lines), { sleep, onWait: onWait("guest") });
    } else if (kind === "call") {
      result = await withRateLimitRetry(() => client.guestCall(table.qrToken), { sleep, onWait: onWait("guest") });
    } else {
      result = await withRateLimitRetry(() => client.guestBill(table.qrToken), { sleep, onWait: onWait("guest") });
    }
    if (!result.ok) {
      summary.guestFailed++;
      log(`  ${table.name}: ${kind} refused (${result.reason})`);
      return null;
    }
    if (kind === "order") summary.guestOrders++;
    else if (kind === "call") summary.guestCalls++;
    else summary.guestBills++;
    taskIds.add(result.value.task.id);
    return result.value.task;
  }

  /** The waiter takes the task; with `finish` the waiter also marks it done. */
  async function work(venue: VenueRun, task: Task, finish: boolean): Promise<boolean> {
    const waiter = venue.rng.pick(venue.waiters);
    const accepted = await waiter.session.client.acceptTask(task.id);
    if (!accepted.ok) {
      summary.rejected++;
      return false;
    }
    summary.accepted++;
    if (!finish) return true;
    const finished = await waiter.session.client.doneTask(task.id);
    if (!finished.ok) {
      summary.rejected++;
      return false;
    }
    summary.done++;
    return true;
  }

  async function playRound(venue: VenueRun, round: number): Promise<void> {
    const { rng } = venue;
    const reader = venue.waiters[0]!.session.client;
    const states = new Map((await reader.listTables(venue.venueId)).map((t) => [t.id, t.state]));
    const eligible = venue.tables.filter(
      (t) => FREE_STATES.includes(states.get(t.id) ?? "free") && venue.window.remaining(t.qrToken, Date.now()) >= 1,
    );
    const chosen = rng.sample(eligible, Math.max(2, Math.round(eligible.length * 0.4)));
    const made: Task[] = [];
    let forced = round === 1 ? 2 : 0;
    for (const table of chosen) {
      const scenario = forced-- > 0 ? "orderBill" : rng.weighted({ order: 4, orderCall: 1.5, call: 1.5, orderBill: 2 });
      const kinds: Kind[] =
        scenario === "order" ? ["order"] : scenario === "call" ? ["call"] : scenario === "orderCall" ? ["order", "call"] : ["order", "bill"];
      for (const kind of kinds) {
        const task = await guest(venue, table, kind);
        if (task) made.push(task);
      }
    }
    // Tasks that merge into an earlier bill come back twice: count each once.
    const unique = [...new Map(made.map((t) => [t.id, t])).values()];
    // Everything but the bills first: a finished bill cancels the table's other unclaimed tasks.
    unique.sort((a, b) => Number(a.type === "bring_bill") - Number(b.type === "bring_bill"));
    for (const task of unique) {
      const fate = rng.weighted(
        task.type === "bring_bill" ? { done: 0.4, accepted: 0.25, open: 0.35 } : { done: 0.5, accepted: 0.2, open: 0.3 },
      );
      if (fate === "open") continue;
      await work(venue, task, fate === "done");
    }
    log(`  ${chosen.length} tables served, ${unique.length} tasks created`);
  }

  /** Makes sure the floor shows every kind of trouble: a table to clear, a table waiting for its bill, open tasks. */
  async function finale(venue: VenueRun): Promise<void> {
    log(`Finishing touches: ${venue.plan.name}`);
    const reader = venue.waiters[0]!.session.client;
    const tables = await reader.listTables(venue.venueId);
    const byId = new Map(venue.tables.map((t) => [t.id, t]));
    let fresh = venue.rng
      .shuffle(tables.filter((t) => FREE_STATES.includes(t.state)))
      .map((t) => byId.get(t.id)!)
      .filter((t) => venue.window.remaining(t.qrToken, Date.now()) >= 3);
    const takeFresh = () => fresh.shift();

    if (!tables.some((t) => t.state === "needs_clearing")) {
      const table = takeFresh();
      if (table) {
        await guest(venue, table, "order");
        const bill = await guest(venue, table, "bill");
        if (bill) await work(venue, bill, true);
        log(`  ${table.name}: bill brought, table needs clearing`);
      }
    }
    if (!tables.some((t) => t.state === "bill_requested")) {
      const table = takeFresh();
      if (table) {
        await guest(venue, table, "order");
        await guest(venue, table, "bill");
        log(`  ${table.name}: bill requested and left`);
      }
    }
    fresh = fresh.filter((t) => venue.window.remaining(t.qrToken, Date.now()) >= 1);
    let open = (await reader.listTasks(venue.venueId, ["open", "escalated"])).length;
    while (open < 2) {
      const table = takeFresh();
      if (!table) break;
      if (await guest(venue, table, "call")) {
        open++;
        log(`  ${table.name}: call left open`);
      }
    }
  }
}
