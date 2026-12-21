# 0002. Backend: Java 21, Pekko, Postgres

## Status

Accepted, 2026-10-31. Settles open point D4. It follows Stack 1 in [doc 15](../15-tech-stack-options.md).

## Context

The backend must keep a state machine per table and per task, with timers: 30 s seated, 2 min left, 10 min away, and three escalation steps. It must record an append-only event log, and push live updates to 5 to 50 clients per venue. These are requirements R1 to R3 in doc 15.

Doc 15 compares five stacks. Stack 1 (Java and Pekko actors) fits timer-driven entities and the founder's daily skills. Stack 2 (Supabase) is faster to a first pilot but keeps timers in the database and is harder to leave. The pilot has three venues, so one small service is enough.

## Decision

We will build one backend service:

- Java 21 (compiled with `release` 21).
- Pekko typed actors for tables and task timers. No clustering.
- Pekko HTTP for REST, and WebSocket later.
- PostgreSQL as the system of record, with Flyway migrations.
- `table_event` is an ordinary table that the service writes. It is not Pekko's persistence journal.
- Timers are worked out from stored timestamps, for example "task created at T, escalate at T + 2 min". Nothing depends on a timer that lives only in memory.

## Consequences

- A restart loses nothing, because the deadlines are stored as timestamps.
- The event log is plain SQL. Reports and tests can query it without Pekko. We do not get Pekko's event-sourcing tools for free, and must write the projections ourselves.
- With no clustering there is one service instance per environment. Scaling out means a new decision.
- We run Pekko, Postgres and the broker ourselves. Hosting is one EU VM with Docker Compose.
- Slice 1 ships the schema, the read endpoints and the task accept path, with no auth, escalation timers or WebSocket. Those come in later slices.
- If speed to pilot ever matters more than fit, doc 15 names Stack 2 as the alternative. Moving would need a new ADR.

## Sources

- [doc 15, Tech stack options](../15-tech-stack-options.md): requirements R1 to R3, Stack 1
