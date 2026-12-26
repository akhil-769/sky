#!/usr/bin/env bash
# One-time (and safe to re-run) setup of a fresh Ubuntu 24.04 server for SKY.
#
#   sudo SKY_DOMAIN=api.example.com AGE_RECIPIENT=age1... ./setup-host.sh
#   (optional: SKY_ACME_EMAIL=you@example.com, given to the certificate authority)
#
# Installs PostgreSQL 16, Caddy, ufw, unattended-upgrades and age from Ubuntu's own
# archive; creates the OS users and database roles; writes /etc/sky; installs the
# systemd units. It never prints or overwrites an existing server secret.
# The binary itself is installed by deploy.sh.
set -euo pipefail
: "${SKY_DOMAIN:?set SKY_DOMAIN, e.g. api.example.com (DNS must already point here)}"
SKY_ACME_EMAIL=${SKY_ACME_EMAIL:-}
: "${AGE_RECIPIENT:?set AGE_RECIPIENT, the age public key for backups (keep the private key off this server)}"
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
HAS_SYSTEMD=0; [ -d /run/systemd/system ] && HAS_SYSTEMD=1
step() { printf '\n== %s\n' "$*"; }

step "packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq postgresql-16 caddy unattended-upgrades age >/dev/null

step "automatic security updates"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF

step "firewall: SSH, HTTP (certificate challenge + redirect), HTTPS only"
# Oracle Cloud's Ubuntu image ships its own iptables rules (everything but SSH rejected)
# through netfilter-persistent. Ubuntu's ufw package removes that one, and Oracle advises
# against ufw there, so keep the image's rules and only open the web ports.
if command -v netfilter-persistent >/dev/null 2>&1 && grep -qE '^-P INPUT DROP|-j (REJECT|DROP)' <<<"$(iptables -S INPUT)"; then
  for port in 80 443; do
    iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport "$port" -j ACCEPT
  done
  netfilter-persistent save >/dev/null 2>&1
  echo "kept the image's iptables firewall; opened 80 and 443"
else
  apt-get install -y -qq ufw >/dev/null
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  ufw allow 22/tcp >/dev/null   # SSH (change if you moved sshd to another port)
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  if [ "$HAS_SYSTEMD" = 1 ]; then ufw --force enable >/dev/null; else echo "(no systemd: skipping ufw enable)"; fi
fi

step "SSH: keys only"
if compgen -G "/root/.ssh/authorized_keys" >/dev/null || compgen -G "/home/*/.ssh/authorized_keys" >/dev/null; then
  install -d /etc/ssh/sshd_config.d
  cat > /etc/ssh/sshd_config.d/10-sky.conf <<'CONF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
CONF
  [ "$HAS_SYSTEMD" = 1 ] && systemctl reload ssh || true
else
  echo "No SSH authorized_keys found: NOT disabling password login (you'd be locked out). Add a key and re-run."
fi

step "logs: journald keeps 14 days, nothing else"
install -d /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/sky.conf <<'CONF'
# SKY: short, content-free logs (docs/security/INCIDENT_RESPONSE.md).
[Journal]
MaxRetentionSec=14day
SystemMaxUse=500M
CONF
systemctl restart systemd-journald

step "OS users (no login shell)"
id sky >/dev/null 2>&1 || useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin sky
id skymigrate >/dev/null 2>&1 || useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin skymigrate

step "PostgreSQL: local socket only, no passwords"
# Peer authentication: OS user `sky` may connect only as role sky_app (runtime, RLS
# applies); OS user `skymigrate` only as sky_owner (schema owner, migrations).
# Postgres keeps its default listen_addresses = 'localhost'; ufw blocks 5432 anyway.
PGCONF=/etc/postgresql/16/main
if [ "$HAS_SYSTEMD" = 1 ]; then systemctl enable --now postgresql >/dev/null; else pg_ctlcluster 16 main start 2>/dev/null || true; fi
if ! grep -q '^sky ' "$PGCONF/pg_ident.conf"; then
  cat >> "$PGCONF/pg_ident.conf" <<'CONF'
sky  sky         sky_app
sky  skymigrate  sky_owner
CONF
fi
if ! grep -q 'map=sky' "$PGCONF/pg_hba.conf"; then
  # Must come before the generic "local all all peer" line.
  tmp=$(mktemp)
  { echo "local  sky  sky_app,sky_owner  peer map=sky"; cat "$PGCONF/pg_hba.conf"; } > "$tmp"
  install -m 0640 -o postgres -g postgres "$tmp" "$PGCONF/pg_hba.conf"; rm -f "$tmp"
fi
if [ "$HAS_SYSTEMD" = 1 ]; then systemctl reload postgresql; else pg_ctlcluster 16 main reload; fi
if [ "$(runuser -u postgres -- psql -qtAc "SELECT 1 FROM pg_roles WHERE rolname='sky_owner'")" != 1 ]; then
runuser -u postgres -- psql -q <<'SQL'
CREATE ROLE sky_owner LOGIN;
CREATE ROLE sky_app LOGIN;    -- not owner, not superuser, no BYPASSRLS: row-level security applies
CREATE DATABASE sky OWNER sky_owner;
SQL
fi

step "/etc/sky"
install -d -m 0750 -o root -g sky /etc/sky
if [ ! -f /etc/sky/sky.env ]; then
  secret=$(head -c 32 /dev/urandom | basenc --base64url | tr -d '=')
  # Key transparency (ADR-024): the head-signing key and the VRF key. They must never
  # change once the directory exists; `sky-server kt-public` prints what apps pin.
  kt_signing=$(head -c 32 /dev/urandom | basenc --base64url | tr -d '=')
  kt_vrf=$(head -c 32 /dev/urandom | basenc --base64url | tr -d '=')
  umask 077
  cat > /etc/sky/sky.env <<CONF
DATABASE_URL=postgres://sky_app@%2Fvar%2Frun%2Fpostgresql/sky
SKY_SERVER_SECRET=$secret
SKY_KT_SIGNING_KEY=$kt_signing
SKY_KT_VRF_KEY=$kt_vrf
SKY_BIND=127.0.0.1:8787
SKY_TRUSTED_PROXIES=127.0.0.1,::1
RUST_LOG=info
CONF
  unset secret kt_signing kt_vrf
  echo "generated a new server secret and key transparency keys (not shown)"
fi
chown root:sky /etc/sky/sky.env; chmod 0640 /etc/sky/sky.env
umask 022
echo "MIGRATE_DATABASE_URL=postgres://sky_owner@%2Fvar%2Frun%2Fpostgresql/sky" > /etc/sky/migrate.env
chown root:skymigrate /etc/sky/migrate.env; chmod 0640 /etc/sky/migrate.env
echo "AGE_RECIPIENT=$AGE_RECIPIENT" > /etc/sky/backup.env; chmod 0600 /etc/sky/backup.env
# skymigrate must be able to enter /etc/sky to read its file.
setfacl -m u:skymigrate:x /etc/sky 2>/dev/null || chmod 0751 /etc/sky

step "Caddy (TLS 1.3, automatic certificates)"
sed -e "s/SKY_DOMAIN/$SKY_DOMAIN/" -e "s/SKY_ACME_EMAIL/$SKY_ACME_EMAIL/" "$HERE/Caddyfile.template" > /etc/caddy/Caddyfile
[ -n "$SKY_ACME_EMAIL" ] || sed -i '/^\temail $/d' /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || { echo "Caddyfile invalid"; caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; exit 1; }

step "systemd units"
install -d -m 0755 /opt/sky/bin
install -m 0755 "$HERE/sky-backup.sh" /opt/sky/bin/sky-backup.sh
install -m 0644 "$HERE"/systemd/*.service "$HERE"/systemd/*.timer /etc/systemd/system/
if [ "$HAS_SYSTEMD" = 1 ]; then
  systemctl daemon-reload
  systemctl enable sky-server.service sky-backup.timer >/dev/null
  systemctl start sky-backup.timer
  systemctl reload-or-restart caddy
fi

step "done"
echo "Next: copy the sky-server binary here and run deploy.sh (see deploy/README.md)."
