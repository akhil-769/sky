#!/usr/bin/env bash
# Nightly backup of the SKY database, encrypted on this machine with `age` to a
# public key whose private half is kept OFF the server. Someone who breaks into
# the server can't read old backups.
#
# What is NOT backed up: queued messages (envelopes), voice-note blobs, challenges
# and access tokens. Backing those up would keep disappearing messages past their
# expiry. Accounts deleted by users disappear from backups after RETAIN_DAYS.
set -euo pipefail
# shellcheck source=/dev/null
. /etc/sky/backup.env            # AGE_RECIPIENT=age1… ; optional RCLONE_REMOTE=remote:bucket/path
DIR=/var/backups/sky
RETAIN_DAYS=${RETAIN_DAYS:-7}
install -d -m 0700 -o root -g root "$DIR"
out="$DIR/sky-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
runuser -u postgres -- pg_dump -Fc --no-owner \
  --exclude-table-data=envelopes --exclude-table-data=blobs \
  --exclude-table-data=challenges --exclude-table-data=access_tokens \
  sky | age -r "$AGE_RECIPIENT" > "$out.part"
mv "$out.part" "$out"
chmod 0600 "$out"
find "$DIR" -name 'sky-*.dump.age' -mtime +"$RETAIN_DAYS" -delete
if [ -n "${RCLONE_REMOTE:-}" ] && command -v rclone >/dev/null; then
  rclone copy "$out" "$RCLONE_REMOTE" && rclone delete --min-age "${RETAIN_DAYS}d" "$RCLONE_REMOTE"
fi
echo "backup ok: $out"
