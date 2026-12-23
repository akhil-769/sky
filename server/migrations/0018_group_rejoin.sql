-- SKY: a device that lost its MLS state for a group asks to be added back (ADR-035).
-- Its row stays (it's still a leaf in everyone's tree) but is marked: the roster lists it
-- as stale, so any member's phone removes the old leaf, and as not in the group, so an
-- admin's phone (or one of its owner's devices) adds it back with a fresh key package.

ALTER TABLE group_devices ADD COLUMN rejoin boolean NOT NULL DEFAULT false;

DROP FUNCTION sky_group_devices(uuid);
CREATE FUNCTION sky_group_devices(g uuid)
  RETURNS TABLE (account_id uuid, device_id uuid, created_at timestamptz, revoked boolean,
                 member boolean, in_group boolean, has_key_packages boolean, rejoining boolean)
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
           EXISTS (SELECT 1 FROM group_devices gd WHERE gd.group_id = g AND gd.device_id = d.id AND NOT gd.rejoin),
           EXISTS (SELECT 1 FROM mls_key_packages k WHERE k.device_id = d.id),
           EXISTS (SELECT 1 FROM group_devices gd WHERE gd.group_id = g AND gd.device_id = d.id AND gd.rejoin)
      FROM devices d
     WHERE d.account_id IN (SELECT gm.account_id FROM group_members gm WHERE gm.group_id = g)
        OR d.id IN (SELECT gd.device_id FROM group_devices gd WHERE gd.group_id = g);
  PERFORM set_config('sky.system', prev, true);
END $$;
