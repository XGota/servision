# 0004. One Expo staff app

## Status

Accepted. One app for all staff roles decided 2026-10-30. Expo over Flutter confirmed 2026-10-31. This settles open points D4 and D11.

## Context

Waiters, owners and platform admins all use a phone app. Each role has a different home screen: the task queue, the live floor, the incidents. All need push notifications. Admin screens should not ship in the public store app.

The main alternative was Flutter. It is one codebase too, and has strong local storage for an offline venue mode. Flutter could also build the Windows station, with the fiscal module in Dart, so one codebase would cover phone and station.

The guest page and the owner web screens need TypeScript anyway. The station is Electron ([0003](0003-electron-station.md)), also TypeScript.

## Decision

We will build the staff app with Expo (React Native):

- One codebase, with a home screen per role. Sign-in decides the role.
- expo-router for navigation and expo-notifications for push.
- Development builds with EAS.
- Admin ships as a separate internal build from the same codebase, through TestFlight and an internal Play track. The server enforces roles in both builds.
- Expo over Flutter, confirmed 31 Oct 2026. Every front end stays in one language and shares domain types, money and VAT rules, strings and the API client from `packages/`. Expo also gives store-free JavaScript updates during the pilot.

## Consequences

- The staff app imports `@servision/domain` and `@servision/api-client` directly. No second implementation of the money or VAT rules in another language.
- Expo push is free (600 notifications a second per project). EAS has a free tier, and the Starter plan costs $19 a month.
- We give up Flutter's local storage strengths. If full offline venue mode becomes a hard requirement, this choice needs a new look. D14 plans a local hub on the station for that case.
- Phones do not issue receipts or take payment (D18). They send orders to the station, so the app holds no fiscal code ([0005](0005-fiscal-module-isolation.md)).
- Heavy owner screens (floor plan editor, coverage map, menu import) are hard on a phone. D12 handles them with a hand-off to a tablet or computer, using the Expo web build.
- App store review needs a demo venue account for each role.
- Expo SDK upgrades come roughly every few months and must be scheduled.

## Sources

- [doc 15, Tech stack options](../15-tech-stack-options.md): "Apps, push and identity" and "One staff app for waiters, owners and admins"
