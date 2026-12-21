-- Phase 4: linked devices, per-device delivery, security events.
--
-- An account can have up to 5 live devices. They share the account's Signal
-- identity key (as in Signal); each has its own SKY device key, Signal device id
-- and prekeys. A new device is added only when an existing one approves it.

ALTER TABLE devices
  ADD COLUMN name          text CHECK (char_length(name) BETWEEN 1 AND 40),
  ADD COLUMN linked_by     uuid REFERENCES devices(id) ON DELETE SET NULL,
  ADD COLUMN revoke_reason text;

ALTER TABLE challenges DROP CONSTRAINT challenges_purpose_check;
ALTER TABLE challenges ADD CONSTRAINT challenges_purpose_check
  CHECK (purpose IN ('register', 'login', 'refresh', 'recover', 'delete', 'revoke'));

-- A pending link. The new device made it; the server relays the approving device's
-- sealed payload (account identity, encrypted to the new device's provisioning key,
-- which only appears in the QR code). Deleted once fetched, or after 10 minutes.
CREATE TABLE device_links (
  id                 uuid PRIMARY KEY,
  poll_hash          bytea NOT NULL CHECK (octet_length(poll_hash) = 32),
  device_public_key  bytea NOT NULL UNIQUE CHECK (octet_length(device_public_key) = 32),
  name               text  NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  account_id         uuid REFERENCES accounts(id) ON DELETE CASCADE,
  device_id          uuid REFERENCES devices(id) ON DELETE CASCADE,
  sealed             bytea CHECK (octet_length(sealed) BETWEEN 1 AND 65536),
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL
);
CREATE INDEX device_links_expiry ON device_links (expires_at);

-- Each envelope is delivered to every live device of the recipient (as listed by
-- the sender), and deleted when the last one has acknowledged it.
CREATE TABLE envelope_deliveries (
  envelope_id uuid NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
  device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  PRIMARY KEY (envelope_id, device_id)
);
CREATE INDEX envelope_deliveries_device ON envelope_deliveries (device_id);
INSERT INTO envelope_deliveries (envelope_id, device_id)
  SELECT e.id, d.id FROM envelopes e JOIN devices d ON d.account_id = e.recipient AND d.revoked_at IS NULL;

-- New device, revoked device, recovery: shown on every device of the account.
CREATE TABLE security_events (
  id          uuid PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('device_linked', 'device_revoked', 'recovered')),
  device_name text CHECK (char_length(device_name) <= 40),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_events_account ON security_events (account_id, created_at);

ALTER TABLE device_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_links FORCE ROW LEVEL SECURITY;
-- Only reachable in elevated transactions (anonymous create and poll, approval).
CREATE POLICY system_only ON device_links USING (sky_system()) WITH CHECK (sky_system());

ALTER TABLE envelope_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE envelope_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY own_device ON envelope_deliveries
  USING (sky_system() OR EXISTS (SELECT 1 FROM devices d WHERE d.id = device_id AND d.account_id = sky_current_account()));

ALTER TABLE security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_events FORCE ROW LEVEL SECURITY;
CREATE POLICY own_read ON security_events FOR SELECT USING (account_id = sky_current_account() OR sky_system());
CREATE POLICY system_insert ON security_events FOR INSERT WITH CHECK (sky_system());
CREATE POLICY system_delete ON security_events FOR DELETE USING (sky_system());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sky_app') THEN
    GRANT SELECT, INSERT, DELETE ON device_links, envelope_deliveries, security_events TO sky_app;
    GRANT UPDATE (account_id, device_id, sealed) ON device_links TO sky_app;
    GRANT UPDATE (revoked_at, revoke_reason) ON devices TO sky_app;
  END IF;
END $$;
