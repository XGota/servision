-- Schema v0: a subset of docs/14-data-model.md (sections 2 and 3, menu from section 8).
-- Ids are UUIDs. State strings match packages/domain (table-state.ts, task-state.ts).
-- TODO: organization, membership and table_session are not modelled yet; staff_user stands in
-- for user + membership (one venue per staff member) until real auth lands.

create table venue (
    id          uuid primary key default gen_random_uuid(),
    name        text not null,
    address     text,
    timezone    text not null default 'Europe/Belgrade',
    currency    char(3) not null default 'EUR',
    lifecycle   text not null default 'onboarding'
                check (lifecycle in ('onboarding', 'shadow', 'live', 'paused')),
    created_at  timestamptz not null default now()
);

create table area (
    id          uuid primary key default gen_random_uuid(),
    venue_id    uuid not null references venue (id),
    name        text not null,
    sort_order  int not null default 0,
    unique (venue_id, name)
);

create table staff_user (
    id            uuid primary key default gen_random_uuid(),
    venue_id      uuid not null references venue (id),
    display_name  text not null,
    role          text not null check (role in ('owner', 'co_manager', 'waiter')),
    pin_hash      text,
    created_at    timestamptz not null default now()
);

create table dining_table (
    id              uuid primary key default gen_random_uuid(),
    venue_id        uuid not null references venue (id),
    area_id         uuid not null references area (id),
    label           text not null,
    seats           int not null check (seats > 0),
    plan_geometry   jsonb,
    detection_mode  text not null default 'manual' check (detection_mode in ('camera', 'manual')),
    active          boolean not null default true,
    sort_order      int not null default 0,
    unique (venue_id, label)
);
create index dining_table_area_idx on dining_table (area_id);

create table table_state (
    table_id          uuid primary key references dining_table (id),
    state             text not null
                      check (state in ('free', 'seated', 'attended', 'ordered',
                                       'bill_requested', 'away', 'needs_clearing')),
    previous_state    text
                      check (previous_state in ('seated', 'attended', 'ordered', 'bill_requested')),
    since             timestamptz not null default now(),
    assigned_user_id  uuid references staff_user (id),
    camera_available  boolean not null default false,
    last_event_seq    bigint not null default 0,
    -- previous_state is remembered only while the table is away
    check ((state = 'away') = (previous_state is not null))
);

create table table_event (
    id               uuid primary key,
    venue_id         uuid not null references venue (id),
    table_id         uuid not null references dining_table (id),
    occurred_at      timestamptz not null,
    type             text not null,
    source           text not null check (source in ('camera', 'qr', 'staff', 'pos', 'system')),
    actor_user_id    uuid references staff_user (id),
    confidence       real,
    source_device_id uuid,
    source_seq       bigint,
    payload          jsonb
);
create index table_event_table_idx on table_event (table_id, occurred_at);

create table menu_category (
    id          uuid primary key default gen_random_uuid(),
    venue_id    uuid not null references venue (id),
    name        text not null,
    sort_order  int not null default 0
);

create table menu_item (
    id           uuid primary key default gen_random_uuid(),
    venue_id     uuid not null references venue (id),
    category_id  uuid not null references menu_category (id),
    name         text not null,
    -- gross price in EUR 0.0001 units (ATK convention); EUR 1.20 = 12000
    price_e4     bigint not null check (price_e4 >= 0),
    -- A exempt, C 0 %, D 8 %, E 18 %
    vat_letter   char(1) not null check (vat_letter in ('A', 'C', 'D', 'E')),
    available    boolean not null default true,
    sort_order   int not null default 0
);

create table task (
    id                uuid primary key default gen_random_uuid(),
    venue_id          uuid not null references venue (id),
    table_id          uuid not null references dining_table (id),
    type              text not null check (type in ('greet', 'confirm_order', 'call', 'bring_bill', 'clear')),
    priority          text not null check (priority in ('high', 'medium', 'low')),
    status            text not null default 'open'
                      check (status in ('open', 'accepted', 'done', 'escalated', 'cancelled', 'merged')),
    escalation_level  int not null default 0 check (escalation_level >= 0),
    created_at        timestamptz not null default now(),
    accepted_by       uuid references staff_user (id),
    accepted_at       timestamptz
);
create index task_venue_status_idx on task (venue_id, status);
