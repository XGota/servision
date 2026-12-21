# @servision/station

The desktop station shell (see docs/adr/0003-electron-station.md): Electron + React + TypeScript. It pairs with a venue using a one-time code,
shows the live floor, holds the till key and the fiscal journal, and writes ESC/POS test receipts to a file (the virtual printer, test B10).
Out of scope: Windows installer, auto-update, payments, real printers, order entry.

## Run

Needs Node 24 (`.nvmrc`) and a backend (default `http://127.0.0.1:18080`). On first run the station asks for a pairing code
(see "Pairing"); the venue comes from the code, not from configuration.

    npm install                                   # at the repo root
    node node_modules/electron/install.js         # once: npm 11 does not run Electron's postinstall (allowScripts)
    npm run start -w @servision/station           # builds, then runs the built app
    npm run dev -w @servision/station             # electron-vite dev (Vite dev server on localhost:5199, hot reload)
    npm run build -w @servision/station           # output in apps/station/out/
    npm test -w @servision/station                # vitest, plain Node
    npm run typecheck -w @servision/station       # main, preload and renderer

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `SERVISION_API_URL` | `http://127.0.0.1:18080` | Backend origin. Used by the main process only (REST and WebSocket); the renderer's CSP allows no connections at all. A packaged app refuses plain `http:` unless the host is loopback (`localhost`, 127.0.0.0/8, `::1`; subdomains such as `app.localhost` do not count). |
| `SERVISION_STATION_DATA_DIR` | `~/Library/Application Support/servision-station` (macOS) | Overrides Electron's `userData` directory (key, journal, printer files). |

## Choices

- **electron-vite 6 with Vite 8, Electron 45.2.1** (Node 24.22 inside, Chromium 156), React 19, `@vitejs/plugin-react`. electron-vite builds
  main, preload and renderer from one config with sensible Electron defaults and a dev server; the alternative (Vite plus a hand-written
  main build, or Electron Forge) means more config for the same result. The repo already uses Vite 8 (guest app).
- **`@servision/*` packages are bundled** into the main process (`externalizeDeps.exclude`), because they ship TypeScript source, which
  Electron cannot load from `node_modules`. The preload is built as CommonJS (`out/preload/index.cjs`): a sandboxed preload cannot be an ES module.
- **SQLite is `node:sqlite`**, built into Electron 45's Node, so there is no native module to rebuild per platform. It works in the Electron
  main process (verified) and under plain Node in the tests. ADR 0003's "Update" section records the switch from better-sqlite3 to `node:sqlite`. Only the SQLite files under `src/main/` (`sqlite-journal.ts`, `sqlite-offline-queue.ts`, `sqlite-numbering.ts`) use it. `node:sqlite` is still marked experimental/release candidate in Node 24: re-check on Electron upgrades.

## Security settings

- Renderer window: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`. Verified in the running app:
  `typeof require` and `typeof process` are `undefined` in the renderer.
- **No remote content, no renderer network.** The built renderer is served from a custom `servision-station://app/` protocol (path traversal refused). Every response
  carries a Content-Security-Policy header (`src/main/csp.ts`):
  `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'`.
  The renderer makes no connections: the main process talks to the backend and pushes events over IPC. In `npm run dev` only, the policy also
  allows the Vite dev server (`connect-src` for its origin and `ws://`, inline scripts for React refresh), still no API origin.
  Verified in the running app: a `fetch` to the API from the renderer is blocked.
- `ELECTRON_RENDERER_URL` (the dev server) is honoured only when the app is not packaged, and senders are trusted by origin comparison (`src/main/trust.ts`), not by URL prefix.
- Navigation away from the app and new windows are denied, webviews are blocked, all permission requests are refused.
- **Typed IPC bridge** (`src/preload/index.ts`, types in `src/shared/ipc.ts`): `window.station.getStatus()`, `getFloor()`, `pair({ code, name })`, `unpair()`,
  `onEvent(listener)` (returns the unsubscribe function) and `printTestReceipt({ copy })`. No generic `invoke`. The main process checks that the sender frame is
  the app and validates arguments. Events are pushed only to windows showing the app. **No payload carries the station token** (tests inspect every status, floor, event and log line).
- **No CORS handling.** The renderer never calls the backend, so the old `onHeadersReceived` CORS rewrite is gone. The one remaining listener
  (`src/main/headers.ts`) exists only under `npm run dev`, to put the CSP on the Vite dev server's responses; a built app sets it in its protocol handler.
- Only one station instance may run per user data directory (single-instance lock), because two would share one journal.

## Pairing and the backend link

The station has no identity until an owner (or an admin) creates a pairing code (`POST /api/venues/{id}/stations/pairing-codes`, valid 15 minutes, used once) and someone
types it in. All of this runs in the **main process** (`src/main/backend-link.ts`, Electron-free and tested under Node; Electron 45's main process has the global `fetch` and
`WebSocket`, verified, so `ws` is not needed). It uses `@servision/api-client` (`pairStation`, `createClient` with `getToken`/`onUnauthorized`, `subscribeVenue` with first-message auth).

1. **First run** (no stored token): the window shows "Lidh këtë stacion" (Pair this station) with a code field (8 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`,
   upper-cased, other characters cannot be typed) and a station name (1 to 60 characters).
2. **Pair.** Before anything is sent the main process checks the form, that the till key is ready and that `safeStorage` can encrypt, because a code is single-use and a token
   that cannot be stored is a station nobody can reach. Then `POST /api/stations/pair {code, publicKeyPem, name}` (no session) with the till key's SPKI public key.
   The pairing request waits up to 30 s; if no answer comes the screen says the code may already be used (the owner checks the stations list or issues a new code). Errors shown: invalid code (unknown, expired and used look alike), invalid name or key, rate limited (with the retry time), network, server, till key not ready, secure storage unavailable or failing.
3. **The token** (`201 {token, stationId, venueId, name, publicKeyFingerprint}`, a 365-day bearer with `session.kind` `station`) is encrypted with `safeStorage` and written to
   `<userData>/station-token.enc` (mode 0600, atomic write) beside the till key, with the same rule: **if the OS cannot encrypt, nothing is written**. If storing fails after the code was spent,
   the new session is ended on the backend (best-effort logout) so no live token is left that nobody holds. The token **never goes to the renderer**; it appears only in the `Authorization`
   header and in the first WebSocket message (never in a URL).
4. **The feed.** The main process opens `/ws/venues/{venueId}`, sends `{"type":"auth","token":…}` first, keeps the floor from `table.updated` events and pushes `StationEvent`s
   (`status`, `floor`) to the renderer. It reconnects with backoff.
5. **Revoked.** `auth.ended` (`revoked`, `expired`, `logout`), `auth.failed` `unauthorized` or any REST 401 means the session is over: the stored token is **deleted**, the feed stops for good and the
   pairing screen returns with the notice "Stacioni u shkëput". Pair again with a new code.
6. **Unpair** (Station card, with a confirmation step) deletes the token first, then makes a best-effort `POST /api/auth/logout` with it (a station session may call it) so the token is dead on the
   backend too. The station still appears in the owner's list until the owner revokes it there (logout ends the session, it does not mark the station revoked).

The Station card shows the paired name, the venue id (a station session has no memberships, so the backend gives no venue name) and the feed state ("Connected (live)", "Disconnected, retrying", ...).

**The floor snapshot.** The socket replays nothing, so the link lists the tables with `GET /api/venues/{id}/tables` on every connect and again every 30 s while the list is readable. The backend now lets a station session read its own venue's tables and tasks (backend/README.md "Station pairing"), so the floor is complete (`FloorSnapshot.complete` is `true`). Against a backend that answers 403 the floor starts empty and fills as tables change (`complete` is `false`, and the window says so); a 403 is not polled again until the next connect, any other failure is retried every 30 s.
Not done: `GET /api/me` is not called (the WebSocket's `auth.ok` already proves the token), the menu, config and sync endpoints the station may now use are not called (that is the receipt pipeline, E1b), and a token that `safeStorage` says should be re-encrypted is not re-encrypted.

## Till key

On first start `@servision/fiscal` generates an ECDSA P-256 key. The PKCS#8 PEM is encrypted with Electron `safeStorage`
(async API: Keychain on macOS, DPAPI on Windows) and written to `<userData>/till-key.enc` (mode 0600, atomic write via a `.tmp` file that is removed on failure).
Every later start decrypts it. The private key stays in the main process. The renderer gets the public key (SPKI PEM) and a fingerprint
(SHA-256 of the SPKI DER, groups of four hex digits).

**Key failures never crash the station.** The window still opens and the Station card shows the state and message. The states
(`TillKeyFailure` in `src/shared/ipc.ts`):

| State | Meaning |
| --- | --- |
| `unavailable` | `safeStorage` is unavailable (or the check itself failed). The key is neither created nor read, and **nothing is written**. |
| `unreadable` | `till-key.enc` exists but could not be decrypted or parsed, or is not a P-256 key. It is never replaced by a new key: that would orphan every receipt signed so far. |
| `unwritable` | A new key could not be encrypted or stored (Keychain denied, no write permission). Nothing is left behind. |
| `missing` | `till-key.enc` is gone but `journal.sqlite` has entries (or could not be read). See below. |
| `failed` | Any other unexpected error from the key code. |

**Re-encrypt warning.** If the OS says the key should be re-encrypted (its own key rotated) and that rewrite fails, the key that loaded is kept
and the status is `ready` with a `warning` (shown in the card and logged). The old file is left untouched.

**Missing key with a used journal.** If `till-key.enc` is missing while the journal already has entries, the station refuses to create a new key
(state `missing`, message "…missing but the journal has N entries…"), because a new key silently changes the fiscal identity. To restore: put the
original `till-key.enc` back into the userData directory (from a backup made on the same machine and user account, since `safeStorage` data is
bound to them) and restart. Starting over with a new key is only legitimate with an empty journal, i.e. after moving `journal.sqlite` away on purpose.
The journal is opened first so this check can run; if the journal cannot be read, key creation is refused too.

Linux note: with the `basic_text` password store `safeStorage` reports itself available but protects little. Not handled in this slice.

## Journal

`<userData>/journal.sqlite` implements `@servision/fiscal`'s `JournalStore` (`src/main/sqlite-journal.ts`): WAL, `synchronous = FULL`, `STRICT`
table, triggers that make UPDATE and DELETE fail, and `append` accepts only `index === count()`. The chain is verified once at startup
(`verifyChain`) and the result is shown. Nothing writes receipts to it yet. The head hash is not anchored outside the journal yet (ADR 0005): truncation of the tail is not caught.
If opening fails after the file was opened (a file that is not a database, a PRAGMA or schema error), the constructor closes its handle before it throws.
`src/main/sqlite-journal.test.ts` replays the in-memory store's contract tests (`packages/fiscal/src/journal.test.ts`) against SQLite, plus
reopen-from-file and append-only checks.

## Fiscal plumbing (offline queue, daily numbers, ATK transport, retry worker)

All of it is main-process code, tested under plain Node, and shares the journal's database file (`journal.sqlite`, the handle of `SqliteJournalStore.database`).
`Station` creates the queue and the counter next to the journal and exposes them as `offlineQueue` and `receiptNumbering`. **Nothing issues receipts yet** and
the retry worker is not started: that is the receipt pipeline (slice 4, E1b), which is not started because it waits on `packages/fiscal` (B1) and the backend's sync API (C2), both built but not yet accepted.

- **`AtkTransport`** (`atk-transport.ts`): `submit(signedCoupon)` answers `accepted`, `rejected` (with a reason; ATK read it and refused) or `unavailable` (with a reason; no answer, send it again later).
  An implementation owns its timeout and always settles. `FakeAtkTransport` answers by `mode` (`accept`, `reject`, `timeout`, `offline`; the last two are `unavailable` with that reason), can be changed between calls, and records what it received. There is no real transport until ATK TEST is available.
- **Offline queue** (`sqlite-offline-queue.ts`, table `offline_queue`): `enqueue(id, issuedAtMs, signedCoupon)` keeps the issue time and the deadline (issue time + 48 h, `OFFLINE_DEADLINE_MS`);
  `markSent(id)`, `markRejected(id, reason)`, `pending()` (oldest issued first), `size()`, `oldest()`, `dueSoon(now)` (the same 6 h rule as the fiscal `OfflineQueue`, from the stored deadlines, so it works after a restart).
  Rows are never deleted (a trigger forbids it); a sent or rejected row stays with its time, and its id stays used. A rejected receipt leaves the pending list, so the retry worker does not loop on it, but it is the operator's problem to look at (`onRejected`, and the row's reason).
- **Daily receipt numbers** (`sqlite-numbering.ts`, table `receipt_counter`, one row): `next()` runs the fiscal `DailyReceiptCounter` on the stored state inside `BEGIN IMMEDIATE` and writes the new state before returning it, so a number is never handed out twice, across restarts or
  across two handles on the file. It restarts at 1 at midnight Europe/Belgrade; a clock that steps back keeps the later date. A number is burned when taken: if the receipt is never issued, the number is skipped.
- **`RetryWorker`** (`retry-worker.ts`): one loop, oldest first, one submission at a time. `accepted` marks the entry sent; `rejected` parks it; `unavailable` (or a throw) ends the pass and waits 1 s, doubling to 5 min, then starts again from the oldest.
  With nothing pending it looks again every 30 s or on `kick()` (call it after enqueuing; it does not cut a backoff short). `stop()` resolves after the loop ended, an answer in flight is still recorded, and `stop()` then `start()` waits for the old loop, so an entry is never in flight twice.
- **Status**: `StationStatus.queue` is `{ state: "ready", size, oldestDeadlineMs }` (or `unavailable` when the database could not be opened). Counts and a time only, never a coupon.

## Virtual printer and the ESC/POS encoder

`src/main/escpos.ts` is a pure encoder: init (`ESC @`), code page (`ESC t 19`, PC858), text, bold, align, size, columns, rule, QR
(`GS ( k`: model 2, module size, error correction M, store, print), feed (`ESC d`) and cut (`GS V 66 0`). PC858 is CP850 with the euro sign; it has
ç (0x87), Ç (0x80), ë (0x89), Ë (0xD3) and € (0xD5). Characters it lacks print as `?`.

"Print test receipt" (`src/main/receipt.ts`) builds an 80 mm, 48-column receipt: venue name, "e-kupon", a "TEST - nuk është kupon fiskal" line, two sample
lines, totals, and a QR holding `qrPayload` of a sample `CitizenCoupon` (placeholder ids, never sent to ATK). "Print copy" adds
**KOPJE E KUPONIT**.

- **The QR is signed with a throwaway key** generated for each print, **never the till key**, so a test receipt cannot pass for (or verify as) a
  receipt of this till. The receipt says so on paper: "TEST" in bold double size, "NUK ËSHTË KUPON FISKAL", and a line naming the test key.
  Tests check that the signature does not verify with the till key.
- **Test prints do not need a ready till key.** They work even when the key state is `unavailable`, `missing` and so on, so the printer path can be
  tested on a station whose key is not usable. The print buttons stay enabled. The bytes are written to

    <userData>/printer/test-receipt-<UTC timestamp>.escpos
    <userData>/printer/test-receipt-copy-<UTC timestamp>.escpos

and the UI shows the path. Open a file with any ESC/POS emulator, or `cat` it to a real printer's device.

## Layout

    src/main/      Electron main: index.ts (glue), station.ts (key + journal + printing + backend link, Electron-free), backend-link.ts (pairing, token,
                   venue feed, floor), station-token.ts (encrypted token file), till-key.ts, sqlite-journal.ts, sqlite-offline-queue.ts, sqlite-numbering.ts, atk-transport.ts, retry-worker.ts, escpos.ts, receipt.ts, virtual-printer.ts,
                   csp.ts, headers.ts (dev-server CSP), api-base.ts, and their tests (fake-backend-test-util.ts is the stand-in backend for pairing.test.ts)
    src/preload/   the contextBridge bridge
    src/shared/    IPC types, default API base, pairing code rules
    src/renderer/  React: pairing screen, or top bar + floor of tiles by state + right-hand order panel (placeholder) with the station card
