#!/usr/bin/env bash
# Local PostgreSQL for development and tests. Never used for real data.
# Auth is "trust" on localhost only, so no passwords live in the repo.
#   scripts/dev-db.sh start | stop | reset
set -euo pipefail
PGBIN=${PGBIN:-$(find /usr/lib/postgresql -mindepth 2 -maxdepth 2 -name bin -type d 2>/dev/null | sort -V | tail -1)}
DATA=${SKY_PGDATA:-/var/tmp/sky-pgdata}
PORT=${SKY_PGPORT:-54329}
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }

init() {
  mkdir -p "$DATA"; [ "$(id -u)" = 0 ] && chown postgres "$DATA"
  as_pg "$PGBIN/initdb" -D "$DATA" -A trust -U postgres >/dev/null
  echo "listen_addresses = '127.0.0.1'" >> "$DATA/postgresql.conf"
  echo "port = $PORT" >> "$DATA/postgresql.conf"
}
start() {
  [ -f "$DATA/PG_VERSION" ] || init
  as_pg "$PGBIN/pg_ctl" -D "$DATA" -l "$DATA/server.log" -w status >/dev/null 2>&1 || as_pg "$PGBIN/pg_ctl" -D "$DATA" -l "$DATA/server.log" -w start >/dev/null
  [ "$(psql -h 127.0.0.1 -p "$PORT" -U postgres -qtAc "SELECT 1 FROM pg_roles WHERE rolname='sky_owner'")" = 1 ] || psql -h 127.0.0.1 -p "$PORT" -U postgres -q <<SQL
CREATE ROLE sky_owner LOGIN;   -- owns the schema, runs migrations
CREATE ROLE sky_app LOGIN;     -- runtime role: not owner, not superuser, so row-level security applies
CREATE DATABASE sky OWNER sky_owner;
SQL
  echo "postgres ready on 127.0.0.1:$PORT"
}
case "${1:-start}" in
  start) start ;;
  stop) as_pg "$PGBIN/pg_ctl" -D "$DATA" -w stop ;;
  reset) as_pg "$PGBIN/pg_ctl" -D "$DATA" -w stop 2>/dev/null || true; rm -rf "$DATA"; start ;;
esac
