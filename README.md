# Servision

Servision is software for table service in restaurants and coffee shops.

- **Guests** scan a QR code on the table and get a small web page where they call a waiter, order, and ask for the bill. No app to install.
- **Waiters** get tasks on a phone app (calls, orders, bill requests), accept them, and see the live state of every table. Tasks that nobody accepts escalate.
- **Owners** manage menus, tables, staff, escalation settings and QR codes from the same app, and see a daily overview.
- **A desktop station** at the bar takes payments and issues fiscal receipts for Kosovo's tax administration (ATK), and keeps selling when the internet is down.
- **A Java backend** keeps the table and task state machines, the event log, the escalation timers and the live WebSocket feed.

## Status and licence

Source-available, not open source. All rights reserved; see [LICENSE](LICENSE).

The station does not issue real fiscal receipts yet: the signing, journal and offline queue are built, and the ATK transport is an interface with a fake.

## Repository layout

| Path | What it is |
| --- | --- |
| [backend/](backend/README.md) | Java 21 service (Maven, Postgres): REST API, sign-in, owner and admin APIs, station pairing, escalation timers, WebSocket feed |
| [apps/staff/](apps/staff/README.md) | Expo (React Native) staff app for waiters and owners |
| [apps/guest/](apps/guest/) | The guest QR page: a small Vite and Preact site |
| [apps/station/](apps/station/README.md) | The desktop station: an Electron, React and TypeScript app |
| [packages/domain/](packages/domain/) | Shared table and task state machines, money and VAT rules |
| [packages/api-client/](packages/api-client/) | REST and WebSocket client for the backend |
| [packages/fiscal/](packages/fiscal/README.md) | ATK coupons, signing, hash-chained journal and offline queue, kept apart from the apps |
| [tools/demo-data/](tools/demo-data/README.md) | Fills a local backend with demo venues, menus and staff |
| [docs/](docs/adr/README.md) | [Tech stack options](docs/15-tech-stack-options.md) and the [architecture decision records](docs/adr/README.md) |

The TypeScript parts are npm workspaces (`apps/*`, `packages/*`). The backend builds on its own with Maven.

## Requirements

- Node 24 (see `.nvmrc`) and npm.
- A JDK 21 or newer and Maven, for the backend. Set `JAVA_HOME` if the JDK is not your default.
- PostgreSQL on localhost, for the backend.

## Install

```sh
npm install
```

## Run

Backend (see [backend/README.md](backend/README.md) for configuration; `SERVISION_SEED=true` loads development data):

```sh
SERVISION_SEED=true mvn -f backend/pom.xml exec:java      # listens on http://127.0.0.1:8080
```

Guest page:

```sh
cp apps/guest/.env.example apps/guest/.env                # then set the API address
npm run dev -w @servision/guest                           # http://localhost:5173
```

Staff app (Expo; details and simulator setup in [apps/staff/README.md](apps/staff/README.md)):

```sh
cd apps/staff
EXPO_PUBLIC_API_URL=http://127.0.0.1:8080 npx expo start --host localhost
```

Station (Electron; details in [apps/station/README.md](apps/station/README.md)):

```sh
node node_modules/electron/install.js                     # once
npm run dev -w @servision/station
```

Demo data for a running backend ([tools/demo-data/README.md](tools/demo-data/README.md)):

```sh
node tools/demo-data/generate.ts --api http://127.0.0.1:8080 --venues 3 --activity 3 --seed 42
```

## Tests

```sh
npm run typecheck                                         # all workspaces
npm test                                                  # all workspaces
npx vitest run tools/demo-data                            # demo-data generator
mvn -f backend/pom.xml verify                             # backend (needs Postgres)
```

Single workspace: `npm test -w @servision/staff`, `npm test -w @servision/guest`, `npm test -w @servision/station`.

CI (`.github/workflows/ci.yml`) runs the Node typecheck and tests, the backend build, the guest build with its size budget, the station build and the demo-data tests.

## Documentation

- [Tech stack options](docs/15-tech-stack-options.md): technology choices per layer and five candidate stacks.
- [Architecture decision records](docs/adr/README.md): monorepo, backend stack, Electron station, Expo staff app, fiscal module isolation.

## Licence

All rights reserved; see [LICENSE](LICENSE).
