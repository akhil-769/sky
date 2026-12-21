#!/usr/bin/env bash
# Install or upgrade the server binary, run migrations, restart, and check health.
#   sudo ./deploy.sh /path/to/sky-server [expected-sha256]
set -euo pipefail
bin=${1:?usage: deploy.sh /path/to/sky-server [sha256]}
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
if [ -n "${2:-}" ]; then
  echo "${2}  $bin" | sha256sum -c - || { echo "checksum mismatch: refusing to install"; exit 1; }
fi
install -m 0755 -o root -g root "$bin" /opt/sky/bin/sky-server.new
mv /opt/sky/bin/sky-server.new /opt/sky/bin/sky-server
systemctl restart sky-migrate.service      # migrations as sky_owner; fails loudly
systemctl restart sky-server.service
for _ in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:8787/healthz >/dev/null; then echo "sky-server is up"; exit 0; fi
  sleep 0.5
done
echo "sky-server did not become healthy"; journalctl -u sky-server -n 30 --no-pager; exit 1
