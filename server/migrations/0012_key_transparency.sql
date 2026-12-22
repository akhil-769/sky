-- SKY Phase 10: key transparency (ADR-024).
--
-- An Auditable Key Directory (Meta's AKD) maps each username to the account's Signal
-- identity key. Every change is published in an epoch whose root hash the server signs;
-- phones verify lookups of their contacts and the full history of their own entry, and
-- anyone can verify that the directory only ever grew (append-only proofs).
--
-- These tables hold nothing secret: proofs reveal only the entry asked for (labels are
-- hidden behind a VRF). The app role may add to the log but never rewrite it: signed
-- heads and published values are INSERT-only.

-- AKD's tree: the aZKS record and tree nodes, by AKD's binary record id, in SKY's own
-- versioned encoding (server/src/kt.rs). Nodes are updated in place as the tree grows.
CREATE TABLE kt_store (
  id    bytea PRIMARY KEY CHECK (octet_length(id) BETWEEN 1 AND 64),
  data  bytea NOT NULL CHECK (octet_length(data) <= 512)
);

-- Every published value: (label, epoch) -> version, the value's tree label, the value.
CREATE TABLE kt_values (
  label       bytea  NOT NULL CHECK (octet_length(label) BETWEEN 1 AND 64),
  epoch       bigint NOT NULL CHECK (epoch > 0),
  version     bigint NOT NULL CHECK (version > 0),
  node_label  bytea  NOT NULL CHECK (octet_length(node_label) = 32),
  node_len    integer NOT NULL CHECK (node_len BETWEEN 0 AND 256),
  value       bytea  NOT NULL CHECK (octet_length(value) <= 256),
  PRIMARY KEY (label, epoch)
);

-- Signed epoch heads, for phones and auditors: Ed25519 over
-- "SKY-KT-v1|head|" || epoch (8 bytes, big endian) || root.
CREATE TABLE kt_heads (
  epoch         bigint PRIMARY KEY CHECK (epoch > 0),
  root          bytea NOT NULL CHECK (octet_length(root) = 32),
  signature     bytea NOT NULL CHECK (octet_length(signature) = 64),
  published_at  timestamptz NOT NULL DEFAULT now()
);

-- Changes waiting for the next epoch (one per username; the latest wins).
CREATE TABLE kt_pending (
  label      bytea PRIMARY KEY CHECK (octet_length(label) BETWEEN 1 AND 64),
  value      bytea NOT NULL CHECK (octet_length(value) <= 256),
  queued_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- The public keys this directory was built with. The server refuses to open it with
-- other keys: a VRF key change would make every existing label unreachable.
CREATE TABLE kt_meta (
  id           smallint PRIMARY KEY CHECK (id = 1),
  signing_key  bytea NOT NULL CHECK (octet_length(signing_key) = 32),
  vrf_key      bytea NOT NULL CHECK (octet_length(vrf_key) = 32)
);

ALTER TABLE kt_meta    ENABLE ROW LEVEL SECURITY;
ALTER TABLE kt_meta    FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON kt_meta    USING (sky_system()) WITH CHECK (sky_system());
ALTER TABLE kt_store   ENABLE ROW LEVEL SECURITY;
ALTER TABLE kt_store   FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON kt_store   USING (sky_system()) WITH CHECK (sky_system());
ALTER TABLE kt_values  ENABLE ROW LEVEL SECURITY;
ALTER TABLE kt_values  FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON kt_values  USING (sky_system()) WITH CHECK (sky_system());
ALTER TABLE kt_heads   ENABLE ROW LEVEL SECURITY;
ALTER TABLE kt_heads   FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON kt_heads   USING (sky_system()) WITH CHECK (sky_system());
ALTER TABLE kt_pending ENABLE ROW LEVEL SECURITY;
ALTER TABLE kt_pending FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON kt_pending USING (sky_system()) WITH CHECK (sky_system());

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'sky_app') THEN
    GRANT SELECT, INSERT, UPDATE ON kt_store TO sky_app;          -- tree nodes change; never deleted
    GRANT SELECT, INSERT ON kt_values, kt_heads, kt_meta TO sky_app;  -- append-only
    GRANT SELECT, INSERT, UPDATE, DELETE ON kt_pending TO sky_app;
  END IF;
END $$;
