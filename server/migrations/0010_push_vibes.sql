-- SKY Phase 8: push tokens and Remote Vibe.

-- A device's push token and the key it made to encrypt its push payloads.
-- Readable only through the device's own account (existing RLS on devices).
ALTER TABLE devices
  ADD COLUMN push_platform text CHECK (push_platform IN ('fcm', 'apns')),
  ADD COLUMN push_token text CHECK (length(push_token) BETWEEN 8 AND 4096),
  ADD COLUMN push_key bytea CHECK (length(push_key) = 32),
  ADD CONSTRAINT push_all_or_none CHECK (
    (push_platform IS NULL) = (push_token IS NULL) AND (push_token IS NULL) = (push_key IS NULL));
-- A token belongs to one device: registering it again moves it.
CREATE UNIQUE INDEX devices_push_token ON devices (push_token) WHERE push_token IS NOT NULL;

-- Who may send me VIBEs. 'everyone' = all my connections; 'friends' = only the
-- connections I pick (vibe_grants); 'nobody' = off. Cooldown between two VIBEs from
-- the same person.
CREATE TABLE vibe_settings (
  account    uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  policy     text NOT NULL DEFAULT 'friends' CHECK (policy IN ('everyone', 'friends', 'nobody')),
  cooldown_s integer NOT NULL DEFAULT 60 CHECK (cooldown_s IN (10, 30, 60, 300, 900))
);

-- owner lets peer send them VIBEs (used with policy 'friends'). Both directions are
-- needed for either to send (mutual opt-in).
CREATE TABLE vibe_grants (
  owner uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  peer  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (owner, peer)
);

-- Sent VIBEs, for cooldowns, flood limits and the honest "Sent" / "Delivered to
-- device" status. Deleted after a day. No content: who, whom, pattern, when.
CREATE TABLE vibes (
  id           uuid PRIMARY KEY,
  sender       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  recipient    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  pattern      text NOT NULL CHECK (pattern IN ('single', 'double', 'triple', 'heartbeat', 'long')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  ack_hash     bytea NOT NULL UNIQUE CHECK (length(ack_hash) = 32)
);
CREATE INDEX vibes_pair ON vibes (sender, recipient, created_at);
CREATE INDEX vibes_recipient ON vibes (recipient, created_at);

ALTER TABLE vibe_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE vibe_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE vibe_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE vibe_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE vibes ENABLE ROW LEVEL SECURITY;
ALTER TABLE vibes FORCE ROW LEVEL SECURITY;
CREATE POLICY own ON vibe_settings USING (account = sky_current_account() OR sky_system());
CREATE POLICY own ON vibe_grants USING (owner = sky_current_account() OR sky_system());
CREATE POLICY parties_read ON vibes FOR SELECT
  USING (sender = sky_current_account() OR recipient = sky_current_account() OR sky_system());
CREATE POLICY system_writes ON vibes FOR ALL USING (sky_system()) WITH CHECK (sky_system());

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'sky_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON vibe_settings, vibe_grants, vibes TO sky_app;
    GRANT UPDATE (push_platform, push_token, push_key) ON devices TO sky_app;
  END IF;
END $$;
