-- SKY: encrypted media in groups (photos, voice notes, files, videos).
-- Like 1:1 blobs (0002, 0007), the server holds only ciphertext; the key travels inside
-- the MLS message. Any current member may open one; view limits are counted per member.

CREATE TABLE group_blobs (
  id          uuid PRIMARY KEY,
  group_id    uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  owner       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  data        bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 50331648),
  max_views   smallint CHECK (max_views IS NULL OR max_views IN (1, 2, 3, 5)),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX group_blobs_expiry ON group_blobs (expires_at);
CREATE INDEX group_blobs_owner_live ON group_blobs (owner, expires_at);

-- Views used per member, for view-limited media.
CREATE TABLE group_blob_views (
  blob_id     uuid NOT NULL REFERENCES group_blobs(id) ON DELETE CASCADE,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  views       smallint NOT NULL DEFAULT 0,
  PRIMARY KEY (blob_id, account_id)
);

ALTER TABLE group_blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_blobs FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON group_blobs USING (sky_system()) WITH CHECK (sky_system());
CREATE POLICY member_read ON group_blobs FOR SELECT USING (sky_system() OR sky_group_role(group_id) IS NOT NULL);
ALTER TABLE group_blob_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_blob_views FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON group_blob_views USING (sky_system()) WITH CHECK (sky_system());

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'sky_app') THEN
    GRANT SELECT, INSERT, DELETE ON group_blobs TO sky_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON group_blob_views TO sky_app;
  END IF;
END $$;
