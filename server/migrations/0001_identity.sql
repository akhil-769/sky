-- SKY Phase 2: identity, sessions, connections, QR, pairing, recovery.
-- Design rules (docs/security/DECISIONS.md):
--   * No presence: there is no last_seen / online column anywhere (ADR-006).
--   * Secrets are stored only as hashes (tokens, codes, verifiers).
--   * Per-user tables use row-level security keyed on sky.account_id, as a second
--     layer behind the API's own authorisation checks.

CREATE FUNCTION sky_current_account() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('sky.account_id', true), '')::uuid $$;

-- A few operations legitimately touch other people's rows (registration, redeeming
-- someone else's QR/pairing code, recovery). Handlers opt in explicitly per transaction.
CREATE FUNCTION sky_system() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('sky.system', true), '') = 'on' $$;

CREATE TABLE accounts (
  id               uuid PRIMARY KEY,
  username         text NOT NULL CHECK (username ~ '^[a-z][a-z0-9._]{2,19}$'),
  sky_id           text NOT NULL UNIQUE,
  discoverable     boolean NOT NULL DEFAULT true,
  display_name     text CHECK (char_length(display_name) <= 32),
  bio              text CHECK (char_length(bio) <= 120),
  avatar           jsonb CHECK (octet_length(avatar::text) <= 2048),
  strangers_see    jsonb NOT NULL DEFAULT '{"displayName": false, "avatar": true, "bio": false}',
  recovery_hash    bytea NOT NULL CHECK (length(recovery_hash) = 32),
  reglock_salt     bytea CHECK (length(reglock_salt) = 16),
  reglock_hash     text,
  recovery_failures integer NOT NULL DEFAULT 0,
  recovery_next_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX accounts_username_key ON accounts (username);

CREATE TABLE devices (
  id          uuid PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  public_key  bytea NOT NULL UNIQUE CHECK (length(public_key) = 32),
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

CREATE TABLE challenges (
  id          uuid PRIMARY KEY,
  nonce       bytea NOT NULL,
  purpose     text NOT NULL CHECK (purpose IN ('register', 'login', 'refresh', 'recover')),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);

CREATE TABLE sessions (
  id             uuid PRIMARY KEY,
  account_id     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device_id      uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  refresh_hash   bytea NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  refreshed_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  revoke_reason  text
);
-- Every refresh token a session has ever used. Presenting one again = theft signal.
CREATE TABLE refresh_history (
  refresh_hash bytea PRIMARY KEY,
  session_id   uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE
);
CREATE TABLE access_tokens (
  token_hash  bytea PRIMARY KEY,
  session_id  uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL
);

CREATE TABLE connection_requests (
  id            uuid PRIMARY KEY,
  from_account  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  to_account    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  via           text NOT NULL CHECK (via IN ('username', 'qr', 'pairing')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (from_account, to_account),
  CHECK (from_account <> to_account)
);

-- One row per direction so each owner sees only their own rows under RLS.
CREATE TABLE connections (
  owner       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  peer        uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, peer)
);

CREATE TABLE blocks (
  blocker     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  blocked     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker, blocked)
);

CREATE TABLE qr_tokens (
  account_id  uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash  bytea NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pairing_codes (
  code_hash   bytea PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE INDEX pairing_codes_account ON pairing_codes (account_id);

-- Row-level security ---------------------------------------------------------
-- Public profile fields are readable by any signed-in caller (the API decides which
-- fields to return); only the account itself may change its row.
ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_all ON accounts FOR SELECT USING (true);
CREATE POLICY own_insert ON accounts FOR INSERT WITH CHECK (sky_system());
CREATE POLICY own_update ON accounts FOR UPDATE USING (id = sky_current_account() OR sky_system());
CREATE POLICY own_delete ON accounts FOR DELETE USING (id = sky_current_account() OR sky_system());

ALTER TABLE devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE connection_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE qr_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE pairing_codes ENABLE ROW LEVEL SECURITY;

CREATE POLICY own ON devices USING (account_id = sky_current_account() OR sky_system());
CREATE POLICY own ON sessions USING (account_id = sky_current_account() OR sky_system());
CREATE POLICY own ON connection_requests
  USING (from_account = sky_current_account() OR to_account = sky_current_account() OR sky_system())
  WITH CHECK (from_account = sky_current_account() OR sky_system());
CREATE POLICY own ON connections USING (owner = sky_current_account() OR sky_system());
CREATE POLICY own ON blocks USING (blocker = sky_current_account() OR sky_system());
CREATE POLICY own ON qr_tokens USING (account_id = sky_current_account() OR sky_system());
CREATE POLICY own ON pairing_codes USING (account_id = sky_current_account() OR sky_system());

-- FORCE makes the policies bind the table owner too, so nothing but sky_system()
-- can bypass them.
ALTER TABLE accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE devices FORCE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE connection_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE connections FORCE ROW LEVEL SECURITY;
ALTER TABLE blocks FORCE ROW LEVEL SECURITY;
ALTER TABLE qr_tokens FORCE ROW LEVEL SECURITY;
ALTER TABLE pairing_codes FORCE ROW LEVEL SECURITY;

-- The runtime role gets data access only: no DDL, and it does not own the tables,
-- so the policies above always apply to it.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sky_app') THEN
    GRANT USAGE ON SCHEMA public TO sky_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sky_app;
    REVOKE ALL ON _sqlx_migrations FROM sky_app;
  END IF;
END $$;
