-- Station, sales and fiscal (docs/14-data-model.md section 8) as the cloud keeps it, plus Expo push tokens.
-- The station is the writer: it makes every id below and sends them in events (see StationSync); the cloud copies them.
-- Money is in minor units (cents) unless the column says e4 (EUR 0.0001, the ATK unit price).

-- Position of a station in its own event sequence: the last event it sent that the cloud applied.
alter table station add column last_event_seq bigint not null default 0;

-- Every event a station sent, once. (station_id, id) is what makes ingest idempotent by event id;
-- (station_id, seq) is the station's sequence, which must arrive without gaps.
create table station_event (
    station_id   uuid not null references station (id),
    id           uuid not null,
    seq          bigint not null check (seq >= 1),
    type         text not null,
    occurred_at  timestamptz not null,
    received_at  timestamptz not null default now(),
    payload      jsonb not null,
    -- SHA-256 of the canonical JSON of occurredAt and data: a resend with the same id must match it
    payload_hash bytea not null,
    -- the log is append-only: an event the cloud cannot apply is kept here as refused, with why, and the sequence moves on
    status       text not null default 'applied' check (status in ('applied', 'refused')),
    refusal_code text,
    refusal_field text,
    primary key (station_id, id),
    unique (station_id, seq)
);

create index station_event_refused_idx on station_event (received_at) where status = 'refused';

create table bill (
    id          uuid primary key,
    venue_id    uuid not null references venue (id),
    station_id  uuid not null references station (id),
    -- null for a counter sale
    tab_id      uuid references tab (id),
    table_id    uuid references dining_table (id),
    kind        text not null check (kind in ('table', 'counter', 'takeaway')),
    status      text not null default 'open' check (status in ('open', 'paying', 'paid', 'cancelled')),
    opened_at   timestamptz not null,
    closed_at   timestamptz
);
create index bill_venue_opened_idx on bill (venue_id, opened_at desc);
create index bill_table_idx on bill (table_id);

create table bill_line (
    id             uuid primary key,
    bill_id        uuid not null references bill (id),
    -- from a QR order; null for a line typed on the station or a waiter phone
    order_line_id  uuid references order_line (id),
    -- snapshot, e.g. {"sq":"Makiato","en":"Macchiato"}
    name_i18n      jsonb not null,
    qty_milli      bigint not null check (qty_milli > 0),
    unit_price_e4  bigint not null check (unit_price_e4 >= 0),
    vat_letter     char(1) not null check (vat_letter in ('A', 'C', 'D', 'E')),
    status         text not null default 'draft' check (status in ('draft', 'sent', 'voided', 'comped')),
    sent_at        timestamptz,
    reason         text
);
create index bill_line_bill_idx on bill_line (bill_id);

create table bill_part (
    id              uuid primary key,
    bill_id         uuid not null references bill (id),
    part_no         int not null check (part_no >= 1),
    split           text not null check (split in ('whole', 'by_item', 'equal', 'per_guest')),
    discount_minor  bigint not null default 0 check (discount_minor >= 0),
    total_minor     bigint not null check (total_minor >= 0),
    -- deferred so a re-split can renumber parts within one event (StationSync checks it at the end of the event)
    constraint bill_part_no_unique unique (bill_id, part_no) deferrable initially deferred
);

create table payment (
    id              uuid primary key,
    bill_part_id    uuid not null references bill_part (id),
    method          text not null check (method in ('cash', 'card', 'other')),
    amount_minor    bigint not null check (amount_minor >= 0),
    tendered_minor  bigint check (tendered_minor >= 0),
    change_minor    bigint check (change_minor >= 0),
    -- outside the sale and VAT
    tip_minor       bigint not null default 0 check (tip_minor >= 0),
    terminal_ref    text,
    -- the station's operator; there is no operator table yet, so no foreign key
    operator_id     uuid,
    paid_at         timestamptz not null
);
create index payment_part_idx on payment (bill_part_id);

-- The cloud's copy of a receipt the station signed (and, when online, sent to ATK). The coupon is stored as issued
-- (payload_b64 is the signed Protobuf PosCoupon): there is deliberately no per-line return ledger here.
create table fiscal_receipt (
    id                    uuid primary key,
    venue_id              uuid not null references venue (id),
    station_id            uuid not null references station (id),
    -- the bill it belongs to; set from the part when there is one, and may stand alone (a receipt not tied to a part)
    bill_id               uuid references bill (id),
    bill_part_id          uuid references bill_part (id),
    type                  text not null check (type in ('sale', 'cancel', 'return')),
    -- a cancel or return is a new receipt that points at the original
    reference_receipt_id  uuid references fiscal_receipt (id),
    -- ATK coupon id, unique across the business
    coupon_id             text,
    -- the number printed on the receipt (NUIKF, up to 16 characters)
    receipt_no            text not null,
    daily_no              int,
    total_minor           bigint not null,
    tax_groups            jsonb,
    payload_b64           text not null,
    signature             text not null,
    qr_payload            text,
    -- from ATK, once sent
    transaction_no        text,
    issued_offline        boolean not null default false,
    issued_at             timestamptz not null,
    sent_at               timestamptz,
    status                text not null default 'queued' check (status in ('queued', 'sent', 'failed')),
    failure_reason        text,
    check ((type = 'sale') = (reference_receipt_id is null))
);
create unique index fiscal_receipt_coupon_idx on fiscal_receipt (coupon_id) where coupon_id is not null;
create index fiscal_receipt_venue_idx on fiscal_receipt (venue_id, issued_at desc);
create index fiscal_receipt_reference_idx on fiscal_receipt (reference_receipt_id);
create index fiscal_receipt_part_idx on fiscal_receipt (bill_part_id);
create index fiscal_receipt_bill_idx on fiscal_receipt (bill_id);

create table shift (
    id                   uuid primary key,
    venue_id             uuid not null references venue (id),
    station_id           uuid not null references station (id),
    -- the station's operator (no operator table yet)
    opened_by            uuid,
    float_minor          bigint not null default 0 check (float_minor >= 0),
    expected_cash_minor  bigint,
    counted_cash_minor   bigint,
    variance_minor       bigint,
    opened_at            timestamptz not null,
    closed_at            timestamptz
);
create index shift_station_idx on shift (station_id, opened_at desc);

-- Expo push tokens, one per user and device. session_id is the session that registered the token: signing out (or
-- any revocation or expiry of that session) stops the pushes to that device, and a token is never kept for two users.
create table push_token (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references app_user (id),
    device_id   text not null,
    token       text not null,
    platform    text check (platform in ('ios', 'android')),
    session_id  uuid references session (id) on delete set null,
    created_at  timestamptz not null,
    updated_at  timestamptz not null,
    unique (user_id, device_id),
    unique (token)
);
create index push_token_session_idx on push_token (session_id);
