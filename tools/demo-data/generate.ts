// Demo-data generator for the Servision backend. See README.md.
//
//   node tools/demo-data/generate.ts --api http://127.0.0.1:18080 --venues 3 --activity 3 --seed 42 [--dry-run]

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { mergeCredentials, renderCredentialsMarkdown, venueApi, type VenueCredentials } from "./credentials.ts";
import { checkApiUrl, isInside } from "./guard.ts";
import { menuCsv, planDemo, planSummary, type VenuePlan } from "./plan.ts";
import { run } from "./run.ts";
import { readCredentialsFile, writeFileAtomic } from "./store.ts";
import { DEV_TOTP_SECRET_BASE32 } from "./totp.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

const USAGE = `Usage: node tools/demo-data/generate.ts [options]

  --api <url>            backend base URL (default http://127.0.0.1:8080); only localhost, *.localhost,
                         127.0.0.0/8 and ::1 unless --allow-remote
  --allow-remote         allow another host (https only)
  --venues <n>           venues to create (default 3, 1 to 50)
  --activity <n>         rounds of guest and staff activity (default 0 = none)
  --seed <n>             seed for names, prices and the plan (default 1)
  --dry-run              print the plan; no request is made
  --out <dir>            where the credentials go (default tools/demo-data/out)
  --admin-email <e>      default ops@servision.test (dev seed)
  --admin-password <p>   default ops-admin-dev (dev seed)
  --totp-secret <base32> default the RFC 6238 test key (dev seed)
  -h, --help
`;

function intOption(value: string | undefined, name: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`--${name} must be a whole number from ${min} to ${max}`);
  }
  return n;
}

function printPlan(plans: readonly VenuePlan[]): void {
  for (const plan of plans) {
    const s = planSummary(plan);
    console.log(`\n=== ${plan.name} (staff code ${plan.staffCode}) ===`);
    console.log(`Owner: ${plan.owner.displayName} <${plan.owner.email}>`);
    console.log(`Tables (${s.tables}): ${plan.tables.map((t) => `${t.name}/${t.area}/${t.seats}`).join(", ")}`);
    console.log(`Staff (${s.waiters} waiters + 1 manager):`);
    for (const m of plan.staff) console.log(`  ${m.role.padEnd(8)} ${m.displayName.padEnd(24)} PIN ${m.pin}`);
    console.log("Sections:");
    for (const sec of plan.sections) console.log(`  ${sec.name.padEnd(14)} ${sec.waiter}: ${sec.tableNames.join(", ")}`);
    console.log(`Menu (${s.items} items), CSV for the admin import:`);
    console.log(
      menuCsv(plan.menu)
        .trimEnd()
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n"),
    );
  }
  console.log(`\nDry run: ${plans.length} venues planned, nothing was sent.`);
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      api: { type: "string" },
      "allow-remote": { type: "boolean", default: false },
      venues: { type: "string" },
      activity: { type: "string" },
      seed: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      out: { type: "string" },
      "admin-email": { type: "string" },
      "admin-password": { type: "string" },
      "totp-secret": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const venues = intOption(values.venues, "venues", 3, 1, 50);
  const activity = intOption(values.activity, "activity", 0, 0, 100);
  const seed = intOption(values.seed, "seed", 1, 0, 4294967295);
  let api: string;
  try {
    api = checkApiUrl(values.api ?? "http://127.0.0.1:8080", values["allow-remote"]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const plans = planDemo({ venues, seed });

  if (values["dry-run"]) {
    printPlan(plans);
    return 0;
  }

  const defaultOut = join(HERE, "out");
  const outDir = values.out ?? defaultOut;
  if (!isInside(outDir, defaultOut)) {
    console.warn(
      `Warning: ${outDir} is outside tools/demo-data/out, which is the only directory git ignores. ` +
        `The credentials files (owner passwords, PINs) could be committed from there.`,
    );
  }
  const jsonPath = join(outDir, "credentials.local.json");
  const mdPath = join(outDir, "credentials.local.md");
  // Before anything is created: an unreadable file must not be replaced, it may hold passwords nobody can fetch again.
  let previous;
  try {
    previous = readCredentialsFile(jsonPath);
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\nNothing was created.`);
    return 1;
  }
  const credentials: VenueCredentials[] = [];
  const started = Date.now();
  console.log(`Servision demo data: ${venues} venues, ${activity} activity rounds, seed ${seed}, ${api}`);

  let summary;
  let writeFailed = false;
  try {
    summary = await run({
      api,
      plans,
      seed,
      activity,
      adminEmail: values["admin-email"] ?? "ops@servision.test",
      adminPassword: values["admin-password"] ?? "ops-admin-dev",
      totpSecretBase32: values["totp-secret"] ?? DEV_TOTP_SECRET_BASE32,
      log: (line) => console.log(line),
      credentials,
      known: previous?.venues.filter((v) => venueApi(v, previous) === api) ?? [],
    });
  } catch (error) {
    console.error(`\nFailed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    if (credentials.length > 0) {
      try {
        const merged = mergeCredentials(previous, {
          generatedAt: new Date().toISOString(),
          api,
          seed,
          venues: credentials,
        });
        writeFileAtomic(jsonPath, JSON.stringify(merged, null, 2) + "\n");
        writeFileAtomic(mdPath, renderCredentialsMarkdown(merged));
        console.log(`\nCredentials (owner temporary passwords, PINs, pairing codes) written to:\n  ${jsonPath}\n  ${mdPath}`);
      } catch (error) {
        // The passwords exist only in memory now; say so loudly.
        console.error(`\nCOULD NOT WRITE THE CREDENTIALS FILES: ${error instanceof Error ? error.message : String(error)}`);
        writeFailed = true;
      }
    }
  }

  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(`
Summary (${seconds}s)
  venues created:        ${summary.venuesCreated}
  venues skipped:        ${summary.venuesSkipped.length}${summary.venuesSkipped.length ? ` (${summary.venuesSkipped.join(", ")}: already exist)` : ""}
  venues incomplete:     ${summary.venuesIncomplete.length}${summary.venuesIncomplete.length ? ` (${summary.venuesIncomplete.join(", ")}: exist, but no staff in the credentials file)` : ""}
  venues failed:         ${summary.venuesFailed.length}
  tables:                ${summary.tables}
  menu categories:       ${summary.categories}
  menu items:            ${summary.items}
  waiters / managers:    ${summary.waiters} / ${summary.managers}
  sections:              ${summary.sections}
  station pairing codes: ${summary.pairingCodes} (in the credentials file)
  guest orders:          ${summary.guestOrders}
  guest calls:           ${summary.guestCalls}
  guest bill requests:   ${summary.guestBills}
  guest actions skipped: ${summary.guestSkipped} (token limit), refused: ${summary.guestFailed}
  tasks created:         ${summary.tasksCreated}
  accepted / done:       ${summary.accepted} / ${summary.done}  (rejected: ${summary.rejected})
  open tasks left:       ${summary.openTasksLeft}
  tables bill_requested: ${summary.billRequestedTables}
  tables needs_clearing: ${summary.needsClearingTables}`);
  if (writeFailed) return 1;
  if (summary.errors.length > 0) {
    console.error(`\n${summary.errors.length} error(s):\n  ${summary.errors.join("\n  ")}`);
    return 1;
  }
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
