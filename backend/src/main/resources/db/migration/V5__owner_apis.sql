-- Slice 3, owner APIs and station pairing: menu names in English and soft delete, disabled memberships,
-- venue settings, sections, stations.

-- name stays the Albanian name (the guest page reads it); name_en is optional. A deleted row is hidden,
-- not removed: order lines snapshot names and prices, and deleting a category hides its items too.
alter table menu_category add column name_en text;
alter table menu_category add column deleted_at timestamptz;
alter table menu_item add column name_en text;
alter table menu_item add column deleted_at timestamptz;

-- A disabled member keeps their history but has no access and no PIN login at the venue.
alter table membership add column disabled_at timestamptz;

-- Venue settings. Escalation thresholds are overrides of the SERVISION_ESCALATION_MS_* defaults (null = default).
alter table venue add column languages text[] not null default array['sq', 'en']
    check (cardinality(languages) between 1 and 4);
alter table venue add column escalation_high_ms int
    check (escalation_high_ms is null or escalation_high_ms between 1000 and 86400000);
alter table venue add column escalation_medium_ms int
    check (escalation_medium_ms is null or escalation_medium_ms between 1000 and 86400000);
alter table venue add column escalation_low_ms int
    check (escalation_low_ms is null or escalation_low_ms between 1000 and 86400000);
-- a table in bill_requested or needs_clearing for longer than this is an alert
alter table venue add column table_alert_minutes int not null default 10
    check (table_alert_minutes between 1 and 240);

-- A section is a group of tables assigned to one waiter (user_id may be null while unassigned).
create table section (
    id          uuid primary key default gen_random_uuid(),
    venue_id    uuid not null references venue (id),
    name        text not null,
    user_id     uuid references app_user (id),
    sort_order  int not null default 0,
    unique (venue_id, name)
);
create index section_user_idx on section (user_id);

create table section_table (
    section_id  uuid not null references section (id) on delete cascade,
    table_id    uuid not null references dining_table (id),
    primary key (section_id, table_id)
);
create index section_table_table_idx on section_table (table_id);

-- A paired station. Its token is an ordinary session (kind 'station'); revoking the station revokes that session.
create table station (
    id                      uuid primary key default gen_random_uuid(),
    venue_id                uuid not null references venue (id),
    name                    text not null,
    public_key_pem          text not null,
    -- lower-case hex SHA-256 of the DER-encoded SPKI
    public_key_fingerprint  text not null,
    session_id              uuid not null unique references session (id),
    paired_at               timestamptz not null,
    last_seen_at            timestamptz not null,
    revoked_at              timestamptz
);
create index station_venue_idx on station (venue_id);

-- Pairing codes are stored as SHA-256 only. Single use: used_at is set by a conditional update.
create table station_pairing (
    id          uuid primary key default gen_random_uuid(),
    venue_id    uuid not null references venue (id),
    code_hash   bytea not null unique,
    created_by  uuid references app_user (id),
    created_at  timestamptz not null,
    expires_at  timestamptz not null,
    used_at     timestamptz
);
