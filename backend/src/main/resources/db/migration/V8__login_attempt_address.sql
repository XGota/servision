-- The client address of a login attempt, in its own column: the per-address lockout is `subject = ? and address = ?`
-- and the per-subject ceiling is `subject = ?`, so nothing a user types can be mistaken for the other part.
-- Rows from before this column keep a null address and count only toward the subject ceiling.
alter table login_attempt add column address text;
create index login_attempt_address_idx on login_attempt (subject, address, attempted_at);
