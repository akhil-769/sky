-- SKY Phase 3: message relay, encrypted blobs, Ghost Mode grants.
-- The server stores ciphertext it cannot read. Every row here expires; nothing is kept
-- after delivery-plus-ack or expiry, whichever comes first.

-- Each device publishes an X25519 key for message encryption, signed by its Ed25519
-- identity key so the server cannot swap it without the signature failing.
ALTER TABLE devices
  ADD COLUMN kx_public_key bytea CHECK (length(kx_public_key) = 32),
  ADD COLUMN kx_signature  bytea CHECK (length(kx_signature) = 64);

-- Queued envelopes. `body` is opaque ciphertext. `kind` is visible to the server only
-- so it can apply Ghost Mode rules to receipts.
CREATE TABLE envelopes (
  id          uuid PRIMARY KEY,
  recipient   uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sender      uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('message', 'receipt')),
  body        bytea NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 65536),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX envelopes_recipient ON envelopes (recipient, created_at);
CREATE INDEX envelopes_expiry ON envelopes (expires_at);

-- Encrypted attachments (voice notes). The key lives only inside the message.
CREATE TABLE blobs (
  id          uuid PRIMARY KEY,
  owner       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  recipient   uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  data        bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 2097152),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX blobs_expiry ON blobs (expires_at);

-- Ghost Mode: who I let see my read receipts, typing, or active status. Default deny:
-- no row means no. Receipts and typing need rows in BOTH directions.
CREATE TABLE ghost_grants (
  owner  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  peer   uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind   text NOT NULL CHECK (kind IN ('receipts', 'typing', 'active')),
  PRIMARY KEY (owner, peer, kind)
);

ALTER TABLE envelopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE envelopes FORCE ROW LEVEL SECURITY;
-- Recipients read and delete their queue; senders can only add to it, never read back.
CREATE POLICY recipient_reads ON envelopes FOR SELECT USING (recipient = sky_current_account() OR sky_system());
CREATE POLICY recipient_deletes ON envelopes FOR DELETE USING (recipient = sky_current_account() OR sky_system());
CREATE POLICY sender_inserts ON envelopes FOR INSERT WITH CHECK (sender = sky_current_account() OR sky_system());

ALTER TABLE blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE blobs FORCE ROW LEVEL SECURITY;
CREATE POLICY parties_read ON blobs FOR SELECT USING (owner = sky_current_account() OR recipient = sky_current_account() OR sky_system());
CREATE POLICY owner_inserts ON blobs FOR INSERT WITH CHECK (owner = sky_current_account() OR sky_system());
CREATE POLICY owner_deletes ON blobs FOR DELETE USING (owner = sky_current_account() OR sky_system());

ALTER TABLE ghost_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE ghost_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY own ON ghost_grants USING (owner = sky_current_account() OR sky_system());

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sky_app') THEN
    GRANT SELECT, INSERT, DELETE ON envelopes, blobs, ghost_grants TO sky_app;
    GRANT UPDATE (kx_public_key, kx_signature) ON devices TO sky_app;
  END IF;
END $$;
