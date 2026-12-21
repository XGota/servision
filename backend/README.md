# Servision backend

Java 21 or newer, Maven, Pekko typed actors + Pekko HTTP (Java DSL), Flyway, PostgreSQL, HikariCP, Jackson.

What it does: the read endpoints the staff app needs, the task accept and done paths, the guest QR API (orders, calls, bills), owner table overrides, escalation timers and a per-venue WebSocket feed.
Identity: owner, staff and admin logins, bearer sessions, roles per venue, a session filter on every non-guest route and first-message WebSocket auth (see "Auth"), the owner APIs (menu, staff, sections, settings, Today, Alerts, QR) and station pairing (see "Owner APIs"), and the platform admin APIs (see "Admin APIs"). CORS is answered only for an explicit allow-list.
Also: guest idempotency keys, trusted proxies for the limiters, `greet` and `clear` tasks, password change and reset, re-enabling users and members, and UUIDv7 event ids (see the sections below).
Station sync: the station sync API, the cloud's copy of bills, payments, fiscal receipts and shifts, the data a station reads down, and Expo push tokens with push notifications for waiters (see "Station sync", "Bills and fiscal receipts" and "Push notifications"). A station event with a NUL character in its text, or an `occurredAt` outside 2000-01-01 to now + 1 day, is refused on its own without blocking the others.

## Run it

Needs Postgres on `localhost:5432` (local default: OS user, no password).

```sh
# a JDK 21 or newer; set JAVA_HOME if it isn't the default
# export JAVA_HOME=/path/to/jdk

# with the dev seed (Kafe Liria, 8 tables, 2 waiters, a menu, 3 open tasks)
SERVISION_SEED=true mvn -f backend/pom.xml exec:java

# without the seed (empty schema)
mvn -f backend/pom.xml exec:java
```

On start the server creates the `servision` database if it is missing, runs the Flyway migrations
(plus the seed when `SERVISION_SEED=true`) and listens on `http://127.0.0.1:8080`.
**Warning: `SERVISION_SEED=true` loads dev seed data with publicly known demo credentials (see "Dev credentials") and a fixed, public encryption key. Never set it in production or on any database that holds real data.**
Stop it with Ctrl-C. To reset the seed data, drop the database and start again.
The seed is a repeatable Flyway migration with `on conflict do nothing`. Flyway re-runs it only when `R__dev_seed.sql` changes (or the first time a database is seeded); it then re-inserts seed rows deleted by hand, but never overwrites rows that exist (the English menu names and the sections added in V5 are filled in the same way: `on conflict … do update … coalesce`, so a database seeded earlier gains them without losing edits). A plain restart puts nothing back.

| Variable | Default |
| --- | --- |
| `SERVISION_HTTP_HOST` | `127.0.0.1` |
| `SERVISION_HTTP_PORT` | `8080` |
| `SERVISION_SEED` | unset (set to `true` to apply `db/seed`). **Development only, never set it in production** (see the warning under "Run it") |
| `SERVISION_SECRET_KEY` | required unless `SERVISION_SEED=true`: Base64 of 32 random bytes (`openssl rand -base64 32`); encrypts TOTP secrets at rest. With the dev seed and no key a fixed, public dev key is used and a warning is printed. The server refuses to start otherwise |
| `SERVISION_SESSION_DAYS` | `30` (owner, manager and staff session lifetime, absolute) |
| `SERVISION_ADMIN_SESSION_HOURS` | `12` (admin sessions, absolute) |
| `SERVISION_DB_NAME` | `servision` |
| `PGHOST`, `PGPORT` | `localhost`, `5432` |
| `PGUSER`, `PGPASSWORD` | OS user, empty (CI: `postgres` / `postgres`) |
| `SERVISION_CORS_ORIGINS` | unset (no CORS headers). Comma-separated exact origins, e.g. `http://localhost:5173`; they may call `/api/*` from a browser (preflight answered, `Retry-After` exposed) |
| `SERVISION_TRUSTED_PROXIES` | unset (`X-Forwarded-For` ignored). Comma-separated CIDRs or single addresses of the reverse proxies whose `X-Forwarded-For` is believed, e.g. `127.0.0.1,10.0.0.0/8` (see "Login limits"). A malformed entry stops the server from starting |
| `SERVISION_ESCALATION_MS_HIGH` | `60000` (ms until a high-priority task escalates one level; a venue can override it in its settings) |
| `SERVISION_ESCALATION_MS_MEDIUM` | `120000` |
| `SERVISION_ESCALATION_MS_LOW` | `300000` |
| `SERVISION_EXPO_PUSH` | unset. Only the exact value `true` switches the real Expo sender on; otherwise no push request is ever made (see "Push notifications") |
| `SERVISION_EXPO_PUSH_URL` | `https://exp.host/--/api/v2/push/send` |
| `SERVISION_EXPO_PUSH_ACCESS_TOKEN` | unset (sent as `Authorization: Bearer …` when set; Expo's "enhanced push security") |

Android emulators reach the host at `http://10.0.2.2:8080`; bind to `127.0.0.1` is enough for that.

## Tests

```sh
mvn -f backend/pom.xml verify
```

The integration tests (`*IT`, failsafe) are `ApiIT` (the first one), `GuestIT`, `CorsIT`, `StaffIT`, `EscalationIT`, `WebSocketIT`, `VisitIT` and `MigrationIT`, plus `StrandedTasksIT`, `TaskListIT` and `QrVisitsIT` (reopened tasks, bounded task list, QR visit cap and guest answer shape), plus `IdempotencyIT`, `TaskFlowIT`, `AccountsIT` and `ProxyTrustIT` (guest idempotency, task flow, accounts, proxy trust), plus `AuthIT` and `WebSocketAuthIT` (identity), `LoginFloodIT` (login limits), `MenuIT`, `StaffAdminIT`, `SettingsIT`, `TodayAlertsIT`, `StationIT` and `ManagementAccessIT` (owner APIs and pairing; its admin table checks every `/api/admin` route against 401 and 403 for each kind of session), `AdminApiIT` (admin APIs) and the unit tests `PasswordsTest`, `TotpTest`, `SecretBoxTest`, `LoginPoolTest`, `LoginLimiterTest`, `MenuCsvTest`, `UuidsTest` and `TrustedProxiesTest`, plus `StationSyncIT`, `BillsSchemaIT`, `PushIT` and the unit test `ExpoPushSenderTest`. They create the `servision_test` database if missing, reset it
with Flyway clean + migrate + seed before every test, and start the server on a random free port (the new ones with their own
`Settings`: millisecond escalation timers, a fake rate-limit clock, a short ping interval). They always use `servision_test` (never `SERVISION_DB_NAME`), because it wipes the database.

## Seeded ids

Fixed so the mobile app can hard-code them.

| What | Id |
| --- | --- |
| Venue "Kafe Liria", Prishtinë | `00000000-0000-4000-8000-000000000001` |
| Waiter Arta (user id) | `00000000-0000-4000-8000-000000000101` |
| Waiter Blerim | `00000000-0000-4000-8000-000000000102` |
| Areas Salla / Terasa | `...000000000011` / `...000000000012` |
| Sections Salla (Arta, T1-T5) / Terasa (Blerim, T6-T8) | `...000000000601` / `...000000000602` |
| Tables T1..T8 | `00000000-0000-4000-8000-00000000020{1..8}` |
| Task: call at T3 (high) | `00000000-0000-4000-8000-000000000501` |
| Task: bring_bill at T5 (high) | `00000000-0000-4000-8000-000000000502` |
| Task: confirm_order at T2 (medium) | `00000000-0000-4000-8000-000000000503` |

### QR tokens

The guest URL carries the table's QR token. Random 32-hex-character tokens are generated for every table (V2 backfills existing ones); the dev seed gives its tables fixed tokens:

| Table | Token |
| --- | --- |
| T1..T8 | `liria-t1` .. `liria-t8` |

Rotating a token is `update dining_table set qr_token = ... where id = ...`; the old token stops resolving at once. The seed re-applies the `liria-t*` tokens whenever `R__dev_seed.sql` changes, so a rotated seeded token comes back then. A database seeded before V2 gets random tokens from V2 and the `liria-t*` ones from the next seed run.

Seeded table states: T1 free, T2 ordered, T3 attended, T4 seated, T5 bill_requested, T6 away, T7 needs_clearing, T8 free.
T1-T5 are in area Salla, T6-T8 in Terasa.

## API

All ids are UUIDs. JSON is camelCase. Timestamps are ISO-8601 UTC.

### `GET /health`

`200 {"status":"ok"}`

### `GET /api/venues/{venueId}/tables`

`200` array ordered by area, then table. Needs a role at the venue, or a station session of that venue (read only): `403 {"error":"forbidden"}` otherwise, including for another venue's station and for an unknown venue id (the answer reveals nothing about which venues exist).

```json
{"id":"…","name":"T3","areaId":"…","area":"Salla","seats":4,"state":"attended","since":"2026-10-31T09:14:15.805175Z"}
```

`state` is one of `free, seated, attended, ordered, bill_requested, away, needs_clearing`.

### `GET /api/venues/{venueId}/tasks?status=open`

Same access as the table list: a member, or a station session of that venue; another venue is `403`.

Highest priority first, then newest first. `status` is a comma-separated list of
`open, accepted, done, escalated, cancelled, merged` and defaults to `open`
(use `status=open,escalated` for everything still unclaimed). `400 {"error":"invalid_status"}` otherwise.

The list is bounded: `limit` (default 200, clamped to 1..500; `400 invalid_limit` when not a number). `before` (exclusive) and
`since` (inclusive) are ISO-8601 instants bounding `createdAt` (`400 invalid_cursor` otherwise). A list of finished statuses only
(`done`, `cancelled`, `merged`) is newest first, so it pages: pass the last task's `createdAt` as `before` **and its `id` as `beforeId`** (`400 invalid_cursor` when not a UUID). Tasks made by one request share a `createdAt`, so the cursor is the pair (`createdAt`, `id`), ordered `createdAt` desc, `id` desc; `before` alone stays an exclusive bound on `createdAt`. The answer is still a
plain array, so callers that send none of these parameters work as before (capped at 200).

```json
{"id":"…","venueId":"…","tableId":"…","tableName":"T3","type":"call","priority":"high","status":"open",
 "escalationLevel":0,"createdAt":"…","acceptedBy":null,"acceptedAt":null}
```

`type`: `greet, confirm_order, call, bring_bill, clear`. `priority`: `high, medium, low`.
`escalationLevel` is 0..3. `doneAt` and `doneBy` are set once the task is done (null before).

### `POST /api/tasks/{taskId}/accept`

No body is read: the acting user is the session's user. Needs a role at the task's venue.

| Status | Body |
| --- | --- |
| 200 | the updated task (same shape as above, `status":"accepted"`) |
| 409 | `{"error":"already_accepted","acceptedBy":"<uuid>"}`: the task is not `open` or `escalated` |
| 404 | `{"error":"task_not_found"}` |
| 401 / 403 | no valid session / no role at the task's venue |

All writes for a venue (accepts, done, guest actions, overrides, escalation steps) go through one `TaskRouter` actor
per venue (spawned by `VenueRegistry` on the blocking dispatcher). SQL updates are conditional (`status = ...`) and
table rows are locked as a second guard, so two simultaneous accepts give exactly one 200 and one 409.

### `POST /api/tasks/{taskId}/done`

No body is read. Only from `accepted`, and only by the user who accepted it (the session's user).

| Status | Body |
| --- | --- |
| 200 | the task with `"status":"done"`, `doneAt`, `doneBy` |
| 409 | `{"error":"not_accepted","status":"open","acceptedBy":null}`: not in `accepted` (still open or escalated, or already done) |
| 409 | `{"error":"accepted_by_other","status":"accepted","acceptedBy":"<uuid>"}` |
| 404 | `{"error":"task_not_found"}` |
| 401 / 403 | no valid session / no role at the task's venue |

Finishing a `greet` task moves a `seated` table to `attended` (event `staff.greeted`; any other state is left alone). Finishing a `clear` task moves a `needs_clearing` table to `free` (event `staff.cleared`, the visit ends) provided the task is from the table's current `needs_clearing` stop (a `clear` left over from an earlier party changes nothing). Finishing a `bring_bill` task also creates a `clear` task (low) for the table it has just moved to `needs_clearing`, and moves its table to `needs_clearing` (when the diagram allows it from the table's
current state), closes the table's tab and ends the visit (see "Visits" below). Events `staff.bill_brought` and
`staff.guests_left` are written. A bill that belongs to an earlier visit of the table (one left accepted when the table
was reset) can still be marked done, but changes nothing about the table.

### `POST /api/tables/{tableId}/state`

Owner override. Body `{"state":"free"}`; the session user must be `owner` or `manager` of the table's venue (`403 {"error":"forbidden"}` otherwise, e.g. for a waiter or another venue's owner). Audited as `table.override`.
`state` is one of `free, seated, attended, ordered, bill_requested, needs_clearing`. It may break the diagram's rules;
that is the point of an override. `away` is not accepted (it needs a state to come back to).

| Status | Body |
| --- | --- |
| 200 | the table (same shape as in the tables list); a request for the current state changes nothing |
| 422 | `{"error":"invalid_state"}` |
| 404 | `{"error":"table_not_found"}` |
| 400 | `{"error":"invalid_body"}` |
| 401 / 403 | no valid session / not owner or manager of the venue |

Writes a `staff.override` event (`payload` has `from` and `to`). Overriding to `free` or `needs_clearing` ends the visit (see "Visits" below).

### Auth

Every route except `/health`, `/api/guest/**` and `POST /api/auth/{owner,staff,admin}` needs `Authorization: Bearer <token>` (scheme
case-insensitive). The filter wraps all of `/api`, so even undeclared paths answer `401 {"error":"unauthorized"}` (with `WWW-Authenticate: Bearer`)
without a session; `Routes.ENDPOINTS` lists the table and `AuthIT` checks it. Wrong role or venue is `403 {"error":"forbidden"}`.

Tokens are 32 random bytes, base64url (43 characters), shown once; only their SHA-256 is stored. Sessions expire (30 days for user and staff,
12 hours for admin, absolute), can be revoked, and are cut off at once when the user is disabled. Passwords and PINs are PBKDF2-HMAC-SHA256
(310000 iterations, 16-byte random salt), stored as `pbkdf2-sha256$<iterations>$<salt>$<hash>` and compared in constant time.
TOTP secrets are AES-256-GCM encrypted with `SERVISION_SECRET_KEY`.

| Endpoint | Body | Session |
| --- | --- | --- |
| `POST /api/auth/owner` | `{"email","password"}` (e-mail case-insensitive; owners, managers, anyone with a password) | `kind` `user`, all memberships |
| `POST /api/auth/staff` | `{"venueCode","pin"}` (code case-insensitive, PIN 4 to 6 digits) | `kind` `staff`, limited to that venue |
| `POST /api/auth/admin` | `{"email","password","totp"}` (6-digit RFC 6238 code, +-1 step) | `kind` `user`, `admin` true, 12 h |
| `POST /api/auth/logout` | none; needs the session | `204`, session revoked, its sockets closed |
| `GET /api/me` | | the current session |

`200` of a login (`/api/me` returns the same without `token`):

```json
{"token":"Zq1…43 chars","session":{"kind":"user","admin":false,"venueId":null,"expiresAt":"2026-11-30T12:00:00Z"},
 "user":{"id":"…","displayName":"Drita","email":"drita@kafeliria.test","isAdmin":false},
 "memberships":[{"venueId":"…","venueName":"Kafe Liria","role":"owner"}],
 "sections":[{"id":"…","venueId":"…","name":"Salla","tableIds":["…","…"]}]}
```

`role` is `owner`, `manager` or `waiter`. `sections` are the groups of tables assigned to this user (see "Sections"), at the venues the session holds; empty for owners without one and for stations. A disabled membership is not listed. `session.venueId` is set for staff and station sessions; a station session has `user` null and no memberships.

`station` is null except in a station session, where it names the paired station and its venue: `"station":{"id":"…","name":"Bar","venueId":"…","venueName":"Kafe Liria"}`. It is information only and grants nothing: `memberships` stays empty, so a station has no role at any venue. (`id` and `name` are null for a station session that has no station row, which only tests create. Login responses do not carry `station`; a station gets its session from pairing.)
The owner endpoint never gives an admin session. Roles: any member reads tables and tasks and accepts and finishes tasks; table override needs `owner` or `manager`.
A `station` session can open the WebSocket of its venue, call `GET /api/me`, read `GET /api/venues/{its venue}/tables`, `.../tasks`, `.../menu` and `.../config` (same responses as for members) and sync events (see "Station sync"); every other route is `403` for it, as are those two for any other venue (stations are paired with a one-time code, see "Station pairing"). `ManagementAccessIT` has one table of every `SESSION` route in `Routes.ENDPOINTS` and checks the station column (the sync route, which only a station may call, has its own table there and is exercised in `StationSyncIT`).

Errors: `400 {"error":"invalid_body"}` (missing fields); `401 {"error":"invalid_credentials"}` for an unknown account, wrong password, wrong or replayed TOTP code,
wrong or unknown PIN or venue code, or a disabled user (one identical body, so nothing reveals which); `429 {"error":"locked","retryAfter":<s>}` with `Retry-After`.

Lockout: 5 failures within 15 minutes from one client address lock the subject for that address for 5 minutes from the last failure, even for the right credentials; other addresses are not affected. The subject is the e-mail
(owner and admin logins share it) or, for staff, the venue code, because the PIN alone picks the person. So five wrong PINs from one phone lock the venue's staff
login for that phone only; a ceiling of 50 failures within 15 minutes across all addresses locks the subject for everyone (a guess spread over many addresses). The client address is the one the login limiter uses (trusted proxies apply), IPv6 taken by its /64 (each attempt is stored with the subject and the address in separate `login_attempt` columns, so nothing a user types can pose as the other part; an e-mail, password, venue code, PIN or TOTP code with a control character is `400 invalid_body`); PINs are unique within a venue: setting one that another active member has is a `409 pin_in_use` and changes nothing (see "Staff"). Unknown e-mails and codes lock the same way. A TOTP code
is rejected if its step is not newer than the last one accepted for that admin (replay).

Audit: `audit_log` (`at`, `actor_user_id`, `action`, `venue_id`, `details` jsonb) records `login.success`, `login.failure` (with `method`, `subject`
and a `reason` that is never returned to the caller), `login.locked`, `logout` and `table.override`. Passwords, PINs, codes and tokens are never logged.

#### Dev credentials (seed only)

| Who | Login |
| --- | --- |
| Owner Drita (`…0103`) | `POST /api/auth/owner` `drita@kafeliria.test` / `liria-owner-dev` |
| Waiter Arta (`…0101`) | `POST /api/auth/staff` venue code `LIRIA`, PIN `1234` |
| Waiter Blerim (`…0102`) | venue code `LIRIA`, PIN `5678` |
| Admin ops (`…0901`) | `POST /api/auth/admin` `ops@servision.test` / `ops-admin-dev` + TOTP |

The admin's TOTP secret is the RFC 6238 test key, Base32 `GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ` (add it to any authenticator app). The seeded copy is encrypted
with the fixed dev key, so it only works with `SERVISION_SEED=true` and no `SERVISION_SECRET_KEY`. The current code:

```sh
mvn -q -f backend/pom.xml compile exec:java -Dexec.mainClass=ks.servision.backend.Totp
```

(`-Dexec.args=<BASE32>` for another secret.) Example:

```sh
curl -s localhost:8080/api/auth/staff -d '{"venueCode":"LIRIA","pin":"1234"}'
curl -s localhost:8080/api/me -H "Authorization: Bearer $TOKEN"
```

### Login limits

Password and PIN hashing is slow, so a flood of logins must not be able to starve real ones, and the limits must not reveal which accounts exist. Every login (`/api/auth/owner|staff|admin`) passes the same gates, **before the account is looked up and before any hashing, identically for real and made-up e-mails and venue codes**:

- **Limiter (`LoginLimiter`, in memory per process):** a per-client-address token bucket (burst 10, refilling 10 a minute), which every attempt takes a token from, and a global one (burst 30, refilling 10 a second), which is only looked at up front and is charged for **failed** logins (always, even when it is empty: the balance may go negative down to about minus the burst, so the debt carries forward), so successful logins cannot be used to drain it and lock everyone out. Both answer `429 {"error":"rate_limited"}` with `Retry-After`; nothing in the answer says which bucket or which subject. The address bucket is checked first, so refused attempts never reach the global one: a single address can cause at most its 10 failures a minute, and it takes many addresses to drain the global bucket. The client address, trusted proxies included, is also what the lockout and the password change use. The per-address table holds at most 10,000 addresses (least recently used are forgotten). A venue where more than 10 staff sign in from one wifi address within a minute should expect some `429`s with a few seconds of `Retry-After`.
- **Pool (`LoginPool`):** 4 threads and a queue of 64. A full queue is `503 {"error":"busy"}` with `Retry-After: 5`. Work that waited more than 8 s in the queue is dropped unrun (its request has timed out) and also answers 503.
- **Lockout:** per subject, as described under "Auth" (5 failures from one address lock an e-mail or venue code for that address for 5 minutes; 50 from all addresses lock it for everyone). It is separate. The limiter keys IPv6 addresses by /64.

The client address, for these limiters and the pairing one, is the TCP peer (`remote-address-attribute`). Behind a reverse proxy every client would share the proxy's address, so `SERVISION_TRUSTED_PROXIES` (CIDRs, IPv4 or IPv6, a bare address is one host) names the proxies whose `X-Forwarded-For` is believed. **Only when the TCP peer is in that list** is the header read, from the right: each trusted proxy appends the address it saw, so the last hop that is not itself a trusted proxy is the client; anything to its left is the client's own claim and is ignored. A hop that is not an IP address, or an untrusted peer, falls back to the peer; if every hop is trusted the leftmost is used. Several `X-Forwarded-For` headers count as one list. Without the variable the header is never used, so it cannot be used to dodge a limit (the global bucket still bounds hashing). Tests use `Settings.withLoginLimits` (`Settings.withoutEscalation()` relaxes the per-address bucket so a test can sign in many times).

### Owner APIs

Under `/api/venues/{venueId}`, all behind the session filter and listed in `Routes.ENDPOINTS`. Roles: any member reads the menu and sections; **owners and managers** manage; a few actions are **owner only** (adding, re-PINning or disabling a manager, pairing codes, revoking stations). A waiter, a station (which only reads tables, tasks, menu and config, and syncs events; see "Station sync") and another venue's owner get `403 {"error":"forbidden"}` (also for an unknown venue). `400 {"error":"invalid_body"}` is a body that is not a JSON object; a bad field is `422 {"error":"invalid_<field>"}` (`invalid_nameSq`, `invalid_priceE4`, `invalid_vatLetter`, `invalid_pin`, ...). Every management action is audited (`audit_log`: actor, `action`, venue, details; never PINs, codes or tokens). `PUT` bodies are partial: absent fields stay, an explicit `null` clears the nullable ones.

#### Menu

`GET /menu` (any member) lists categories and their items in menu order, unavailable items included, deleted ones left out:

```json
{"categories":[{"id":"…","nameSq":"Kafe","nameEn":"Coffee","sortOrder":1,"items":[
  {"id":"…","categoryId":"…","nameSq":"Makiato","nameEn":"Macchiato","priceE4":10000,"vatLetter":"E","available":true,"sortOrder":1}]}]}
```

| Endpoint | Body | Answer |
| --- | --- | --- |
| `POST /menu/categories` | `{"nameSq","nameEn"?,"sortOrder"?}` | `201` category (no `items`) |
| `PUT /menu/categories/{id}` | any of the same | `200` category; `404 category_not_found` |
| `DELETE /menu/categories/{id}` | | `204`; hides the category and its items |
| `POST /menu/items` | `{"categoryId","nameSq","nameEn"?,"priceE4","vatLetter","available"?,"sortOrder"?}` | `201` item |
| `PUT /menu/items/{id}` | any of the same (a category move included) | `200` item; `404 item_not_found` |
| `DELETE /menu/items/{id}` | | `204` |

`priceE4` is gross, an integer 0 to 100000000 (EUR 0.0001 units, 10000 = 1,00 EUR); `vatLetter` is `A`, `C`, `D` or `E`; names are at most 80 characters. `nameSq` is what the guest page shows (`name` in the guest API). A delete hides (`deleted_at`, and `available = false`) and never removes, because order lines keep their own name and price; a deleted item cannot be edited or restored. `422 invalid_categoryId` for a category of another venue or a deleted one. Audit: `menu.category_create|update|delete`, `menu.item_create|update|delete`.

#### Staff

```json
{"userId":"…","displayName":"Arta","email":null,"phone":null,"role":"waiter","hasPin":true,"disabled":false,"createdAt":"…"}
```

| Endpoint | Body | Answer |
| --- | --- | --- |
| `GET /staff` | | `200` members: owners first, then managers, then waiters; disabled ones included |
| `POST /staff` | `{"displayName","phone"?,"role":"waiter"\|"manager","pin"}` | `201` member. A manager needs an owner (`403`) |
| `PUT /staff/{userId}/pin` | `{"pin"}` | `200` member |
| `POST /staff/{userId}/disable` | none | `200` member (`disabled: true`); repeating it is a no-op |
| `POST /staff/{userId}/enable` | none | `200` member. Clears `membership.disabled_at` and **discards the member's PIN** (`hasPin: false`; set a new one with `PUT .../pin`), because another active member may have taken the same PIN meanwhile and two matches would lock both out. They are not put back into a section. `409 user_disabled` when the platform disabled the user; `409 cannot_modify_owner`; a manager may re-enable waiters only; enabling an active member changes nothing. Audited as `staff.enable` |

PINs are 4 to 6 digits and **unique among the active members of the venue**: a PIN another active member already has is `409 {"error":"pin_in_use"}` before anything is written (checked by verifying against the venue's hashes under a per-venue lock; a member may set their own current PIN again, and a disabled member's PIN is free). Other errors: `404 staff_not_found` (including other venues' users), `409 cannot_modify_owner` (owners are never changed here), `409 staff_limit` (60 members), `403` when a manager tries to touch a manager, `409 staff_disabled` for a PIN on a disabled member. A new member has no e-mail or password and signs in with the venue code and PIN; a manager signs in the same way and holds the `manager` role.

Disabling also returns the tasks the member had accepted to `open` (nobody else could finish them), but only those of a visit still going (the table is occupied and the task was created since `table_state.visit_started_at`); accepted tasks of an ended visit are `cancelled`. Accepting checks the membership `for share` in the same transaction as the update, so a disable racing an accept can never leave a task accepted by a disabled member. For the reopened ones: `accepted_by` and `accepted_at` are cleared, `escalation_level` is 0 and `task.reopened_at` (V10) is set, so escalation counts from the reopening. Once the transaction commits the venue's `TaskRouter` publishes them as `task.upserted` and re-arms their timers. Disabling an already disabled member does the same for any left behind.

Disabling sets `membership.disabled_at`: the member has no role at the venue (so no access and no PIN login), leaves their sections, their **staff sessions for the venue are revoked**, and their **open WebSockets at the venue are sent `{"type":"auth.ended","reason":"revoked"}` and closed**. A user session (e-mail login) is not tied to one venue and keeps working for their other venues; when no active membership is left, all their sessions are revoked. Audit: `staff.add`, `staff.pin_set`, `staff.disable`.

#### Sections

A section is a named group of tables assigned to one waiter. `GET /sections` (any member):

```json
[{"id":"…","name":"Salla","userId":"…","userName":"Arta","sortOrder":1,"tableIds":["…"]}]
```

| Endpoint | Body | Answer |
| --- | --- | --- |
| `POST /sections` | `{"name","userId"?,"tableIds"?,"sortOrder"?}` | `201` section; `409 section_exists` (name unique per venue) |
| `PUT /sections/{id}` | any of the same; `tableIds` replaces the list, `"userId":null` unassigns | `200`; `404 section_not_found` |
| `DELETE /sections/{id}` | | `204` |

`userId` must be an active member of the venue (`422 invalid_userId`); every table must be an active table of the venue (`422 invalid_tableIds`). A table may be in several sections. The user's own sections are on `/api/me` and in login answers. Audit: `section.create|update|delete`.

#### Settings

`GET /settings` (owner or manager):

```json
{"name":"Kafe Liria","timezone":"Europe/Belgrade","staffCode":"LIRIA","languages":["sq","en"],
 "escalationMs":{"high":60000,"medium":120000,"low":300000},
 "escalationDefaultsMs":{"high":60000,"medium":120000,"low":300000},"tableAlertMinutes":10}
```

`PUT /settings` takes any of `name` (1 to 80 characters), `languages` (1 to 4 distinct two-letter codes, the first is the default), `tableAlertMinutes` (1 to 240) and `escalationMs` (`{"high"?,"medium"?,"low"?}`, each 1000 to 86400000 ms, or `null` to go back to the server default) and answers the new settings. `escalationMs` is the effective value; `escalationDefaultsMs` is the server's `SERVISION_ESCALATION_MS_*`.

Thresholds are **applied live**: the update runs in the venue's `TaskRouter`, which re-derives the timers of every open task from `created_at` and the new thresholds (a task older than a new, shorter threshold escalates at once, one step at a time). They are stored on the venue, so a restart keeps them. With escalation disabled in the server settings (tests) they are stored but no timers run. Audit: `settings.update` (the changed fields).

`POST /settings/staff-code/rotate` (no body) gives the venue a new random staff code, 6 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, and answers `{"staffCode":"…"}`. The old code stops working for logins at once; sessions already open stay. Audit: `settings.staff_code_rotate`.

#### Today

`GET /today?date=YYYY-MM-DD` (owner or manager; `date` defaults to today in the venue's timezone, `400 invalid_date` otherwise). The day is the venue's **local day** (`venue.timezone`, Europe/Belgrade): local midnight to the next, 23 or 25 hours when the clocks change.

```json
{"date":"2026-06-15","timezone":"Europe/Belgrade","from":"2026-06-14T22:00:00Z","to":"2026-06-15T22:00:00Z",
 "orders":2,"items":7,"revenueE4":70000,"guestCalls":3,"billRequests":2,
 "timeToAccept":{"count":4,"medianSeconds":25.0,"p90Seconds":79.0},"escalations":2,"tablesTurned":2}
```

`orders`, `items` (sum of quantities) and `revenueE4`: guest orders placed that day. `guestCalls` and `billRequests`: `service.call` and `service.bill` events. `timeToAccept`: tasks created that day and since accepted (seconds from creation to acceptance; `null` median and p90 when none). `escalations`: tasks created that day that escalated at least once. `tablesTurned`: visits ended that day: a finished bill (`staff.guests_left`) or an override of an occupied table to `free` or `needs_clearing`.

#### Alerts

`GET /alerts` (owner or manager):

```json
{"escalatedTasks":[{…task…}],"tables":[{"tableId":"…","tableName":"T5","state":"bill_requested","since":"…","minutes":12}],
 "stations":[{"id":"…","name":"Bar","lastSeen":"…","minutes":6}],"tableAlertMinutes":10,"stationStaleMinutes":5}
```

`escalatedTasks`: tasks in status `escalated` (still unclaimed). `tables`: tables in `bill_requested` or `needs_clearing` for at least `tableAlertMinutes` (a setting, default 10), oldest first. `stations`: paired, not revoked stations not seen for more than 5 minutes. `qrMisuse`: `[{"tableId","tableName","refusals","since","last"}]`, tables whose current QR code had guest actions refused with `too_many_visits` in the last hour (see "Guest API"); rotating the table's code clears it.

#### QR codes

`GET /qr` (owner or manager): `[{"tableId","tableName","area","token"}]` in floor order. `POST /tables/{tableId}/qr/rotate` (no body) gives the table a new random 32-hex token and answers the same shape; the old token stops resolving at once (`404 table_not_found` for unknown tables and other venues' tables). The rotation runs in the venue's `TaskRouter`, ordered with the venue's guest actions. Audit: `qr.rotate`.

#### Station pairing

The owner creates a one-time code; the station trades it for a long-lived station session.

| Endpoint | Who | Body | Answer |
| --- | --- | --- | --- |
| `POST /api/venues/{venueId}/stations/pairing-codes` | owner | none | `201 {"code":"K7M2QXWA","expiresAt":"…"}`; 8 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (no 0, O, 1, I, L), valid 15 minutes, used once, stored as SHA-256 only |
| `POST /api/stations/pair` | **no session** (the code is the credential) | `{"code","publicKeyPem","name"}` | `201 {"token","stationId","venueId","name","publicKeyFingerprint"}` |
| `GET /api/venues/{venueId}/stations` | owner or manager | | `[{"id","name","publicKeyFingerprint","pairedAt","lastSeen","revokedAt","status"}]`, `status` `online`, `stale` (not seen for over 5 minutes) or `revoked` |
| `POST /api/venues/{venueId}/stations/{stationId}/revoke` | owner | none | `200` station (`revoked`); `404 station_not_found` |

`publicKeyPem` is a PEM SPKI public key (`-----BEGIN PUBLIC KEY-----`, EC, RSA or Ed25519); `publicKeyFingerprint` is the lower-case hex SHA-256 of its DER. `name` is 1 to 60 characters. Errors of `pair`: `404 {"error":"invalid_code"}` (unknown, expired or already used, all alike; the code may be typed in lower case and with spaces or dashes), `422 invalid_public_key` or `invalid_name` (checked before the code is spent, so a typo does not burn it), `400 invalid_body`, `429 rate_limited` with `Retry-After` (10 attempts a minute per client address). The code decides the venue: a station is bound to the venue that issued the code.

The station token is an ordinary bearer token (`session.kind` `station`, valid 365 days) that may open the venue's WebSocket (first-message auth), call `GET /api/me`, read its own venue's tables, tasks, menu and config, and send sync events; every other endpoint answers it 403. `lastSeen` moves on each authenticated station request (written at most every 10 s) and every 60 s while its WebSocket is open. **Revoking** marks the station and its session revoked in one transaction, then closes its sockets with `{"type":"auth.ended","reason":"revoked"}`; its token answers 401 from then on. Audit: `station.pairing_code`, `station.paired` (no actor), `station.revoke`.

### Station sync

A paired station (session kind `station`, see "Station pairing") sends what it decided to the cloud: bills, payments, fiscal receipts and shifts. The cloud keeps a copy; the station is the writer, so the cloud checks shapes and that every reference stays inside the venue, not business rules (a bill may get a line after it was paid, say).

`POST /api/venues/{venueId}/sync/events` — **only a station session of that venue** may call it. Owners, managers, waiters, another venue's stations and a station session that has no station row get `403 {"error":"forbidden"}`; no session is `401`. Body, 1 to 200 events:

```json
{"events":[{"id":"0197…uuid","seq":7,"type":"payment.taken","occurredAt":"2026-10-31T10:05:00Z","data":{…}}]}
```

- `id` is the event id (a UUID the station makes, UUIDv7 is fine). An id the cloud has already applied for this station is **skipped** when the event is identical (same `seq`, `type`, `occurredAt` and `data`, keys in any order); the same id with anything different is `409 event_id_conflict` (below), because that is a station bug and not a retry.
- `seq` is the station's own counter, starting at 1 and without gaps. A new event must carry exactly the next number (`station.last_event_seq + 1`; skipped events do not count; **refused events do count**, they hold their place in the log). Resending a whole batch after a lost answer is therefore safe: the applied events are skipped and the rest continue the sequence.
- The batch is applied **in order in one transaction**, with the station row locked, so two batches of one station never interleave. A sequence problem (below) rejects the whole batch and nothing of it is kept. An event the cloud cannot apply is not a reason to stop: see "Refused events".
- `occurredAt` is the station's clock (ISO-8601 UTC); it becomes the time of the row the event creates (`opened_at`, `paid_at`, …). Money is in minor units (cents, `…Minor`); `…E4` is EUR 0.0001 (the ATK unit price, 10000 = 1,00 EUR); `qtyMilli` is the quantity times 1000.

`200` — the answer lists every event, in order:

```json
{"applied":1,"skipped":1,"refused":1,"lastSeq":8,
 "results":[{"id":"…","seq":6,"status":"skipped"},{"id":"…","seq":7,"status":"applied"},
            {"id":"…","seq":8,"status":"refused","code":"invalid_field","field":"qtyMilli"}]}
```

| Status | Body |
| --- | --- |
| 409 | `{"error":"sequence_gap","expectedSeq":3,"receivedSeq":5,"index":1,"eventId":"…"}`: the batch skips a number; `expectedSeq` is the one to send next. Nothing of the batch is applied |
| 409 | `{"error":"sequence_conflict","expectedSeq":3,"receivedSeq":1,"index":0,"eventId":"…"}`: a new event id reuses a number that is already taken |
| 409 | `{"error":"event_id_conflict","index":1,"eventId":"…","appliedSeq":4,"receivedSeq":6}`: this id was applied before as another event (different `seq`, `type`, `occurredAt` or `data`). Nothing of the batch is applied |
| 422 | `{"error":"invalid_event","index":1,"eventId":"…","field":"seq"}`: the envelope of event number `index` (from 0) cannot be read (`id`, `seq`, `type`, `occurredAt` missing or malformed, `data` not an object): it cannot even be recorded, so nothing of the request is applied. `422 {"error":"invalid_events"}` is an empty batch or one over 200 events |
| 400 | `{"error":"invalid_body"}`: no `events` array |
| 401 / 403 | no valid session / not a station of this venue (or a revoked station: 401) |

Event types and their `data` (UUIDs unless noted; `?` is optional). `…Id` that points at an existing row must name a row of the same venue, else `invalid_event` with that field:

| `type` | `data` | Effect |
| --- | --- | --- |
| `bill.opened` | `billId`, `kind` (`table`, `counter`, `takeaway`), `tabId?`, `tableId?` | inserts a `bill` (`open`, `opened_at` = `occurredAt`); the station's id is recorded |
| `bill.line_added` | `billId`, `lineId`, `orderLineId?`, `nameI18n` (`{"sq":"Makiato","en":"Macchiato"}`, 1 to 8 non-empty texts), `qtyMilli` (≥ 1), `unitPriceE4`, `vatLetter` (`A`, `C`, `D`, `E`) | inserts a `bill_line` (`draft`) |
| `bill.line_sent` | `lineId`, `sentAt?` | line `sent` |
| `bill.line_voided`, `bill.line_comped` | `lineId`, `reason?` | line `voided` / `comped`; nothing is deleted |
| `bill.split` | `billId`, `parts`: `[{"partId","partNo","split" (whole, by_item, equal, per_guest),"discountMinor"?,"totalMinor"}]` (1 to 50) | **replaces the bill's split**: parts not listed are deleted, listed ones are inserted or updated (a part id of another bill is refused; part numbers may move between parts within the event, a duplicate number refuses the event), then the bill status is recomputed (`paying`, or `paid` when every remaining part is paid in full). A part that has a payment or a fiscal receipt cannot be dropped: the event is refused with code `part_has_payment` or `part_has_receipt` (field `parts`). An unsplit bill is one part with `split` `whole` |
| `payment.taken` | `paymentId`, `billPartId`, `method` (`cash`, `card`, `other`), `amountMinor`, `tenderedMinor?`, `changeMinor?`, `tipMinor?` (default 0, outside the sale), `terminalRef?`, `operatorId?` | inserts a `payment`; when every part of the bill is paid in full (payments of `amountMinor` ≥ part `totalMinor`) the bill becomes `paid` with `closed_at` |
| `fiscal.receipt_signed` | `receiptId`, `billId?`, `billPartId?` (the bill is taken from the part; a `billId` that disagrees is refused), `type` (`sale`, `cancel`, `return`), `referenceReceiptId?` (**required** for `cancel` and `return`, **forbidden** for `sale`; must be an earlier receipt of the venue), `couponId?`, `receiptNo`, `dailyNo?`, `totalMinor`, `taxGroups?` (any JSON object or array), `payloadB64` (the signed coupon, Base64), `signature`, `qrPayload?`, `issuedOffline?` (default false), `signedAt?` | inserts a `fiscal_receipt` with status `queued` |
| `fiscal.receipt_sent` | `receiptId`, `transactionNo?`, `sentAt?` | status `sent` |
| `fiscal.receipt_rejected` | `receiptId`, `reason?` | status `rejected` (ATK refused the coupon; a network failure leaves it `queued`) with the reason |
| `fiscal.offline_started`, `fiscal.offline_ended` | any object | kept in the event log only |
| `shift.opened` | `shiftId`, `openedBy?`, `floatMinor?` | inserts a `shift` |
| `shift.closed` | `shiftId`, `expectedCashMinor`, `countedCashMinor` | closes the station's open shift; `variance_minor` = counted − expected |
| `cash.moved` | any object | kept in the event log only (there is no cash movement table yet) |

Every event, applied or refused, is also kept as it came in `station_event` (`status` `applied` or `refused`, `refusal_code`, `refusal_field`; `station_id`, `id`, `seq`, `type`, `occurred_at`, `payload`, `payload_hash`: SHA-256 of `occurredAt` and the canonical, key-sorted `data`). Audit: one `station.sync` row per batch that moved the log (`stationId`, `applied`, `skipped`, `refused`, `lastSeq`; no actor, the station is the writer). Not done: a paid bill does not yet move the table or feed `table_event` / `venue_hourly_stats`, and operator ids are the station's own (`operator_id` / `opened_by` have no foreign key until there is an `operator` table).

#### Refused events

The station's event log is append-only (fiscal records are never rewritten), so the cloud never lets one bad event block the events behind it. Every new event runs under a savepoint. If it cannot be applied it is rolled back on its own, recorded in `station_event` with `status` `refused`, a `refusal_code` and a `refusal_field`, the sequence moves on, and the rest of the batch is applied (only an envelope that cannot be read at all, such as an `occurredAt` that is not a time, rejects the request). The answer lists it: `{"id","seq","status":"refused","code","field"}`. Codes:

| `code` | Meaning |
| --- | --- |
| `invalid_field` | a field is missing or malformed, or names a row that does not exist in this venue (`field` says which: `billId`, `billPartId`, `shiftId`, `referenceReceiptId`, …) |
| `unknown_event_type` | the type is not one this cloud knows (a newer station); `field` is `type` |
| `part_has_payment`, `part_has_receipt` | a `bill.split` would drop a part that was paid or has a receipt (`field` `parts`) |
| `already_exists` | the id is taken (a repeated `bill.opened`, a duplicate part number, a coupon id used before) |
| `invalid_text` | a NUL character (`\u0000`) anywhere in the event, envelope or `data` (keys included); `field` is `data` or `envelope`. The database cannot hold it, so the log keeps a copy with U+FFFD in its place |
| `invalid_timestamp` | `occurredAt` is before 2000-01-01 or more than one day ahead of the server's clock (a year of five digits too); `field` is `occurredAt`, and the log's `occurred_at` is the time of receipt. A time inside `data` (`sentAt`, `signedAt`, …) out of that range is `invalid_field` |
| `invalid_value` | the database rejected a value as out of range or malformed (SQLSTATE 22xxx) |
| `unknown_reference`, `constraint_violation` | another database rule refused it |

A refused event sent again identically is answered `refused` again with `"repeated":true` and is **not evaluated again**; the same id with different content is `409 event_id_conflict`. Operators see them as incidents of kind `sync_event_refused` in `GET /api/admin/incidents` for 7 days (`since` = when received; `details`: `stationId`, `eventId`, `seq`, `type`, `code`, `field`); they count in the venue's `openIncidents`. The station is expected to fix its data with new events, never by changing an old one.

#### What a station reads down

| Endpoint | Who | Answer |
| --- | --- | --- |
| `GET /api/venues/{venueId}/tables` | member, or a station of the venue | the table list (see "API") |
| `GET /api/venues/{venueId}/menu` | member, or a station of the venue | the menu (see "Menu") |
| `GET /api/venues/{venueId}/config` | member, or a station of the venue | `{"id","name","timezone","currency","languages":["sq","en"],"tableAlertMinutes":10}` (no staff code, no thresholds) |

A station on the venue's WebSocket also gets, besides `task.*` and `table.updated`, two reload signals without data, sent after the change committed: `{"type":"menu.changed"}` (any menu category or item create, update or delete) and `{"type":"config.changed"}` (a settings update). Refetch `/menu` or `/config` when one arrives. (Tables are already pushed as `table.updated`.)

### Bills and fiscal receipts

`GET /api/venues/{venueId}/bills?status=&limit=` — any member of the venue (a station gets `403`). Newest first, `status` one of `open, paying, paid, cancelled` (`400 invalid_status`), `limit` 1 to 200 (default 50, `400 invalid_limit`). Each bill carries what is under it:

```json
{"id":"…","stationId":"…","tabId":null,"tableId":"…","kind":"table","status":"paid","openedAt":"…","closedAt":"…",
 "lines":[{"id":"…","orderLineId":null,"nameI18n":{"sq":"Makiato"},"qtyMilli":2000,"unitPriceE4":10000,"vatLetter":"E","status":"sent","sentAt":"…","reason":null}],
 "parts":[{"id":"…","partNo":1,"split":"equal","discountMinor":0,"totalMinor":1000,
           "payments":[{"id":"…","method":"cash","amountMinor":1000,"tenderedMinor":2000,"changeMinor":1000,"tipMinor":0,"terminalRef":null,"operatorId":null,"paidAt":"…"}]}],
 "receipts":[{"id":"…","billId":"…","billPartId":"…","type":"sale","referenceReceiptId":null,"couponId":"C-1","receiptNo":"NUIKF0001","dailyNo":null,
              "totalMinor":1000,"taxGroups":[…],"payloadB64":"…","signature":"…","qrPayload":null,"transactionNo":"TX-1",
              "issuedOffline":true,"issuedAt":"…","sentAt":"…","status":"sent","failureReason":null,"stationId":"…"}]}
```

Schema (V7): `bill`, `bill_line`, `bill_part`, `payment`, `fiscal_receipt`, `shift`, `station_event`, `station.last_event_seq`. `fiscal_receipt` is deliberately generic: the coupon is stored as issued (`payload_b64`, `signature`, `qr_payload`), `type` is `sale`, `cancel` or `return`, `reference_receipt_id` points at the original (a check keeps it null for a sale and set otherwise), `status` is `queued` (signed on the station), `sent` or `rejected`, `issued_offline` marks an OFFLINE receipt, `coupon_id` is unique across the business. There is **no per-line return ledger**; how returns are itemised is not decided yet. A receipt is listed under its bill: `fiscal_receipt.bill_id` is taken from the part, or given as `billId` for a receipt that has no part.

### Push notifications

`POST /api/me/push-tokens`, body `{"token":"ExponentPushToken[…]","deviceId":"pixel-1","platform":"android"}` (`platform` optional: `ios` or `android`; `deviceId` 1 to 100 of `A-Za-z0-9._:-`) — for user and staff sessions (a station is `403`). An upsert per user and device: registering the same device again replaces its token. The same token under another user or device **moves** there (a phone has one owner at a time). `200 {"deviceId","platform"}`; `422 invalid_token|invalid_deviceId|invalid_platform`, `400 invalid_body`. `DELETE /api/me/push-tokens/{deviceId}` removes the signed-in user's token for that device (`204`, also when there was none). Signing out (`POST /api/auth/logout`) deletes the tokens that session registered, and a token only counts while the session that registered it is live, so a revoked, expired or disabled-member session stops receiving at once. Audit: `push_token.register` and `push_token.remove` (device id and platform, never the token).

**Who is notified.** On a **new high-priority task** (`call`, `bring_bill`) and on **every escalation** of a task (any priority), the venue's `TaskRouter` hands the committed task to `PushNotifier`, which sends to the users assigned to the sections the task's table is in (active members only). If the table is in no section, or none of its sections has an assigned user, it goes to **every waiter of the venue** (role `waiter`, not disabled). Owners and managers who are not assigned to the section get nothing. The message is `title` "New call" / "New bill request" or "Escalated: … (level n)", `body` the table name, and `data` `{"kind":"task.created"|"task.escalated","taskId","venueId","tableId","type","escalationLevel"}`.

**Sending.** `ExpoPushSender` is the interface (`send(List<Message>)`, which must not block or throw). `HttpExpoPushSender` is the real one: it POSTs batches of up to 100 messages to `SERVISION_EXPO_PUSH_URL` asynchronously and logs failures; it is **disabled unless `SERVISION_EXPO_PUSH=true`**, and a disabled sender makes no request at all. `Settings.withPush(sender)` injects another one; the tests use `RecordingPushSender`, which records the messages. Receipts from Expo (delivery tickets, dead tokens) are not read yet.

### Admin APIs

For Servision operators, under `/api/admin`. Every route needs an **admin session**: `session.admin` true, which only `POST /api/auth/admin` (password and TOTP) gives. A user who is `isAdmin` but signed in through `/api/auth/owner` has no admin session and gets `403`, like owners, managers, waiters and stations; no session at all is `401`. Every write is audited (`audit_log`, actor = the admin) in the transaction that makes it. Reads are not audited. Out of scope here: e-mail delivery of the invite, Google SSO, and an admin view of the receipts queue (receipts are stored, see "Bills and fiscal receipts", but no incident is derived from them yet).

| Endpoint | Answer |
| --- | --- |
| `POST /api/admin/venues` | `201` the venue, its owner and tables (below); `409 staff_code_taken`, `409 user_disabled`; `422 invalid_<field>` |
| `GET /api/admin/venues` | `200` list of venues |
| `GET /api/admin/venues/{venueId}` | `200` detail; `404 venue_not_found` |
| `POST /api/admin/venues/{venueId}/pairing-codes` | as the owner endpoint (`201 {"code","expiresAt"}`, see "Station pairing"); `404 venue_not_found`; audited as `station.pairing_code` |
| `POST /api/admin/venues/{venueId}/menu/import?dryRun=true\|false` | menu CSV import (below) |
| `GET /api/admin/incidents` | `200` incidents across venues |
| `POST /api/admin/users/{userId}/disable` | `200 {"userId","sessionsRevoked"}`; `404 user_not_found`; `409 cannot_disable_self`; `409 last_admin` |
| `POST /api/admin/users/{userId}/enable` | `200 {"userId","wasDisabled"}`; `404 user_not_found`; enabling an enabled user changes and audits nothing (`wasDisabled: false`); audited as `admin.user_enable`. No session comes back: they sign in again |
| `POST /api/admin/users/{userId}/reset-password` | `200 {"userId","email","temporaryPassword","sessionsRevoked"}`; `404 user_not_found`; `409 not_an_owner` (no owner membership), `409 cannot_reset_admin`, `409 user_disabled` |

#### Create a venue with its first owner

Request:

```json
{"name":"Bar Diellit", "timezone":"Europe/Belgrade", "staffCode":"DIELLI",
 "owner":{"displayName":"Besa Krasniqi","email":"besa@example.com"},
 "tables":[{"name":"A1","area":"Terasa","seats":2},{"name":"A2"}]}
```

`name` (1 to 80) and `owner.displayName` and `owner.email` are required. `timezone` is a zone id (default `Europe/Belgrade`). `staffCode` is 4 to 12 letters or digits, stored upper-case; when absent a 6-character code (the same alphabet as rotated codes) is generated; an existing code, in any case, is `409 staff_code_taken`. `tables` is optional (at most 200): `name` (unique in the request, ignoring case), `area` (default `Salla`; areas are matched ignoring case) and `seats` (1 to 50, default 4). Each table gets a random `qrToken` and starts `free`. A bad field is `422 {"error":"invalid_<field>"}` (`invalid_email`, `invalid_owner`, `invalid_tables`, ...); a body that is not a JSON object is `400 invalid_body`.

`201`:

```json
{"venue":{"id":"…","name":"Bar Diellit","timezone":"Europe/Belgrade","staffCode":"DIELLI"},
 "owner":{"userId":"…","displayName":"Besa Krasniqi","email":"besa@example.com","existingUser":false,
          "temporaryPassword":"x7KpQ2mRtV9wZ4bNcH3d"},
 "tables":[{"id":"…","name":"A1","area":"Terasa","seats":2,"qrToken":"…32 hex…"}]}
```

The owner is created with a random **temporary password** (20 characters from `SecureRandom`, no look-alike characters), stored as a PBKDF2 hash and **returned only in this response**: it is not in the audit row, not in any log, and cannot be fetched again. The e-mail is stored lower-case; the owner signs in with `POST /api/auth/owner`. If the e-mail already belongs to a user, that user gets the owner membership at the new venue, `existingUser` is true, `temporaryPassword` is null, and their name and password stay as they were; a disabled user is `409 user_disabled` and nothing is created. The owner can change it with `POST /api/me/password` (see "Account APIs"); an admin can issue a new temporary one with `POST /api/admin/users/{userId}/reset-password`. Audit: `admin.venue_create` (`name`, `staffCode`, `ownerUserId`, `existingUser`, `tables`).

#### Venues

`GET /api/admin/venues`, ordered by name:

```json
[{"id":"…","name":"Kafe Liria","timezone":"Europe/Belgrade","lifecycle":"onboarding","staffCode":"LIRIA",
  "owners":[{"userId":"…","displayName":"Drita","email":"drita@kafeliria.test"}],
  "stations":{"online":1,"stale":0,"revoked":0},
  "lastActivity":"2026-10-31T11:58:00Z","openIncidents":2,"createdAt":"…"}]
```

`stations` counts paired stations: `online` (seen within 5 minutes), `stale` (not seen for longer, not revoked), `revoked`. `lastActivity` is the later of the venue's newest table event and newest task (null for a venue that has had none). `openIncidents` is the number of its entries in `GET /api/admin/incidents`.

`GET /api/admin/venues/{venueId}` adds `languages`, `tables` (active tables), `menuItems` (not deleted, unavailable ones included), `members` (`[{"userId","displayName","email","role","disabled"}]`, owners first), `stationCounts`, `stations` (the list of "Station pairing") and `incidents` (this venue's).

#### Menu CSV import

`POST /api/admin/venues/{venueId}/menu/import?dryRun=true|false` with a CSV body (content type not checked, at most **256 KB**, else `413 {"error":"payload_too_large"}`; not valid UTF-8 is `422 invalid_encoding`). `dryRun` defaults to **true**: nothing is written unless `dryRun=false` is given; any other value is `422 invalid_dryRun`.

- **Format:** RFC 4180: a UTF-8 BOM, CRLF, LF or CR line ends, quoted fields with commas, doubled quotes and line breaks inside. The separator is `,` or `;`, chosen by the header line: `;` when the header has a `;` outside quotes and no `,` outside quotes (Excel in sq-AL, de, it and other locales writes `;` files with decimal commas), otherwise `,`. In a `;` file a price like `1,50` needs no quotes. The header is required; column names are case-insensitive and in any order. Required columns: `category`, `name_sq`, `price`, `vat`. Optional: `name_en`, `available`. Any other column name is an error (so a typo is not dropped silently). Blank lines are skipped.
- **Row rules:** `category` and `name_sq` 1 to 80 characters, `name_en` at most 80. `price` is `1`, `1.50` or `1,50` (in a `,` file a comma decimal must be quoted, or the row has too many columns; the error then says to quote it or use `;`): at most 4 decimals, not negative, at most 10000; stored exactly as e4 (`1,50` is 15000). `vat` is `A`, `C`, `D` or `E` (any case). `available` is `true`, `false`, `1`, `0`, `po` or `jo` (any case); empty or absent means available.
- **Answer:**

```json
{"ok":false,"dryRun":true,"applied":false,"rows":7,"categoriesToCreate":0,"itemsToCreate":0,
 "skipped":[{"line":5,"category":"Kafe","nameSq":"Makiato"}],
 "errors":[{"line":3,"column":null,"message":"expected 6 columns but found 7: a decimal comma such as 1,50 must be in quotes (\"1,50\"), or the file must use ';' as the separator"},
           {"line":4,"column":"price","message":"at most 4 decimals"}],
 "errorsTruncated":false}
```

`rows` counts data rows. `line` is the physical line where the record starts (the header is line 1), so it stays right after a quoted field that spans lines; `column` is the column name, or null when the whole row or file is at fault (wrong column count, an unclosed quote, an empty file). At most 100 errors are listed (`errorsTruncated` says there were more). With errors the two counts are 0. Without errors `categoriesToCreate` is the number of distinct category names not already in the venue's menu (compared ignoring case and surrounding spaces) and `itemsToCreate` the number of rows that will be added.
- **Duplicates:** a row whose category and `name_sq` (ignoring case and surrounding spaces) already exist among the venue's live items (not deleted) is not an error: it is left out and listed in `skipped` (`line`, `category`, `nameSq`), in a dry run and an apply alike, so applying the same file again (say after a timeout) adds nothing. The same category and `name_sq` twice in one file is an error on the later row (`column` `name_sq`, "duplicate of line N").
- **Status:** a dry run is always `200` (look at `ok`). An apply with no errors is `200` with `applied` true; an apply with errors is `422` with the same report and writes nothing.
- **Apply** runs the same validation, then writes in one transaction with the venue row locked: missing categories are created (named as the first row that uses them, after the existing ones), items are appended after the last item of their category, nothing is updated or deleted. If anything fails, nothing is kept. The categories it reads are locked `for share` and each insert re-checks that its category is still live, so a concurrent category delete either finishes first (the import then creates a new category) or waits for the import to commit; the unlikely leftover is `409 menu_changed` with nothing written. Audit: `admin.menu_import` for dry runs and applies alike (`dryRun`, `ok`, `rows`, `categoriesToCreate`, `itemsToCreate`, `skipped`, `errors`).

#### Incidents

`GET /api/admin/incidents` is derived on every call from the owner Alerts of each venue, oldest first. Each entry is `{"venueId","venueName","kind","since","details"}`:

| `kind` | When | `since` | `details` |
| --- | --- | --- | --- |
| `task_escalated` | a task is `escalated` (past its threshold and nobody took it) | its creation time | `taskId`, `tableId`, `tableName`, `type`, `priority`, `escalationLevel` |
| `table_stuck` | a table is `bill_requested` or `needs_clearing` for longer than the venue's `tableAlertMinutes` | when it entered that state | `tableId`, `tableName`, `state`, `minutes` |
| `station_offline` | a paired, unrevoked station was last seen over 5 minutes ago | its last seen time | `stationId`, `name`, `minutes` |
| `sync_event_refused` | a station sent an event the cloud had to refuse (see "Refused events"), received in the last 7 days | when it was received | `stationId`, `eventId`, `seq`, `type`, `code`, `field` |

"Stations stale" in the Alerts and "stations offline" are the same condition. Failed or queued receipts are not part of it; refused station events are. The derivation runs a few queries per venue, which is fine for tens of venues.

#### Disable a user

`POST /api/admin/users/{userId}/disable` sets `app_user.disabled`, revokes every session the user holds in the same transaction and then closes their open WebSockets (`auth.ended`, `revoked`). They cannot sign in again (`401 invalid_credentials`) and the account's memberships stay as history. Idempotent; an admin cannot disable themselves (`409 cannot_disable_self`), and the last active admin cannot be disabled (`409 last_admin`; disables are serialised with an advisory lock, so two admins disabling each other at once leave one). Audit: `admin.user_disable`. `POST /api/admin/users/{userId}/enable` undoes it (see the admin routes table).

#### Reset an owner's password

`POST /api/admin/users/{userId}/reset-password` sets a new 20-character temporary password (same generator as for a new owner) and returns it **once** in the response; it is not in the audit row (`admin.owner_password_reset` has only the user id and the number of revoked sessions) and never logged. In the same transaction every session of the owner is revoked (their sockets are closed afterwards) and the failed-login lockout of their e-mail is cleared, so they can sign in with it at once and then change it with `POST /api/me/password`. Nothing forces the change yet.

### Guest API

No auth: the QR token in the path is the capability. An unknown or inactive token is `404 {"error":"table_not_found"}`.
**At most 5 guest actions (orders, calls, bills) per token per minute**, counted in memory for valid tokens
(including requests that later fail validation); the 6th gets `429 {"error":"rate_limited"}` with a `Retry-After` header (seconds).
The counter is per server process and resets on restart. Reads (`GET`) are not counted.

**Idempotency.** `POST` orders, calls and bills may carry `Idempotency-Key`, which must be a UUID in its canonical 36-character form (`8-4-4-4-12` hex digits; upper case is folded to lower case, so one UUID is one key). Anything else, including the earlier free-form keys, is `400 {"error":"invalid_idempotency_key"}`. The key is scoped to the QR token and kept for 24 hours (`guest_idempotency`, V6): a retry with the same key and the same request gets the **original response back** (status `201` and body, as it was then; nothing is written again), and the same key with another cart or another endpoint is `409 {"error":"idempotency_conflict"}`. The check and the write are one transaction in the venue's `TaskRouter`, so two simultaneous retries cannot both apply. Only successes are stored: a rejected request (`422`, `409 table_closed`) can be retried with the same key. A retry still counts against the 5-a-minute limit. Expired rows are deleted by the next keyed write. Without the header nothing changes. Browsers need `Idempotency-Key` in `Access-Control-Allow-Headers`, which the CORS answer includes.

Every action first treats the guest as present: a `free` table becomes `seated` (event `table.seated`, and a `greet` task, medium, is created) and an `away`
table returns to its previous state (`table.returned`). A table in `needs_clearing` refuses guest actions with
`409 {"error":"table_closed"}` (its tab is closed, so a photographed QR cannot order). All writes are in one transaction.

**QR replay cap.** Printed codes never change, so a photo of one could seat a free table at any hour. A table takes at most 3 guest-started visits (`table.seated` events with source `qr`) per rolling hour for its current code; a guest action on a free table beyond that is `429 {"error":"too_many_visits"}` (no `Retry-After`), writes a `qr.refused` event and shows in the owner's Alerts (`qrMisuse`). Tables seated by staff and tables already occupied are never refused. Rotating the code starts the count again (events carry an md5 fingerprint of the code).

**What guests get back.** `task` in guest answers is `{"id","type","status"}` only: no priority, table, staff ids or times.

**Stranded tasks.** A repeated bill request while the table's `bring_bill` task was accepted 5 or more minutes ago and is unfinished reopens that task (status `open`, `acceptedBy` cleared, escalation restarts, published as `task.upserted`) and returns it. Calls always create a new task, so they are never stuck.

#### `GET /api/guest/{qrToken}`

```json
{"venue":{"id":"…","name":"Kafe Liria","currency":"EUR"},
 "table":{"id":"…","name":"T4"},
 "menu":[{"id":"…","name":"Kafe","items":[{"id":"…","name":"Makiato","priceE4":10000,"vatLetter":"E"}]}]}
```

Categories and items are in menu order; unavailable items are left out. `priceE4` is gross, in EUR 0.0001 units (10000 = 1,00 EUR).

#### `POST /api/guest/{qrToken}/orders`

Body `{"lines":[{"menuItemId":"<uuid>","quantity":2}]}`: 1 to 50 lines, quantity 1 to 50 each.
Opens the table's tab (or joins the open one), stores the order with name and price snapshots, creates a
`confirm_order` task (medium) and moves the table to `ordered` when it was `seated` or `attended` (other states keep
theirs; an order while `bill_requested` is accepted). Event `order.placed` (source `qr`).

`201`:

```json
{"orderId":"…","tabId":"…","totalE4":26000,"task":{"id":"…","type":"confirm_order","status":"open"},"tableState":"ordered"}
```

| Status | Body |
| --- | --- |
| 422 | `{"error":"invalid_quantity"}`, `{"error":"invalid_lines"}` (none, or more than 50), `{"error":"unknown_menu_item"}` (unknown, unavailable or another venue's item) |
| 400 | `{"error":"invalid_body"}` |
| 409 | `{"error":"table_closed"}` |

#### `POST /api/guest/{qrToken}/call`

No body needed. Creates a `call` task (high); no state change. Event `service.call`. `201 {"task":{"id","type","status"},"tableState":"seated"}`.

#### `POST /api/guest/{qrToken}/bill`

No body needed. Creates a `bring_bill` task (high) and moves the table to `bill_requested` (and the tab to
`bill_requested`). Event `service.bill`. The diagram reaches `bill_requested` only from `ordered`, so a `seated` or
`attended` table passes through `ordered` first (a `table.state_inferred` event, source `system`). If a `bring_bill`
task of the table's current visit is still unfinished, that task is returned instead of a new one. `201 {"task":{"id","type","status"},"tableState":"bill_requested"}`.

### Greet and clear tasks

The first guest action (order, call or bill) on a `free` table seats it and creates a `greet` task (medium) next to the action's own task; later actions and actions at occupied tables create none. `greet` done: `seated` to `attended`. A finished bill (see `done` above) moves the table to `needs_clearing` and creates a `clear` task (low); `clear` done: `needs_clearing` to `free`. An owner override to `needs_clearing` does not create a `clear` task (and the seeded T7 has none), and overriding to `free` or `needs_clearing` still cancels the unclaimed tasks of the table. All of it is published over the WebSocket like any task or table change.

### Account APIs

`POST /api/me/password`, body `{"currentPassword","newPassword"}` (new: 10 to 200 characters, kept exactly as sent). For user sessions only (owner, manager, admin logins); a PIN-only staff session or a station is `403 forbidden`. `200 {"sessionsRevoked":n}`: the password is changed and **every other session of the user is revoked** (their sockets closed); the session that asked stays. `403 {"error":"wrong_password"}` for a wrong current password; wrong guesses count against the same per-e-mail (and address) lockout as logins, so after 5 the answer is `429 {"error":"locked","retryAfter":s}` with `Retry-After` (and logins are locked too). `422 invalid_currentPassword|invalid_newPassword`, `400 invalid_body` (also for a control character in either password, or a NUL in any JSON text of any request body except station sync, which refuses such events one by one). Audited as `password.change` / `password.change_failed`, never with a password.

### Visits

A visit is one party's stay at a table: it starts when the table leaves `free` or `needs_clearing` (`table_state.visit_started_at`,
V3) and ends when it enters `needs_clearing` or `free`, by a finished bill or an override. Ending a visit

- closes the table's tab,
- cancels the table's tasks that nobody has taken (`open` or `escalated` become `cancelled`, legal in `task-state.ts`),
  cancels their escalation timers and publishes `{"type":"task.removed","id":…,"reason":"cancelled"}` for each,
- leaves `accepted` tasks with their waiter: they can still be marked done, but as they belong to the old visit they
  no longer move the table or close a tab, and a later bill request does not return them.

### Escalation

Each open task escalates one level per threshold of its priority (`SERVISION_ESCALATION_MS_*`), measured from its
stored `created_at`: level n is due at `created_at + n * threshold`, up to level 3. A step sets `status = 'escalated'`
and increments `escalationLevel`; an accepted or finished task stops. Timers live in the venue's `TaskRouter` and are
derived from the database: on every server start the routers of all venues re-read their unfinished tasks and schedule
the next step (overdue steps fire at once, one per task and step). Seed tasks are minutes old, so with the default
thresholds a freshly started seeded server escalates them straight away.

### WebSocket `GET /ws/venues/{venueId}`

Plain WebSocket upgrade (`ws://127.0.0.1:8080/ws/venues/<id>`). The upgrade is open, but **tokens never go in the URL**: the first
client message must be `{"type":"auth","token":"<bearer token>"}`, sent within 5 s. The server then answers
`{"type":"auth.ok","venueId":"…"}` and starts sending events. Any failure (no message in time, not JSON, wrong type, unknown, expired
or revoked token, a session without access to this venue, an unknown venue) is `{"type":"auth.failed","reason":"timeout|invalid_message|unauthorized"}`
followed by a server close. Pekko HTTP cannot choose the close code, so the close is a normal 1000 and `auth.failed` is the signal.
Who may subscribe: any user or staff session with a role at the venue, and a `station` session of that venue. Nothing is delivered
before `auth.ok`, and only the venue's own events afterwards. Signing out (`POST /api/auth/logout`) sends `{"type":"auth.ended","reason":"logout"}`
and closes that session's sockets; a socket also ends with `reason: "expired"` when its session expires, and with `reason: "revoked"` when its member is disabled at the venue or its station is revoked (see "Owner APIs").
The server only sends after that; text frames are JSON, published after the change is committed, in commit order, through one
publisher actor per venue. A client that connects gets new messages only: load `/tables` and `/tasks` first (and again
after a reconnect).

```json
{"type":"task.upserted","task":{…task, same shape as REST…}}
{"type":"task.removed","id":"<task id>","reason":"accepted"}
{"type":"table.updated","table":{…table, same shape as REST…}}
```

- `task.upserted`: a task was created or escalated (`status` `open`/`escalated`, `escalationLevel` 0..3).
- `task.removed`: the task left the open queue; `reason` is `accepted`, `done` or `cancelled` (its table's visit ended). After `accepted` the accepted task is
  in the accept response and under `GET …/tasks?status=accepted`.
- `table.updated`: the table's state changed (guest actions, bring_bill done, override).

The server sends a WebSocket protocol ping frame every 20 s of idle time (browsers and React Native answer it themselves
and do not expose it to JavaScript).

### Known limitations

- A temporary password is not marked for a forced change. Admin incidents and venue lists run a few queries per venue.
- Tests that check a socket was cut by a revoke race rely on the post-registration re-check (`Auth.canSubscribe`): a socket that authenticates while a revoke or disable commits is closed with `auth.ended` `revoked` right after `auth.ok`.
- "Today" and "Alerts" use the application clock (`AuthSettings.clock()`); rows written by `Operations` use database `now()`, so the two agree only on the system clock.
- The guest API still shows the Albanian name only (`nameEn` is for owners).
- `X-Forwarded-For` is only trusted from `SERVISION_TRUSTED_PROXIES`; the guest limiter still counts per QR token, not per address.
- An owner override to `needs_clearing` creates no `clear` task.
- Station sync does not police the bill's life cycle, does not feed `table_event` or revenue stats from paid bills, and keeps `cash.moved` and the offline markers only in `station_event`. Expo push tickets and receipts are not processed, so a dead token is only removed by the app (or on sign-out).

## Layout

- `src/main/resources/db/migration/V1__init.sql`: schema v0 .
- `src/main/resources/db/migration/V2__guest_tabs.sql`: `dining_table.qr_token`, `tab`, `guest_order`, `order_line`, `task.done_at/done_by`, the escalation index.
- `src/main/resources/db/migration/V3__visit_start.sql`: `table_state.visit_started_at` (start of the table's current visit).
- `src/main/resources/db/migration/V7__station_sales_push.sql`: `station.last_event_seq`, `station_event`, `bill`, `bill_line`, `bill_part`, `payment`, `fiscal_receipt`, `shift`, `push_token`.
- `src/main/resources/db/migration/V6__guest_idempotency.sql`: `guest_idempotency` (per QR token and key, 24 h).
- `src/main/resources/db/migration/V5__owner_apis.sql`: `name_en` and `deleted_at` on menu categories and items, `membership.disabled_at`, venue `languages`, per-venue escalation thresholds and `table_alert_minutes`, `section`, `section_table`, `station`, `station_pairing`.
- `src/main/resources/db/migration/V4__identity.sql`: `app_user`, `membership`, `venue.staff_code`, `staff_pin`, `session`, `login_attempt`, `audit_log`; folds `staff_user` into users and memberships with the same ids (`co_manager` becomes `manager`) and repoints the foreign keys.
- `Uuids` makes the UUIDv7 ids of `table_event` (time-ordered, strictly increasing within a process); `TrustedProxies` reads `SERVISION_TRUSTED_PROXIES`.
- `src/main/resources/db/seed/R__dev_seed.sql`: dev seed (repeatable, idempotent), only loaded with `SERVISION_SEED=true`.
- `ks.servision.backend`: `Main`, `Server`, `Routes`, `VenueRegistry` (guardian), `TaskRouter` (writes and escalation per venue), `VenuePublisher` (WebSocket fan-out per venue), `Operations` (transactional writes), `TableStates` (mirror of `packages/domain/src/table-state.ts`), `Repository`, `Database`, `Config`, `Settings`, `Escalation`, `RateLimiter`, and for identity `Auth` (logins, sessions, lockout, audit), `AuthSettings`, `Principal`, `Passwords`, `SecretBox`, `Totp`, with `LoginLimiter` and `LoginPool` in front of the hashing; and for the owner APIs `ManagementRoutes` (routes), `MenuAdmin`, `StaffAdmin` (staff, PINs, sections), `VenueAdmin` (settings, QR, Today, Alerts), `Stations` (pairing), and for the admin APIs `AdminRoutes`, `PlatformAdmin` (venues, owners, incidents, import, disabling users), `MenuCsv` (CSV reader and row checks) and `AdminViews`, and for station sync `StationSync` (event ingest and the venue config), `Bills` (read side), `PushTokens`, `PushNotifier`, `ExpoPushSender` and `HttpExpoPushSender`, and the small helpers `Body` (field checks), `Reply` (status and body of an operation) and `Sql`.
