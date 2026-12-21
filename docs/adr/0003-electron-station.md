# 0003. The station is an Electron app

## Status

Accepted, 2026-10-31 (SQLite library updated the same day, see "Update" below). Settles open point D15. It was first a proposal; confirm it with test B10 (printing from the shell) before the station work starts.

## Context

The desktop station is the venue's order and payment point. It prints to receipt, kitchen and bar printers, opens the cash drawer, issues ATK fiscal receipts and must keep selling when the internet drops.

ATK's reference code says the till's private key must never leave the machine that made it. So the key, the fiscal journal and the offline receipt queue must live on the station, not in the cloud, per ATK's fiscalisation documents.

The choices for the shell were Electron and Tauri. Tauri would add Rust, which nobody on the team uses. Electron runs Node in its main process. Node has `node:crypto` for ECDSA P-256 and CSRs (with a small library), protobuf.js for the coupon, and ESC/POS printer libraries.

## Decision

We will build the station with Electron:

- Windows 11 first. macOS for development.
- Main process: SQLite (better-sqlite3) for the local bill store and the journal, the fiscal module ([0005](0005-fiscal-module-isolation.md)), ESC/POS printing, and sync with the cloud.
- Renderer: React and TypeScript.
- The till key and the journal stay on the station. The cloud receives copies only.

## Consequences

- The fiscal code is TypeScript, in the same language as the screens and the shared packages.
- The station sells and prints offline. It syncs when the connection returns.
- Electron apps are large and use more memory than a Tauri app. That is acceptable on a till PC.
- We must ship signed installers for Windows and handle auto-update. A fiscal change also needs notice to ATK first.
- Native modules such as better-sqlite3 and the printer libraries must be built for Electron on Windows. B10 tests this early.
- If B10 fails on Electron, this ADR is superseded.

## Update, 2026-10-31: `node:sqlite` instead of better-sqlite3

The decision above stands: the station is an Electron app. Only the SQLite library changed, and the text above is kept as it was written.

When the station shell was built (slice 2), it used `node:sqlite`, the SQLite module built into Node, instead of better-sqlite3. Electron 45 ships Node 24, which has it. We chose it because:
- it is not a native add-on, so nothing has to be rebuilt for Electron on Windows and macOS (the consequence about native modules above no longer applies to SQLite; the printer libraries still need B10);
- it works in the Electron main process and under plain Node, so the journal tests run in Vitest without Electron;
- only the SQLite files in `apps/station/src/main/` (`sqlite-journal.ts`, and since slice 4 `sqlite-offline-queue.ts` and `sqlite-numbering.ts`) depend on the choice, so going back to better-sqlite3 is a small change.

The cost: `node:sqlite` is still marked experimental in Node 24. Re-check it each time Electron is upgraded. The journal settings are WAL, `synchronous = FULL` and a `STRICT` table with triggers that refuse UPDATE and DELETE. See [apps/station/README.md](../../apps/station/README.md).

## Sources

- [doc 15, Tech stack options](../15-tech-stack-options.md): the fiscal module paragraph
