-- SKY Phase 12: one push reminder a week before an inactive account is deleted.
-- `delete_reminded` is the deadline a reminder was already sent for, so each deadline
-- gets at most one; using SKY moves `delete_after` on and re-arms it. A date, like
-- `delete_after`, and gone whenever auto-delete is off.
ALTER TABLE accounts
  ADD COLUMN delete_reminded date,
  ADD CONSTRAINT delete_reminded_needs_deadline CHECK (delete_reminded IS NULL OR delete_after IS NOT NULL);
