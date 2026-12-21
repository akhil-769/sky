-- Phase 4: Signal protocol key directory (ADR-017). The server stores only PUBLIC
-- keys. Clients verify every bundle themselves (libsignal checks the prekey
-- signatures), and the identity key is bound to the device key by an Ed25519
-- signature the server checks on upload.

ALTER TABLE devices
  ADD COLUMN signal_device_id    integer CHECK (signal_device_id BETWEEN 1 AND 127),
  ADD COLUMN registration_id     integer CHECK (registration_id BETWEEN 1 AND 16380),
  ADD COLUMN signal_identity_key bytea   CHECK (octet_length(signal_identity_key) = 33),
  ADD COLUMN signal_identity_sig bytea   CHECK (octet_length(signal_identity_sig) = 64),
  ADD CONSTRAINT devices_signal_id_unique UNIQUE (account_id, signal_device_id);

-- One table for every kind of public prekey:
--   ec          one-time EC prekeys, deleted when claimed
--   kyber       one-time ML-KEM prekeys, deleted when claimed
--   signed      the current signed EC prekey (one per device)
--   kyber_last  the "last resort" ML-KEM prekey, used when one-time ones run out
CREATE TABLE signal_prekeys (
  device_id   uuid    NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  kind        text    NOT NULL CHECK (kind IN ('ec', 'kyber', 'signed', 'kyber_last')),
  key_id      integer NOT NULL CHECK (key_id BETWEEN 1 AND 16777215),
  public_key  bytea   NOT NULL CHECK (octet_length(public_key) IN (33, 1569)),
  signature   bytea            CHECK (signature IS NULL OR octet_length(signature) = 64),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, kind, key_id),
  CHECK ((kind IN ('ec', 'signed')) = (octet_length(public_key) = 33)),
  CHECK ((kind IN ('signed', 'kyber', 'kyber_last')) = (signature IS NOT NULL))
);

ALTER TABLE signal_prekeys ENABLE ROW LEVEL SECURITY;
ALTER TABLE signal_prekeys FORCE ROW LEVEL SECURITY;
-- A device's own account manages its keys. Claiming someone else's (to start a
-- session) happens in an elevated transaction after the connection check.
CREATE POLICY owner_all ON signal_prekeys
  USING (sky_system() OR EXISTS (SELECT 1 FROM devices d WHERE d.id = device_id AND d.account_id = sky_current_account()))
  WITH CHECK (sky_system() OR EXISTS (SELECT 1 FROM devices d WHERE d.id = device_id AND d.account_id = sky_current_account()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sky_app') THEN
    -- UPDATE only because claiming a key locks it (SELECT … FOR UPDATE) so two
    -- people can never be handed the same one-time key; rows are never updated.
    GRANT SELECT, INSERT, UPDATE, DELETE ON signal_prekeys TO sky_app;
    GRANT UPDATE (signal_device_id, registration_id, signal_identity_key, signal_identity_sig) ON devices TO sky_app;
  END IF;
END $$;
