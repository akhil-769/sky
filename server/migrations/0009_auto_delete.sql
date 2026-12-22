-- SKY Phase 7: delete an account after a period of inactivity (opt-in).
-- Only a DATE is kept (no time of day), and only while the setting is on, so the
-- server holds no finer record of when someone was last active than it needs.
-- Readable only by the account itself (existing RLS on accounts; never in a
-- public profile).
ALTER TABLE accounts
  ADD COLUMN autodelete_days smallint CHECK (autodelete_days IN (30, 90, 183, 365)),
  ADD COLUMN delete_after date,
  ADD CONSTRAINT autodelete_both CHECK ((autodelete_days IS NULL) = (delete_after IS NULL));
CREATE INDEX accounts_delete_after ON accounts (delete_after) WHERE delete_after IS NOT NULL;
