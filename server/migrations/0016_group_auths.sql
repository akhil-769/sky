-- SKY Phase 12: signed membership approvals (ADR-031).
-- Admins' phones only add someone new to a group's encryption if an admin's device
-- signed their approval (an invite, an approved request, or an invite link the person
-- proved they hold). The server keeps these signed blobs and hands them to admins; it
-- can't make or change one, because it has no admin's MLS signing key or link key.

-- The admin-signed public key of an invite link (its secret stays in the link).
ALTER TABLE group_links ADD COLUMN auth text CHECK (auth IS NULL OR length(auth) <= 2048);

CREATE TABLE group_auths (
  id          bigserial PRIMARY KEY,
  group_id    uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  auth        text NOT NULL CHECK (length(auth) <= 2048),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX group_auths_member ON group_auths (group_id, account_id);

ALTER TABLE group_auths ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_auths FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON group_auths USING (sky_system()) WITH CHECK (sky_system());
CREATE POLICY admin_read ON group_auths FOR SELECT USING (sky_system() OR sky_group_role(group_id) = 'admin');

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'sky_app') THEN
    GRANT SELECT, INSERT, DELETE ON group_auths TO sky_app;
    GRANT USAGE ON SEQUENCE group_auths_id_seq TO sky_app;
  END IF;
END $$;
