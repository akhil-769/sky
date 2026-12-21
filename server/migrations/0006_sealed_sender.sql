-- Phase 4: sealed sender (ADR-018).
-- A sealed envelope has no sender: the relay learns only the recipient. To stop
-- strangers from using that to spam anyone, a sealed send must present the
-- recipient's access key, which the recipient shares only with their connections
-- (end-to-end encrypted) and rotates when they remove or block someone.

ALTER TABLE envelopes ALTER COLUMN sender DROP NOT NULL;

-- Only a hash is kept: the key is 16 random bytes, so SHA-256 is enough.
CREATE TABLE access_keys (
  account_id  uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  key_hash    bytea NOT NULL CHECK (octet_length(key_hash) = 32),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE access_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_keys FORCE ROW LEVEL SECURITY;
-- Set by the owner; checked by the server in an elevated transaction (the caller of
-- a sealed send is anonymous).
CREATE POLICY own ON access_keys USING (account_id = sky_current_account() OR sky_system())
  WITH CHECK (account_id = sky_current_account() OR sky_system());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sky_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON access_keys TO sky_app;
  END IF;
END $$;
