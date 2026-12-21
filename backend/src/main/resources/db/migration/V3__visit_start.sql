-- A visit is the stretch from a table leaving free/needs_clearing to the next time it ends.
-- Tasks created before the current visit began belong to an earlier party.
alter table table_state add column visit_started_at timestamptz;
update table_state set visit_started_at = since where state not in ('free', 'needs_clearing');
