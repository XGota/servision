-- Slice 2: guest QR access, tabs and orders, task completion, escalation index.

-- The QR token is the guest's only capability. The default makes it random for every new table and
-- backfills existing rows (a volatile default is evaluated per row). Rotating a token is an UPDATE.
alter table dining_table
    add column qr_token text not null default replace(gen_random_uuid()::text, '-', '');
alter table dining_table add constraint dining_table_qr_token_key unique (qr_token);

-- One open tab per table (docs/14 section 4); closed when the table leaves the occupied states.
-- TODO: session_id, locked tabs and participants arrive with table_session.
create table tab (
    id                     uuid primary key default gen_random_uuid(),
    venue_id               uuid not null references venue (id),
    table_id               uuid not null references dining_table (id),
    status                 text not null default 'open'
                           check (status in ('open', 'locked', 'bill_requested', 'closed')),
    first_order_confirmed  boolean not null default false,
    opened_at              timestamptz not null default now(),
    closed_at              timestamptz
);
create unique index tab_one_open_per_table on tab (table_id) where status <> 'closed';

create table guest_order (
    id          uuid primary key default gen_random_uuid(),
    tab_id      uuid not null references tab (id),
    status      text not null default 'pending_confirm'
                check (status in ('pending_confirm', 'confirmed', 'rejected', 'sent', 'served')),
    total_e4    bigint not null check (total_e4 >= 0),
    placed_at   timestamptz not null default now()
);
create index guest_order_tab_idx on guest_order (tab_id);

-- Names and prices are snapshotted, so menu edits never rewrite history. Prices are gross, in
-- EUR 0.0001 units, like menu_item.price_e4.
create table order_line (
    id                      uuid primary key default gen_random_uuid(),
    order_id                uuid not null references guest_order (id),
    menu_item_id            uuid references menu_item (id),
    name_snapshot           text not null,
    unit_price_e4_snapshot  bigint not null check (unit_price_e4_snapshot >= 0),
    vat_letter              char(1) not null check (vat_letter in ('A', 'C', 'D', 'E')),
    quantity                int not null check (quantity > 0)
);
create index order_line_order_idx on order_line (order_id);

alter table task add column done_at timestamptz;
alter table task add column done_by uuid references staff_user (id);

-- Escalation recovery scans the unfinished tasks of a venue by age.
create index task_escalation_idx on task (venue_id, created_at) where status in ('open', 'escalated');
