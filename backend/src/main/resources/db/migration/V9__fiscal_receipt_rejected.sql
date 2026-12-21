-- A fiscal receipt that ATK refused is `rejected`, the name the journal and the `fiscal.receipt_rejected` event use.
-- Network failures are not a status: the receipt stays `queued` until it is sent.
alter table fiscal_receipt drop constraint fiscal_receipt_status_check;
update fiscal_receipt set status = 'rejected' where status = 'failed';
alter table fiscal_receipt add constraint fiscal_receipt_status_check check (status in ('queued', 'sent', 'rejected'));
