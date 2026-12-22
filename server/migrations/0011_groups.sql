-- SKY Phase 9: MLS groups (RFC 9420), ADR-023.
--
-- The server is the MLS Delivery Service: it stores and fans out opaque MLS messages,
-- orders commits (one per epoch, first wins), and keeps the roster (who is a member,
-- who is an admin), which decides who receives anything. Group names, pictures,
-- descriptions and every message are end-to-end encrypted inside MLS; none of it is
-- here. Invite-link previews are encrypted with a key that only travels in the link.

-- Each device's MLS signature key, pinned at its first key-package upload.
ALTER TABLE devices ADD COLUMN mls_signature_key bytea CHECK (length(mls_signature_key) = 32);

-- Published MLS key packages: one-time ones, plus one last-resort per device that is
-- handed out (not deleted) when the one-time ones run out.
CREATE TABLE mls_key_packages (
  id           uuid PRIMARY KEY,
  device_id    uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  account_id   uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  data         bytea NOT NULL CHECK (octet_length(data) BETWEEN 64 AND 4096),
  last_resort  boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mls_key_packages_device ON mls_key_packages (device_id, last_resort, created_at);
CREATE UNIQUE INDEX mls_key_packages_one_last_resort ON mls_key_packages (device_id) WHERE last_resort;

-- Whether people I'm not connected with may invite me to groups (off by default).
ALTER TABLE accounts ADD COLUMN group_invites_from_strangers boolean NOT NULL DEFAULT false;

-- A group. `id` is also its MLS group id. `epoch` is the MLS epoch the server last
-- accepted a commit for. `timer_s`: disappearing-message timer (NULL = off); the
-- server also deletes queued messages at that time.
CREATE TABLE groups (
  id          uuid PRIMARY KEY,
  epoch       bigint NOT NULL DEFAULT 0 CHECK (epoch >= 0),
  approval    boolean NOT NULL DEFAULT false,
  timer_s     integer DEFAULT 86400 CHECK (timer_s BETWEEN 5 AND 604800),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE group_members (
  group_id    uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  role        text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  joined_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, account_id)
);
CREATE INDEX group_members_account ON group_members (account_id);

-- Devices that are leaves of the group's MLS tree, as accepted commits declared.
-- Delivery goes only to these devices AND only while their account is on the roster
-- and the device is not revoked, so removal cuts access before any commit.
CREATE TABLE group_devices (
  group_id    uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, device_id)
);
CREATE INDEX group_devices_device ON group_devices (device_id);

-- Queued MLS messages: application messages, commits and welcomes. `seq` orders them
-- per group. No sender is stored: MLS authenticates the sender inside the message.
CREATE TABLE group_messages (
  id          uuid PRIMARY KEY,
  seq         bigserial NOT NULL,
  group_id    uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('app', 'commit', 'welcome')),
  epoch       bigint NOT NULL,
  body        bytea NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 131072),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX group_messages_expiry ON group_messages (expires_at);

CREATE TABLE group_deliveries (
  message_id  uuid NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
  device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  group_id    uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  PRIMARY KEY (device_id, message_id)
);
CREATE INDEX group_deliveries_message ON group_deliveries (message_id);
CREATE INDEX group_deliveries_group ON group_deliveries (group_id, device_id);

-- Direct invites: an admin invites a person; they accept or decline. Strangers'
-- invites are only created if the invitee allows them (otherwise silently dropped).
-- No group name here: between connections the app sends it inside their 1:1 Signal
-- chat; a stranger sees only who invited them.
CREATE TABLE group_invites (
  id          uuid PRIMARY KEY,
  group_id    uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  invitee     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  inviter     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  UNIQUE (group_id, invitee)
);
CREATE INDEX group_invites_invitee ON group_invites (invitee);

-- Invite links (and the QR codes that carry them). Only a hash of the token is kept.
CREATE TABLE group_links (
  id          uuid PRIMARY KEY,
  group_id    uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  creator     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash  bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  preview     bytea CHECK (octet_length(preview) <= 12288),
  max_uses    integer CHECK (max_uses BETWEEN 1 AND 1000),
  uses        integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX group_links_group ON group_links (group_id);

-- People who asked to join through a link while the group needs admin approval.
CREATE TABLE group_requests (
  group_id    uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  link_id     uuid REFERENCES group_links(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, account_id)
);

-- "Block group": I left and never want invites or link joins for it again.
CREATE TABLE group_blocks (
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  group_id    uuid NOT NULL,
  PRIMARY KEY (account_id, group_id)
);

-- Reports (groups and people). The server cannot read messages, so a report holds
-- only what the reporter chose to include (spec §28). Kept 90 days.
CREATE TABLE reports (
  id          uuid PRIMARY KEY,
  reporter    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  target_kind text NOT NULL CHECK (target_kind IN ('group', 'account')),
  target_id   uuid NOT NULL,
  reason      text NOT NULL CHECK (reason IN ('spam', 'abuse', 'harassment', 'illegal', 'impersonation', 'other')),
  evidence    text CHECK (length(evidence) <= 12000),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_target ON reports (target_kind, target_id);

-- RLS: a person sees their own rows; everything that spans members is done by handlers
-- that checked membership first and then elevate (listed in THREAT_MODEL §5i).
ALTER TABLE mls_key_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE mls_key_packages FORCE ROW LEVEL SECURITY;
CREATE POLICY own ON mls_key_packages USING (account_id = sky_current_account() OR sky_system());

ALTER TABLE groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE groups FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON groups USING (sky_system()) WITH CHECK (sky_system());

ALTER TABLE group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_members FORCE ROW LEVEL SECURITY;
CREATE POLICY own_read ON group_members FOR SELECT USING (account_id = sky_current_account() OR sky_system());
CREATE POLICY system_writes ON group_members FOR ALL USING (sky_system()) WITH CHECK (sky_system());

ALTER TABLE group_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY own_read ON group_devices FOR SELECT USING (account_id = sky_current_account() OR sky_system());
CREATE POLICY system_writes ON group_devices FOR ALL USING (sky_system()) WITH CHECK (sky_system());

ALTER TABLE group_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON group_messages USING (sky_system()) WITH CHECK (sky_system());

ALTER TABLE group_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON group_deliveries USING (sky_system()) WITH CHECK (sky_system());

ALTER TABLE group_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_invites FORCE ROW LEVEL SECURITY;
CREATE POLICY invitee_reads ON group_invites FOR SELECT USING (invitee = sky_current_account() OR sky_system());
CREATE POLICY invitee_deletes ON group_invites FOR DELETE USING (invitee = sky_current_account() OR sky_system());
CREATE POLICY system_writes ON group_invites FOR ALL USING (sky_system()) WITH CHECK (sky_system());

ALTER TABLE group_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_links FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON group_links USING (sky_system()) WITH CHECK (sky_system());

ALTER TABLE group_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY own_read ON group_requests FOR SELECT USING (account_id = sky_current_account() OR sky_system());
CREATE POLICY system_writes ON group_requests FOR ALL USING (sky_system()) WITH CHECK (sky_system());

ALTER TABLE group_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_blocks FORCE ROW LEVEL SECURITY;
CREATE POLICY own ON group_blocks USING (account_id = sky_current_account() OR sky_system());

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;
-- Reporters can file; nobody reads reports through the app role.
CREATE POLICY reporter_inserts ON reports FOR INSERT WITH CHECK (reporter = sky_current_account() OR sky_system());
CREATE POLICY system_deletes ON reports FOR DELETE USING (sky_system());
-- The sweep's "older than 90 days" needs to read created_at, and only that column.
CREATE POLICY system_ages ON reports FOR SELECT USING (sky_system());

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'sky_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON mls_key_packages TO sky_app;  -- UPDATE: claims lock rows (FOR UPDATE)
    GRANT SELECT, INSERT, UPDATE, DELETE ON groups, group_members, group_devices, group_messages,
      group_deliveries, group_invites, group_links, group_requests, group_blocks TO sky_app;
    GRANT USAGE ON SEQUENCE group_messages_seq_seq TO sky_app;
    GRANT INSERT, DELETE ON reports TO sky_app;
    GRANT SELECT (created_at) ON reports TO sky_app;
    GRANT UPDATE (mls_signature_key) ON devices TO sky_app;
    GRANT UPDATE (group_invites_from_strangers) ON accounts TO sky_app;
  END IF;
END $$;
