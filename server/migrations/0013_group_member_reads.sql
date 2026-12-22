-- SKY Phase 10: narrower database rights for groups (ADR-025).
-- Until now group reads ran with sky.system = 'on'. Members can now read their own
-- groups' rows under RLS; admins also see requests, invites and links. Writes still
-- need the explicit, per-transaction elevation.

-- The caller's role in a group, or NULL. It reads one row, the caller's own, with
-- sky.system on only for that statement and restored right after, so that the policy
-- on group_members (which calls this) short-circuits at sky_system() and never recurses.
-- The setting is one the app role may set anyway; nothing new is granted.
CREATE FUNCTION sky_group_role(g uuid) RETURNS text LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  prev text := coalesce(current_setting('sky.system', true), '');
  r text;
BEGIN
  PERFORM set_config('sky.system', 'on', true);
  SELECT role INTO r FROM group_members WHERE group_id = g AND account_id = sky_current_account();
  PERFORM set_config('sky.system', prev, true);
  RETURN r;
END $$;

CREATE POLICY member_read ON groups        FOR SELECT USING (sky_system() OR sky_group_role(id) IS NOT NULL);
CREATE POLICY member_read ON group_members FOR SELECT USING (sky_system() OR sky_group_role(group_id) IS NOT NULL);
CREATE POLICY member_read ON group_devices FOR SELECT USING (sky_system() OR sky_group_role(group_id) IS NOT NULL);
CREATE POLICY admin_read  ON group_requests FOR SELECT USING (sky_system() OR sky_group_role(group_id) = 'admin');
CREATE POLICY admin_read  ON group_invites  FOR SELECT USING (sky_system() OR sky_group_role(group_id) = 'admin');
CREATE POLICY admin_read  ON group_links    FOR SELECT USING (sky_system() OR sky_group_role(group_id) = 'admin');

-- A device reads and acknowledges its own deliveries, and the messages they point to.
CREATE POLICY own_read ON group_deliveries FOR SELECT
  USING (device_id IN (SELECT id FROM devices WHERE account_id = sky_current_account()));
CREATE POLICY own_delete ON group_deliveries FOR DELETE
  USING (device_id IN (SELECT id FROM devices WHERE account_id = sky_current_account()));
CREATE POLICY recipient_read ON group_messages FOR SELECT
  USING (sky_system() OR EXISTS (SELECT 1 FROM group_deliveries d WHERE d.message_id = id));

-- Other members' devices (needed to reconcile the MLS tree) without opening the
-- devices table, which holds push tokens: only these columns, only for members.
CREATE FUNCTION sky_group_devices(g uuid)
  RETURNS TABLE (account_id uuid, device_id uuid, created_at timestamptz, revoked boolean,
                 member boolean, in_group boolean, has_key_packages boolean)
  LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  prev text := coalesce(current_setting('sky.system', true), '');
BEGIN
  IF sky_group_role(g) IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('sky.system', 'on', true);
  RETURN QUERY
    SELECT d.account_id, d.id, d.created_at, d.revoked_at IS NOT NULL,
           EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = g AND gm.account_id = d.account_id),
           EXISTS (SELECT 1 FROM group_devices gd WHERE gd.group_id = g AND gd.device_id = d.id),
           EXISTS (SELECT 1 FROM mls_key_packages k WHERE k.device_id = d.id)
      FROM devices d
     WHERE d.account_id IN (SELECT gm.account_id FROM group_members gm WHERE gm.group_id = g)
        OR d.id IN (SELECT gd.device_id FROM group_devices gd WHERE gd.group_id = g);
  PERFORM set_config('sky.system', prev, true);
END $$;
