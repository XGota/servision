-- Dev seed, applied only when SERVISION_SEED=true. Repeatable (R__) and idempotent, so it never
-- blocks later versioned migrations (V2, ...) and a database seeded once still starts without it.
-- Fixed ids so the mobile app can hard-code them.
--   venue Kafe Liria          00000000-0000-4000-8000-000000000001
--   waiter Arta               00000000-0000-4000-8000-000000000101   PIN 1234
--   waiter Blerim             00000000-0000-4000-8000-000000000102   PIN 5678
--   owner Drita               00000000-0000-4000-8000-000000000103   drita@kafeliria.test / liria-owner-dev
--   admin ops                 00000000-0000-4000-8000-000000000901   ops@servision.test / ops-admin-dev + TOTP
--   staff venue code          LIRIA
--   tables T1..T8             00000000-0000-4000-8000-00000000020{1..8}
--   tasks (open)              00000000-0000-4000-8000-00000000050{1..3}
--   sections Salla / Terasa   00000000-0000-4000-8000-00000000060{1,2}
--   QR tokens T1..T8          liria-t1 .. liria-t8

insert into venue (id, name, address, timezone, currency, lifecycle) values
    ('00000000-0000-4000-8000-000000000001', 'Kafe Liria', 'Rruga Nëna Terezë, Prishtinë', 'Europe/Belgrade', 'EUR', 'live')
on conflict do nothing;

-- Dev credentials, see backend/README.md. Hashes are PBKDF2-HMAC-SHA256 (310000 iterations) made with
-- ks.servision.backend.Passwords. The admin's TOTP secret is the RFC 6238 test key (Base32
-- GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ) encrypted with the fixed dev key and bound to the admin's id; it only
-- decrypts when the server runs with the dev key, i.e. SERVISION_SEED=true and no SERVISION_SECRET_KEY.
insert into app_user (id, email, display_name, password_hash, totp_secret, is_admin) values
    ('00000000-0000-4000-8000-000000000101', null, 'Arta', null, null, false),
    ('00000000-0000-4000-8000-000000000102', null, 'Blerim', null, null, false),
    ('00000000-0000-4000-8000-000000000103', 'drita@kafeliria.test', 'Drita',
     'pbkdf2-sha256$310000$MGzNjgo3hw+M75jMo5gEAQ$VNMr30nhCc4kl/fXQz8mgDC9sp73/PtESLB/aWJ7Rv4', null, false),
    ('00000000-0000-4000-8000-000000000901', 'ops@servision.test', 'Servision Ops',
     'pbkdf2-sha256$310000$yxOXwaO/R7kbiXRx9cEExQ$FhoftvbTaKhtZ4pIOUKUmZNLB1b/ag7hpkA8HxgpuP4',
     'v1:XB7Z0IpbeFeSPW-GpsG7bwZTTuAosRCuoIE5zkVD8o94jTB0BFVebXU-dBo0Rd6R', true)
-- A database upgraded from before V4 already has these ids (copied from staff_user, without credentials):
-- fill in what is missing, never overwrite what is there.
on conflict (id) do update set
    email = coalesce(app_user.email, excluded.email),
    password_hash = coalesce(app_user.password_hash, excluded.password_hash),
    totp_secret = coalesce(app_user.totp_secret, excluded.totp_secret),
    is_admin = app_user.is_admin or excluded.is_admin;

insert into membership (user_id, venue_id, role) values
    ('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000001', 'waiter'),
    ('00000000-0000-4000-8000-000000000102', '00000000-0000-4000-8000-000000000001', 'waiter'),
    ('00000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000001', 'owner')
on conflict do nothing;

update venue set staff_code = 'LIRIA'
where id = '00000000-0000-4000-8000-000000000001' and staff_code is null;

insert into staff_pin (membership_id, pin_hash)
select m.id, v.pin_hash
from (values
    ('00000000-0000-4000-8000-000000000101'::uuid, 'pbkdf2-sha256$310000$wHEiHbcQl5ArHEs/qe0gVA$kyqZbu5afQ4guusA86PZLT2JOonTduFvpI47F9KZTIc'),
    ('00000000-0000-4000-8000-000000000102'::uuid, 'pbkdf2-sha256$310000$vDLI789+o8QKRev7PDXwBA$xrhd/GsqPmxpJA0FJhcIqFz0FOrkVYA54dNh/j1HvRo')
) as v (user_id, pin_hash)
join membership m on m.user_id = v.user_id and m.venue_id = '00000000-0000-4000-8000-000000000001'
on conflict do nothing;

insert into area (id, venue_id, name, sort_order) values
    ('00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000001', 'Salla',  1),
    ('00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000001', 'Terasa', 2)
on conflict do nothing;

insert into dining_table (id, venue_id, area_id, label, seats, sort_order, qr_token) values
    ('00000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011', 'T1', 2, 1, 'liria-t1'),
    ('00000000-0000-4000-8000-000000000202', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011', 'T2', 4, 2, 'liria-t2'),
    ('00000000-0000-4000-8000-000000000203', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011', 'T3', 4, 3, 'liria-t3'),
    ('00000000-0000-4000-8000-000000000204', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011', 'T4', 2, 4, 'liria-t4'),
    ('00000000-0000-4000-8000-000000000205', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011', 'T5', 6, 5, 'liria-t5'),
    ('00000000-0000-4000-8000-000000000206', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000012', 'T6', 4, 6, 'liria-t6'),
    ('00000000-0000-4000-8000-000000000207', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000012', 'T7', 4, 7, 'liria-t7'),
    ('00000000-0000-4000-8000-000000000208', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000012', 'T8', 2, 8, 'liria-t8')
on conflict do nothing;

-- A database seeded before V2 got random backfilled tokens (the insert above skips existing rows);
-- give the seeded tables their known dev tokens. Dev only: this resets a rotated seeded token
-- whenever this file changes.
update dining_table set qr_token = 'liria-' || lower(label)
where venue_id = '00000000-0000-4000-8000-000000000001' and label ~ '^T[1-8]$'
  and qr_token <> 'liria-' || lower(label);

insert into table_state (table_id, state, previous_state, since, visit_started_at, assigned_user_id) values
    ('00000000-0000-4000-8000-000000000201', 'free', null, now() - interval '40 minutes', null, null),
    ('00000000-0000-4000-8000-000000000202', 'ordered', null, now() - interval '6 minutes', now() - interval '6 minutes', '00000000-0000-4000-8000-000000000101'),
    ('00000000-0000-4000-8000-000000000203', 'attended', null, now() - interval '12 minutes', now() - interval '12 minutes', '00000000-0000-4000-8000-000000000101'),
    ('00000000-0000-4000-8000-000000000204', 'seated', null, now() - interval '1 minutes', now() - interval '1 minutes', null),
    ('00000000-0000-4000-8000-000000000205', 'bill_requested', null, now() - interval '5 minutes', now() - interval '5 minutes', '00000000-0000-4000-8000-000000000102'),
    ('00000000-0000-4000-8000-000000000206', 'away', 'attended', now() - interval '4 minutes', now() - interval '4 minutes', '00000000-0000-4000-8000-000000000102'),
    ('00000000-0000-4000-8000-000000000207', 'needs_clearing', null, now() - interval '3 minutes', null, null),
    ('00000000-0000-4000-8000-000000000208', 'free', null, now() - interval '90 minutes', null, null)
on conflict do nothing;

-- name is the Albanian name; name_en (V5) is filled in for rows seeded before it existed, never overwritten.
insert into menu_category (id, venue_id, name, name_en, sort_order) values
    ('00000000-0000-4000-8000-000000000301', '00000000-0000-4000-8000-000000000001', 'Kafe', 'Coffee', 1),
    ('00000000-0000-4000-8000-000000000302', '00000000-0000-4000-8000-000000000001', 'Pije', 'Drinks', 2)
on conflict (id) do update set name_en = coalesce(menu_category.name_en, excluded.name_en);

-- prices in EUR 0.0001 units; VAT letter E (18 %) except water (D, 8 %)
insert into menu_item (id, venue_id, category_id, name, name_en, price_e4, vat_letter, sort_order) values
    ('00000000-0000-4000-8000-000000000401', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000301', 'Makiato',    'Macchiato',  10000, 'E', 1),
    ('00000000-0000-4000-8000-000000000402', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000301', 'Espresso',   'Espresso',    8000, 'E', 2),
    ('00000000-0000-4000-8000-000000000403', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000301', 'Çaj',        'Tea',        10000, 'E', 3),
    ('00000000-0000-4000-8000-000000000404', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000302', 'Ujë',        'Water',       6000, 'D', 1),
    ('00000000-0000-4000-8000-000000000405', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000302', 'Birrë Peja', 'Peja beer', 20000, 'E', 2)
on conflict (id) do update set name_en = coalesce(menu_item.name_en, excluded.name_en);

-- Priority beats age: the call (high, 2 min) and the bill (high, 5 min) both sort above the
-- newer medium confirm_order (1 min).
insert into task (id, venue_id, table_id, type, priority, status, created_at) values
    ('00000000-0000-4000-8000-000000000501', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000203', 'call',          'high',   'open', now() - interval '2 minutes'),
    ('00000000-0000-4000-8000-000000000502', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000205', 'bring_bill',    'high',   'open', now() - interval '5 minutes'),
    ('00000000-0000-4000-8000-000000000503', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000202', 'confirm_order', 'medium', 'open', now() - interval '1 minute')
on conflict do nothing;

-- Sections (V5): Arta covers the hall, Blerim the terrace. Ids 0601, 0602.
insert into section (id, venue_id, name, user_id, sort_order) values
    ('00000000-0000-4000-8000-000000000601', '00000000-0000-4000-8000-000000000001', 'Salla',  '00000000-0000-4000-8000-000000000101', 1),
    ('00000000-0000-4000-8000-000000000602', '00000000-0000-4000-8000-000000000001', 'Terasa', '00000000-0000-4000-8000-000000000102', 2)
on conflict do nothing;

insert into section_table (section_id, table_id)
select case when t.label in ('T1', 'T2', 'T3', 'T4', 'T5')
            then '00000000-0000-4000-8000-000000000601'::uuid
            else '00000000-0000-4000-8000-000000000602'::uuid end, t.id
from dining_table t
where t.venue_id = '00000000-0000-4000-8000-000000000001' and t.label ~ '^T[1-8]$'
on conflict do nothing;
