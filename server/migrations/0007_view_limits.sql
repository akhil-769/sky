-- Phase 5: view limits for encrypted media (images, "listen once" voice notes).
-- The server counts views itself: the recipient must ask to open the blob, which
-- uses up a view and returns a short-lived signed ticket; the bytes are served only
-- with that ticket. The last view deletes the blob. The content stays end-to-end
-- encrypted throughout; the key is only inside the Signal message.

ALTER TABLE blobs
  ADD COLUMN max_views smallint CHECK (max_views IN (1, 2, 3, 5)),
  ADD COLUMN views     smallint NOT NULL DEFAULT 0 CHECK (views >= 0),
  ADD COLUMN opened_at timestamptz,
  ADD CONSTRAINT blobs_views_within_limit CHECK (max_views IS NULL OR views <= max_views);

-- The recipient may count a view (nothing else changes).
CREATE POLICY recipient_counts ON blobs FOR UPDATE
  USING (recipient = sky_current_account() OR sky_system())
  WITH CHECK (recipient = sky_current_account() OR sky_system());

CREATE INDEX blobs_used_up ON blobs (opened_at) WHERE max_views IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sky_app') THEN
    GRANT UPDATE (views, opened_at) ON blobs TO sky_app;
  END IF;
END $$;
