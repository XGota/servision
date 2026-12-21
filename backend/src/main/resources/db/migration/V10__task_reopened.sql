-- An accepted task that goes back to open (its waiter was disabled, or the guest asked again after 5 minutes) escalates
-- from this moment, not from created_at.
alter table task add column reopened_at timestamptz;
