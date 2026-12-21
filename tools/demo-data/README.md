# Demo-data generator

Fills a local Servision backend with realistic venues, menus, staff and a little service activity, so the guest page, the staff app, the owner screens and the admin views have something to show. Local dev only: it signs in with the dev seed's admin.

Needs Node 24 or later (it runs the `.ts` files directly) and no installs: it uses the repo's `packages/api-client` through a relative import.

## What it creates

For each venue, from `--seed`:

- **Venue** with a generic Kosovo name ("Kafe Prishtina", "Restorant Te Ura", "Bar Gjilani", ...), a staff code (`KAFPRI`), and an owner (generic name, `first.last.<code>@demo.servision.test`) with the temporary password the backend generates.
- **6 to 14 tables** with 2 to 8 seats in the areas Salla (S1..), Terasa (T1..) and Bari (B1..); every table has a QR token.
- **Menu** through the admin CSV import: Kafe plus 2 to 4 of Pije freskuese, Birra, Ushqim and Ëmbëlsira, 4 to 8 items each, Albanian and English names, euro prices (makiato 1,00 to 1,50, espresso 0,80 to 1,20, birrë Peja 1,50 to 2,50, qebapa 3,50 to 5,00, ...), two items unavailable. The file uses `;` and decimal commas, is checked with a dry run first, then applied. VAT is `E` throughout except `D` for a few basic foods (bread, warm milk): `docs/18-fiscalisation.md` defines the letters but not which goods get which, so this mapping is only illustrative.
- **Staff** through the owner API: 3 to 5 waiters and one manager, with unique 4-digit PINs per venue.
- **Sections**: one per waiter, together covering every table once.
- **A station pairing code** (valid 15 minutes; create another from the owner or admin API when it lapses).

With `--activity N` it then plays N rounds of service. Per round and venue about 40 % of the free tables get guest orders (1 to 4 lines), calls and bill requests through the guest API; two waiters per venue sign in with venue code and PIN and accept some tasks, finish some, and leave the rest. After the last round it makes sure each venue has at least one table in `needs_clearing`, one in `bill_requested` and two unclaimed tasks. Nothing is deleted or overridden.

What you see afterwards: unclaimed tasks escalate by themselves (after 60 s, 120 s, 300 s for high, medium, low priority by default) and show up in the owner Alerts and the admin incidents; tables in `bill_requested` or `needs_clearing` appear as stuck after the venue's `tableAlertMinutes` (10 by default).

## Run it

The backend must run with the dev seed, because the admin's TOTP secret is only known there (`SERVISION_SEED=true`, no `SERVISION_SECRET_KEY`; see `backend/README.md`).

```sh
export PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"   # non-interactive shells
node tools/demo-data/generate.ts --dry-run --venues 2 --seed 1          # plan only, no requests
node tools/demo-data/generate.ts --api http://127.0.0.1:18080 --venues 3 --activity 3 --seed 42
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--api <url>` | `http://127.0.0.1:8080` | backend base URL; only `localhost`, `*.localhost`, `127.0.0.0/8` and `::1` are accepted unless `--allow-remote` |
| `--allow-remote` | off | allow another host, over https only (the tool signs in as admin and creates accounts: do not point it at a real system) |
| `--venues <n>` | 3 | venues to create (1 to 50) |
| `--activity <n>` | 0 | rounds of guest and staff activity; 0 = none |
| `--seed <n>` | 1 | seed for names, prices, PINs and the activity choices |
| `--dry-run` | off | print the plan (venues, tables, staff, sections, each menu as CSV) and make no request |
| `--out <dir>` | `tools/demo-data/out` | where the credentials go; a warning is printed for any other place, because only `out/` is git-ignored |
| `--admin-email`, `--admin-password`, `--totp-secret` | the dev seed's | another admin (Base32 secret) |

The same seed gives the same plan, and `--venues 4` starts with the same venues as `--venues 2`. Server-side ids, timestamps and temporary passwords are of course the server's.

## Credentials

Written to `tools/demo-data/out/credentials.local.json` and `credentials.local.md` (mode 0600, git-ignored through `tools/demo-data/.gitignore`): per venue its backend URL, name, id, staff code, owner e-mail and temporary password, waiter and manager names with PINs, the pairing code and every table's QR token. The terminal only gets a note pointing at the file: no temporary passwords and no pairing codes are printed. Sign in as owner with `POST /api/auth/owner`, as staff with the staff code and a PIN.

Later runs add to the file: a venue created again replaces its entry, the others stay (entries are keyed by backend URL and name). The files are written through a 0600 temp file and renamed, so they are never half written. If an existing `credentials.local.json` does not parse the tool refuses to run, before it creates anything, and asks you to move the file aside: it may hold owner passwords that cannot be fetched again.

## Limits and re-running

- **Idempotent by name.** A venue whose name is already in `GET /api/admin/venues` is skipped and reported, so re-running with the same arguments creates nothing new and does not fail. It also does no activity for it (the QR tokens and passwords of an earlier run are in the credentials file, not asked for again). If the venue exists on the backend but the credentials file has no staff for it (file deleted, or the earlier run died half way), it is reported as "incomplete" instead of "skipped": there is nothing to sign in with. Use another `--seed` for different venues. A staff code that is already taken gets a digit instead.
- **Login limits.** One session per user, reused: one admin login, one owner login per venue, two waiter logins per venue. When the per-address limit (10 a minute) answers 429 the tool waits the `Retry-After` and goes on; a 5-per-minute guest limit per QR token is counted on our side so actions are skipped rather than refused.
- **TOTP replay.** The backend accepts each 30-second step once per admin. Run again within 30 seconds and the first login is refused; the tool waits for the next step and retries once.
- Sessions it opened are signed out at the end.

## Reset

There is no delete in the API. For a clean slate start the backend on a new database:

```sh
SERVISION_SEED=true SERVISION_HTTP_PORT=18080 SERVISION_DB_NAME=servision_demo2 mvn -f backend/pom.xml exec:java
```

and delete `tools/demo-data/out/` (its passwords belong to the old database).

## Tests

```sh
npx vitest run tools/demo-data
```

Covers the API host guard, the atomic 0600 credentials writes and the refusal to replace an unreadable file, the seeded generator, TOTP against the RFC 6238 vectors, the menu CSV (parsed with the backend's rules), plan invariants (unique PINs and staff codes, sections cover the tables), the retry helper with fake timers and the per-token window.

## Files

`generate.ts` (command line), `run.ts` (the API calls), `plan.ts` (plan and CSV), `catalog.ts` (names and menu catalogue), `rng.ts`, `totp.ts`, `retry.ts`, `credentials.ts`, `guard.ts` (API host and output directory checks), `store.ts` (reading and atomically writing the credentials file).
