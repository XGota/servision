# Architecture decision records

Each file records one technical choice: what we faced, what we chose, and what follows from it.
The format is Michael Nygard's: Status, Context, Decision, Consequences.

The choices are the MVP's technical decisions; the options they were weighed against are in [doc 15, Tech stack options](../15-tech-stack-options.md). D-numbers such as D4 name open points the decisions closed.

| ADR | Title | Status |
| --- | --- | --- |
| [0001](0001-monorepo.md) | One monorepo | Accepted, 2026-10-31 |
| [0002](0002-backend-stack.md) | Backend: Java 21, Pekko, Postgres | Accepted, 2026-10-31 |
| [0003](0003-electron-station.md) | The station is an Electron app | Accepted, 2026-10-31 |
| [0004](0004-expo-staff-app.md) | One Expo staff app | Accepted, 2026-10-30 (Expo over Flutter confirmed 2026-10-31) |
| [0005](0005-fiscal-module-isolation.md) | The fiscal module is a separate package | Accepted, 2026-10-31 |

## How to add one

1. Copy the last file and give it the next number: `NNNN-short-title.md`. Numbers are never reused.
2. Write the title as a short statement of the decision.
3. Fill in four sections:
   - **Status:** `Proposed` or `Accepted`, with the date. Say which open point (D-number), if any, the decision belongs to.
   - **Context:** the forces and facts. Plain sentences.
   - **Decision:** what we do, starting with "We will".
   - **Consequences:** what gets easier, what gets harder, what we must now do.
4. Link the sources the decision comes from.
5. Add a row to the table above.

Do not edit an accepted ADR to change the decision. Write a new one, and set the old one's Status to `Superseded by NNNN`. Fixing a typo or a broken link is fine.
