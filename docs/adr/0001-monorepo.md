# 0001. One monorepo

## Status

Accepted, 2026-10-31. Part of the MVP's technical choices.

## Context

The product has several parts: a Java backend, an Electron station, an Expo staff app, a guest page and an edge box. The front ends are all TypeScript. They must agree on the same money and VAT rules, table and task states, strings and API shapes.

The team is small. A change to a shared rule, such as the VAT letters, should reach every part in one commit. Two repositories would need versioned packages and a release step for each such change.

## Decision

We will keep everything in one repository:

- `backend/`: Java, built with Maven.
- `apps/`: `station` (Electron), `staff` (Expo), `guest` (Vite with Preact).
- `packages/`: shared TypeScript, namely `domain`, `fiscal` and `api-client`. Strings and design tokens will join them.
- `edge/`: the Python bridge and container config.
- `tools/` and `docs/`.

The TypeScript side uses npm workspaces (`apps/*` and `packages/*`). The root `npm test` and `npm run typecheck` run across all workspaces. The backend is not an npm workspace. It builds on its own with Maven.

## Consequences

- One place for shared domain types and copy. A rule changes once.
- One CI run can check a change that crosses the backend and the apps.
- The repository holds two toolchains, Node and Maven. CI runs them as two jobs.
- A package that goes into a fiscal release must still be versioned on its own, see [0005](0005-fiscal-module-isolation.md). The monorepo does not remove that need.
- Build tools for each app (Expo, Electron, Vite) must live with the workspaces without clashing on dependency versions. The root lockfile is shared.

## Sources

- [doc 15, Tech stack options](../15-tech-stack-options.md)
