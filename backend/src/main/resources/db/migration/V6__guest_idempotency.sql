-- Slice 4: idempotent guest writes. A guest request that carries an Idempotency-Key is applied once per QR token
-- and key; a retry within 24 hours gets the original response back (the stored status and body), and the same key
-- with another request is a conflict. Rows are written in the transaction of the write they describe and deleted
-- once they are older than the window (the next keyed write sweeps them).
create table guest_idempotency (
    qr_token      text not null,
    idem_key      text not null,
    -- orders, call or bill
    action        text not null check (action in ('orders', 'call', 'bill')),
    -- SHA-256 of the canonical request (the lines of an order; empty for call and bill)
    request_hash  bytea not null,
    status        int not null,
    response      jsonb not null,
    created_at    timestamptz not null default now(),
    primary key (qr_token, idem_key)
);
create index guest_idempotency_created_idx on guest_idempotency (created_at);
