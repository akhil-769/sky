-- SKY Phase 7: documents. Attachments up to 16 MiB (the database keeps its own
-- check, matching the server's), and an index for the per-account quota sum.
ALTER TABLE blobs DROP CONSTRAINT blobs_data_check;
ALTER TABLE blobs ADD CONSTRAINT blobs_data_check CHECK (octet_length(data) BETWEEN 1 AND 16777216);
CREATE INDEX blobs_owner_live ON blobs (owner, expires_at);
