# Technology exploration & 5 stack options

Researched 29 Oct 2026, based on the [data model](14-data-model.md). It supersedes the single "Suggested stack" table in [10-architecture-and-mvp.md](10-architecture-and-mvp.md), which proposed MongoDB; every option here uses PostgreSQL as the system of record because the model is relational and event-sourced.

**Recommendation:** build the product on **Stack 1 (JVM actors)**, run lean on one or two nodes, and use **Frigate + a table bridge** on the edge for the pilot. Pick **Stack 2 (Supabase)** instead if the goal is to put something in front of venue owners within weeks with as little backend code as possible.

**Decided 30 Oct 2026:** waiters, owners and platform admins all use a phone app. Build it as **one Expo (React Native) codebase** with a home screen per role, and ship admin as a separate internal build from that codebase (see [One staff app](#one-staff-app-for-waiters-owners-and-admins)). The guest page and the wall display stay plain web pages.

## What the stack has to do

| # | Requirement | Comes from |
| --- | --- | --- |
| R1 | Per-table state machines with durable timers: 30 s seated, 2 min left, 10 min away, three escalation steps per priority | `table_state`, `task` |
| R2 | Append-only event log with projections and rebuildable rollups | `table_event` → `table_session`, stats |
| R3 | Realtime fan-out to 5–50 clients per venue: waiter queues, wall display, owner floor on the phone app, guest shared tab | Live operations, guest commerce |
| R4 | Store-and-forward from an edge box on unreliable venue internet; alerts keep working on venue Wi-Fi | Edge vs cloud ownership |
| R5 | Reliable background push to waiter phones (personal and shared), owner phones (box offline, camera down, weekly summary) and admin phones (incidents) | `push_device`, `notification` |
| R6 | Commercially safe detector on cheap edge hardware; recorder credentials never leave the box | Pillar 1, camera integration |
| R7 | Fleet management: device commands, staged firmware/model rollouts, health and incidents | Platform admin, `release`, `rollout`, `incident` |
| R8 | Role-based access across one staff phone app (admin staff, owner/co-manager, waiter) and the anonymous guest page, audit, time-limited impersonation | Identity & billing context |
| R9 | Cloud cost a small fraction of €14/month (QR-only) and €49/month (Camera) | Plans |
| R10 | A desktop station that prints to receipt, kitchen and bar printers, issues ATK fiscal receipts (through a partner or as certified EFS) and keeps selling offline with a receipt queue | [Desktop station](17-desktop-station.md) |

## Technology exploration by layer

### Edge CV runtime

| Option | What it gives you | Licence | Caveats |
| --- | --- | --- | --- |
| [Frigate](https://raw.githubusercontent.com/blakeblackshear/frigate/dev/README.md) + a "table bridge" | RTSP decode, detection on Hailo/Coral/GPU, zone editor, tracking, stationary detection, and a [bundled go2rtc](https://docs.frigate.video/configuration/go2rtc) restream that reduces connections to the recorder. [MQTT events](https://docs.frigate.video/integrations/mqtt) carry `entered_zones`, `current_zones` and `stationary` per object | MIT (name and logo are trademarks) | Built as a home NVR: the bridge maps zones to tables and applies the seated / away / left / staff rules. On Hailo, Frigate's default model is [YOLOv6n](https://git.laurivan.com/Mirrors/blakeblackshear.frigate/commit/62afebf54f6c6738fed078aa7b7bea07eb812a39); YOLOv6 copies carry [GPL-3.0](https://gitee.com/tekintian/YOLOv6), so swap in a permissive model such as YOLOX (Apache 2.0) compiled for Hailo, which [Frigate accepts](https://git.laurivan.com/Mirrors/blakeblackshear.frigate/src/commit/b4abbd7d3b3dd8e2da538bb9ac88dc3d1c8453df/docs/docs/configuration/object_detectors.md). About [4–5 real-time streams on a Pi 5 + Hailo-8L](https://raspberry.tips/en/glossar/what-is-frigate) |
| Custom Python pipeline: go2rtc + Roboflow Inference / supervision + RF-DETR | Full control: posture, items-on-table for *Away*, staff classifier for auto-close | [RF-DETR is Apache 2.0](https://roboflow.com/blog/rf-detr-is-free-to-use-commercially) | More code. RF-DETR on Hailo is unproven ([reported conversion failures](https://community.hailo.ai/t/error-during-rfdetr-conversion/13620)): pair it with a Jetson, or use YOLOX (Apache) on Hailo — the Phase 0 licence test in [doc 03](03-pillar-1-computer-vision.md) |
| NVIDIA DeepStream on Jetson | Highest throughput; built-in ROI/occupancy analytics | NVIDIA EULA; forum staff say it [offers a production path](https://forums.developer.nvidia.com/t/deepstream-and-nvdcf-commercial-licensing/282024) | Jetson-only, steeper learning curve |
| Ultralytics YOLO26 / YOLO11 | Fastest small models, ready Hailo builds | [AGPL-3.0 or paid Enterprise licence](https://docs.ultralytics.com/) | Needs a commercial licence for a closed product |

### Edge fleet & device software

| Option | Fit | Licence / notes |
| --- | --- | --- |
| Docker containers on Raspberry Pi OS + your own command channel over MQTT/NATS | Simplest; staged rollouts are a `rollout` table plus a "pull image X" command | You build rollback and health checks |
| [Mender](https://www.ics.com/blog/choosing-right-iot-fleet-management-system-look-torizon-balena-and-mender) | Full-image OTA with rollback; hosted or self-managed server | Server Apache 2.0 |
| [balena](https://www.ics.com/blog/choosing-right-iot-fleet-management-system-look-torizon-balena-and-mender) | Container updates on balenaOS, hosted balenaCloud | balenaOS Apache 2.0; openBalena is AGPL, beta and single-user; moving from balenaCloud back to openBalena isn't supported |
| Torizon | Containers + OSTree atomic OS updates; lists Raspberry Pi 5 | Hosted or self-hosted |

For a pilot of 1–20 boxes, containers plus your own command channel is enough; adopt Mender or balena when firmware rollbacks become a support burden.

### Edge → cloud messaging

| Option | Fit | Licence / cost |
| --- | --- | --- |
| MQTT: Mosquitto on the box, bridged to a cloud broker | Frigate already speaks MQTT; QoS 1 + persistent sessions give store-and-forward; also carries device commands | Mosquitto open source (EPL/EDL). [EMQX 5.9+ is BSL](https://www.emqx.com/en/content/license-faq): single node free in production, clusters need a commercial licence |
| [NATS leaf node](https://www.synadia.com/glossary/nats-leaf-nodes) + JetStream | Dials out (no inbound ports), keeps local messaging working offline and buffers; JetStream mirrors replicate on reconnect; request-reply suits device commands | Apache 2.0; self-host or Synadia Cloud |
| WebSocket straight to the backend | Fewest moving parts | You build the retry buffer on the box |
| HTTPS batch POST | Fine at a few events per table per hour | You build buffer and backoff; commands need polling |

### Live state, timers and realtime fan-out

| Option | R1: per-table timers | R3: fan-out |
| --- | --- | --- |
| Apache Pekko (Java) | Cluster Sharding entity per table or venue with built-in timers; [Pekko Persistence R2DBC](https://pekko.apache.org/docs/pekko-persistence-r2dbc/current/) gives the journal, snapshots and projections | Play / Pekko HTTP WebSockets |
| Elixir / [Phoenix](https://www.phoenixframework.org/) | GenServer per table under a supervisor; Oban for durable jobs | Channels + Presence; LiveView for dashboards and admin |
| Cloudflare Durable Objects | One object per venue: single-threaded actor, SQLite storage, alarms | WebSockets on the same object; hibernation means idle connections don't bill duration ([pricing](https://developers.cloudflare.com/durable-objects/platform/pricing): $0.15 per million requests, incoming WebSocket messages billed 20:1, $5/month minimum) |
| Postgres + workers (Supabase) | Timers as rows with `due_at`, polled by a worker or pg_cron | [Supabase Realtime](https://supabase.com/docs/guides/realtime/limits.md): Pro 500 concurrent connections and 500 msg/s; Team 10,000 and 2,500 |
| NATS + Go services | Consumer per venue subject; NATS KV for state; timers in the service | NATS WebSocket clients or a thin gateway |

### Storage and analytics

| Option | Use | Notes |
| --- | --- | --- |
| PostgreSQL | System of record for every context; JSONB for i18n text, config bundles and payloads | Partition `table_event` by venue and month |
| [TimescaleDB](https://www.tigerdata.com/docs/about/latest/timescaledb-editions) | Hypertables and rollups | Continuous aggregates, columnstore and retention policies are Community (TSL) only. TSL forbids offering TimescaleDB itself as a service; using it as your app's database is fine, but most generic managed Postgres only ships the Apache edition |
| Plain Postgres rollup tables | `venue_hourly_stats` etc. refreshed by a job | Enough until hundreds of venues |
| ClickHouse | Large-scale event analytics | Later, if ever |

### Apps, push and identity

| Option | Notes |
| --- | --- |
| React Native + Expo (staff app: waiter, owner, admin) | **Chosen.** [Expo push is free](https://docs.expo.dev/push-notifications/faq.md) (600 notifications/s per project), or FCM/APNs directly; EAS free tier, [Starter $19/month](https://docs.expo.dev/billing/plans/). The same code can also build a web version for owners at a desk |
| Flutter (staff app) | One codebase, strong local storage for an offline venue mode; the alternative if Stack 5's offline mode is chosen. Flutter could also build the Windows station, with the fiscal module in Dart, so one codebase would cover the phone app and the station. **Not chosen, 31 Oct 2026:** the guest page and the owner web screens need TypeScript anyway. Expo keeps every front end in one language, sharing domain types, money and VAT rules, strings and the API client. It also gives store-free JavaScript updates during the pilot |
| Plain web page (guest, wall display) | The guest page must open from a QR with no install and load fast on mobile data; the wall display is a browser on a TV |
| React / Next.js (owner and admin on web) | Only if a desktop version is wanted beyond what the Expo web build gives |
| Phoenix LiveView (owner, admin) | No longer covers these roles, since they now use the phone app |
| Staff SSO + MFA for admin | An OIDC provider with sign-in through the system browser (PKCE) from the app. Cloudflare Access protects browser apps, so it no longer covers admin in Stack 4 |

### One staff app for waiters, owners and admins

Decided 30 Oct 2026. Owners and platform admins use a phone app as well as waiters.

- **One codebase, a home per role.** Sign-in decides the role. A waiter lands on the task queue, an owner on the live floor, an admin on incidents. A person who is both owner and waiter switches role without signing out.
- **Admin as a separate build.** Ship the admin screens in an internal build from the same codebase (an Expo build variant distributed through TestFlight and an internal Play track), so the public store app doesn't contain them. The server enforces roles either way.
- **Push for every role.** Owners get box offline, camera down and the weekly summary; admins get incidents. This also gives on-call (D9 in [open points](16-open-points.md)) a channel.
- **Screens that are hard on a phone.** The floor plan editor, camera coverage map, menu import and Trends tables were designed tablet and desktop first. They need a phone-first layout, or a "continue on a tablet or computer" hand-off using the Expo web build.
- **App store review.** Every role needs a sign-in, so Apple and Google reviewers need a demo venue account.
- **Desktop station (added 30 Oct 2026).** The venue's central order and payment point runs on a Windows PC or touch terminal. Wrap the same screens (Expo web build) in Electron or Tauri for printers, the cash drawer and fiscal receipts; see [Desktop station](17-desktop-station.md). Because it must sell offline, it strengthens R4: every stack needs a local service on the station or edge box, which favours Stacks 1 and 5 (a JVM or Go service runs on the box too) over Stacks 2 and 4.
- **Fiscal module (added 31 Oct 2026).** Since [doc 18](18-fiscalisation.md), Servision plans to be a certified fiscal software (SEF). The till's private key must stay on the station, so the fiscal module runs there: signing, the coupon, the journal and the offline queue. It is written in the station's language, whatever the backend.
  - That language is TypeScript in Electron, the D15 proposal. Node covers ECDSA P-256 and protobuf, and has ESC/POS printer libraries.
  - ATK's reference code is in Go, C# and PHP, and serves as the test oracle.
  - The cloud backend only receives copies. That keeps the fiscal-critical code in one small, separately versioned package, which also matters because ATK must be told before fiscal changes ship (KP 7.4).
- **Effect on the stacks.** The backend choice is unchanged for Stacks 1, 2, 4 and 5. Stack 3 loses LiveView's front-end saving, and Stack 2 holds more realtime connections per venue because owner phones join the waiters'.

### Shared by all five stacks

- **Stream relay:** go2rtc (MIT) on the box, one RTSP session per camera to protect the recorder's connection budget.
- **Recorder credentials:** encrypted on the box; the cloud stores only `credential_state`.
- **Onboarding AI:** SAM 3 on a rented GPU during setup, plus a VLM API for menu and room photos.
- **Billing:** subscriptions and dunning live in your own tables (`subscription`, `invoice`); the payment provider is still open, since global processors such as PayPal [generally don't serve Kosovo merchants](https://trade.gov/country-commercial-guides/kosovo-ecommerce). Paddle, a merchant of record, [lists Kosovo (XK)](https://developer.paddle.com/concepts/sell/supported-countries-locales) among its supported countries. That list covers buyers, so whether Paddle onboards a Kosovo-registered seller needs asking Paddle directly.

## The five stacks

Each stack implements the same [data model](14-data-model.md); the edge track can be swapped independently.

### Stack 1 — JVM actors (Java 21 + Pekko)

| Layer | Choice |
| --- | --- |
| Edge | Frigate + Python table bridge for the pilot → custom RF-DETR/YOLOX pipeline later; Mosquitto on the box; containers updated by command |
| Edge → cloud | MQTT bridge to a single cloud broker (events up, commands and config down) |
| Live state | Pekko Cluster Sharding: one entity per table and one per venue task router; Pekko Persistence R2DBC journal = `table_event`; projections into `table_state`, `table_session`, rollups |
| API & realtime | Play: REST for the four apps, WebSockets for floor, queues, wall display and guest tabs |
| Storage | PostgreSQL (+ TimescaleDB once dashboards need it) |
| Apps | Expo staff app (waiter, owner, admin) with Expo push; plain web guest page and wall display |
| Hosting | One or two small VMs or a single container service until ~100 venues |

**Why it fits:** event-sourced, timer-driven entities are what Pekko is built for, and it matches your daily stack, so the time goes into the product. **Watch out for:** more backend code than BaaS options; you operate Pekko, Postgres and the broker yourself.

### Stack 2 — Supabase + Frigate (fastest MVP)

| Layer | Choice |
| --- | --- |
| Edge | Frigate on a Pi 5 + Hailo; Python bridge turns Frigate MQTT into table events, buffers them in SQLite, posts them over HTTPS; listens on a Realtime channel for commands |
| Live state | Postgres functions apply events to `table_state`; a small worker (or pg_cron) fires timers and escalations |
| API & realtime | Edge Functions for commands (send basket, accept task); Supabase Realtime for floor, queues and guest tabs |
| Identity | Supabase Auth: phone OTP for waiters, email for owners, a separate admin project or role for staff; row-level security per venue and role |
| Storage | Supabase Postgres + Storage (setup snapshots, menu images) |
| Apps | Expo staff app using supabase-js for auth and Realtime; plain web guest page and wall display |

**Why it fits:** auth, row-level security, realtime and storage come built in, and the whole data model maps onto Postgres tables. **Watch out for:** timers in the database are the most likely source of bugs; Pro allows 500 concurrent realtime connections, roughly 20–40 busy venues before moving to Team; harder to move off later.

### Stack 3 — Elixir / Phoenix (soft-realtime native)

| Layer | Choice |
| --- | --- |
| Edge | Custom Python pipeline or Frigate; the box joins a Phoenix channel over WebSocket with a local retry buffer; commands arrive on the same channel |
| Live state | One GenServer per table under a DynamicSupervisor; events persisted with Ecto; Oban for escalations, rollups, push and dunning |
| API & realtime | Phoenix Channels + Presence for queues, wall display and guest tabs |
| Storage | PostgreSQL (+ TimescaleDB) |
| Apps | Expo staff app using the Phoenix channels client; lightweight guest page; LiveView only for the wall display, if at all |
| Hosting | One small container near Frankfurt; libcluster when you need a second node |

**Why it fits:** lightweight processes, supervision and channels match thousands of small stateful tables each pushing to a handful of screens, at very low hosting cost. **Watch out for:** a new language for you and a smaller hiring pool in Kosovo. With owners and admins on the phone app, LiveView no longer saves the front-end work it used to, so most of this stack's time saving is gone.

### Stack 4 — Cloudflare serverless (Workers + Durable Objects)

| Layer | Choice |
| --- | --- |
| Edge | Custom pipeline or Frigate + bridge; the box holds one outbound WebSocket to its venue's Durable Object and buffers locally |
| Live state | One Durable Object per venue running its table and task machines, with alarms for timers and SQLite for live state and recent events |
| API & realtime | Workers for the API; waiter apps, wall display and guest tabs connect to the venue's Durable Object (hibernation keeps idle cost near zero); device commands use the same socket |
| Storage | Postgres (via Hyperdrive) for orgs, billing, menus and history; Queues → rollups; R2 for images |
| Apps | Pages for the guest page and wall display (global CDN); Expo staff app with OIDC sign-in, push sent from a Worker |

**Why it fits:** a venue maps naturally onto one Durable Object, giving a single-writer actor, timers and realtime fan-out in one primitive, with scale-to-zero pricing that suits €14/month QR-only venues. **Watch out for:** strong lock-in to Cloudflare, a different debugging and testing model, and per-object memory limits.

### Stack 5 — Go + NATS (offline-first event backbone)

| Layer | Choice |
| --- | --- |
| Edge | DeepStream on Jetson or a Python pipeline; a NATS leaf node on the box; the wall display and waiter phones on venue Wi-Fi can talk to the box directly |
| Edge → cloud | Leaf node → cloud NATS; JetStream mirrors replicate after outages; request-reply for device commands |
| Live state | Go services: table-state (consumer per venue subject), task router, notifier, fleet; NATS KV for live state |
| Storage | PostgreSQL; ClickHouse once volume justifies it |
| Apps | Flutter staff app that keeps working against the local box; web guest page and wall display |
| Hosting | Kubernetes or Nomad; Synadia Cloud as an option for NATS |

**Why it fits:** the strongest offline story: a venue keeps full service (alerts, wall display, orders on the local network) with no internet, and the backbone scales to thousands of venues and boxes. **Watch out for:** the most moving parts and the most code to write and run; worth it only if offline-first venue mode or large scale becomes a hard requirement.

## Side-by-side comparison

Ratings are my judgement for a solo founder or small team: 1 (weak) to 5 (strong).

| Criterion | 1 · JVM actors | 2 · Supabase | 3 · Elixir | 4 · Cloudflare | 5 · Go + NATS |
| --- | --- | --- | --- | --- | --- |
| Time to MVP | 3 | 5 | 2 | 3 | 2 |
| Per-table timers & state (R1) | 5 | 2 | 5 | 4 | 4 |
| Event sourcing & rollups (R2) | 5 | 3 | 4 | 3 | 4 |
| Realtime fan-out (R3) | 4 | 4 | 5 | 5 | 4 |
| Offline at the venue (R4) | 3 | 2 | 3 | 3 | 5 |
| Fleet commands & rollouts (R7) | 4 | 3 | 4 | 4 | 5 |
| Roles, audit, impersonation (R8) | 4 | 5 | 4 | 4 | 3 |
| Cost at pilot scale (R9) | 3 | 4 | 4 | 5 | 2 |
| Low ops burden | 3 | 5 | 4 | 5 | 2 |
| Low lock-in | 5 | 3 | 5 | 1 | 5 |
| Fit with your current skills | 5 | 4 | 2 | 3 | 3 |

## Recommendation and next steps

1. **Phase 0 (prove detection):** Frigate on a Pi 5 + Hailo or a Jetson, plus a Python table bridge that writes `table_event`s locally. It works with any backend, so start now, and run the Hailo licence test from [doc 03](03-pillar-1-computer-vision.md) in parallel.
2. **Product backend:** Stack 1. Pekko entities map one-to-one onto the table and task machines, Persistence R2DBC gives you `table_event` and projections, and you already know the tools. Start as one service on Postgres with MQTT; add Timescale, clustering and Mender only when volume or support load needs them.
3. **If speed matters more than fit:** Stack 2 gets a clickable pilot out fastest; plan to move timers into a dedicated service once escalation logic grows.
4. **Revisit Stack 4 or 5** if cloud cost per QR-only venue becomes the constraint (4) or venues demand full offline operation (5).
5. **Before any paid pilot:** confirm the edge detector weights are Apache/MIT or commercially licensed (Frigate's default Hailo model, YOLOv6n, is GPL-3.0, so replace it with a YOLOX build), and pick a subscription payment provider that accepts a Kosovo business.
