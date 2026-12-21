-- Slice 3: users, memberships, sessions, lockout and audit (docs/14 section 1, reduced).
-- staff_user is folded into app_user + membership, keeping every id, so tasks, events and table
-- assignments of slices 1 and 2 stay valid.

-- Email is stored lower-case by the application and kept unique case-insensitively here as well.
-- Waiters have no email or password: they sign in with the venue code and a PIN.
create table app_user (
    id             uuid primary key default gen_random_uuid(),
    email          text,
    display_name   text not null,
    phone          text,
    -- 'pbkdf2-sha256$<iterations>$<salt b64>$<hash b64>': the parameters travel with the hash
    password_hash  text,
    -- AES-GCM ciphertext ('v1:' + base64url(iv || ciphertext)) under SERVISION_SECRET_KEY, admins only
    totp_secret    text,
    -- last accepted 30-second step, so a code cannot be replayed
    totp_last_step bigint,
    is_admin       boolean not null default false,
    disabled       boolean not null default false,
    created_at     timestamptz not null default now(),
    check (not is_admin or (email is not null and password_hash is not null and totp_secret is not null))
);
create unique index app_user_email_key on app_user (lower(email));

create table membership (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references app_user (id),
    venue_id    uuid not null references venue (id),
    role        text not null check (role in ('owner', 'manager', 'waiter')),
    created_at  timestamptz not null default now(),
    unique (user_id, venue_id)
);
create index membership_venue_idx on membership (venue_id);

-- The short code staff type with their PIN. Case-insensitive.
alter table venue add column staff_code text;
create unique index venue_staff_code_key on venue (upper(staff_code));

create table staff_pin (
    membership_id  uuid primary key references membership (id) on delete cascade,
    pin_hash       text not null,
    updated_at     timestamptz not null default now()
);

-- Only the SHA-256 of the bearer token is stored. kind 'user' sessions carry the user's own
-- memberships; 'staff' sessions are limited to one venue; 'station' sessions belong to a venue
-- and no user. admin is true only for sessions that passed the TOTP check.
create table session (
    id          uuid primary key default gen_random_uuid(),
    token_hash  bytea not null unique,
    user_id     uuid references app_user (id),
    kind        text not null check (kind in ('user', 'staff', 'station')),
    venue_id    uuid references venue (id),
    admin       boolean not null default false,
    created_at  timestamptz not null default now(),
    expires_at  timestamptz not null,
    revoked_at  timestamptz,
    check (kind = 'station' or user_id is not null),
    check (kind = 'user' or venue_id is not null)
);
create index session_user_idx on session (user_id);

-- subject is 'email:<lower-case email>' or 'venue:<UPPER staff code>'. Failures per subject drive the lockout.
create table login_attempt (
    id            bigint generated always as identity primary key,
    subject       text not null,
    success       boolean not null,
    attempted_at  timestamptz not null
);
create index login_attempt_subject_idx on login_attempt (subject, attempted_at);
create index login_attempt_time_idx on login_attempt (attempted_at);

create table audit_log (
    id             bigint generated always as identity primary key,
    at             timestamptz not null default now(),
    actor_user_id  uuid references app_user (id),
    action         text not null,
    venue_id       uuid references venue (id),
    details        jsonb not null default '{}'::jsonb
);
create index audit_log_at_idx on audit_log (at);

-- staff_user -> app_user + membership, same ids; co_manager becomes manager
insert into app_user (id, display_name, created_at)
select id, display_name, created_at from staff_user;
insert into membership (user_id, venue_id, role, created_at)
select id, venue_id, case role when 'co_manager' then 'manager' else role end, created_at from staff_user;

-- move the foreign keys that pointed at staff_user, then retire it
alter table table_state drop constraint table_state_assigned_user_id_fkey;
alter table table_event drop constraint table_event_actor_user_id_fkey;
alter table task drop constraint task_accepted_by_fkey;
alter table task drop constraint task_done_by_fkey;
alter table table_state add foreign key (assigned_user_id) references app_user (id);
alter table table_event add foreign key (actor_user_id) references app_user (id);
alter table task add foreign key (accepted_by) references app_user (id);
alter table task add foreign key (done_by) references app_user (id);
drop table staff_user;
