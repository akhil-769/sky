-- SKY Phase 11: a recipient's live devices, read inside the caller's own transaction.
-- Sending used to hold its transaction and take a second pool connection for this
-- lookup; under load every send held one connection and waited for another, and the
-- pool deadlocked until its timeout (found by the relay load test). This function
-- returns only device numbers and ids, with sky.system on for its own query only.
CREATE FUNCTION sky_live_devices(account uuid, except_device uuid)
  RETURNS TABLE (signal_device_id integer, id uuid)
  LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  prev text := coalesce(current_setting('sky.system', true), '');
BEGIN
  PERFORM set_config('sky.system', 'on', true);
  RETURN QUERY
    SELECT d.signal_device_id, d.id FROM devices d
     WHERE d.account_id = account AND d.revoked_at IS NULL AND d.signal_device_id IS NOT NULL
       AND d.id IS DISTINCT FROM except_device
     ORDER BY d.signal_device_id;
  PERFORM set_config('sky.system', prev, true);
END $$;
