#!/usr/bin/env bash
# Installs SKY on the server made by oracle-create.sh. Run it in the same Oracle Cloud Shell:
#
#   bash install-sky.sh                               # address from the server's IP (sslip.io)
#   SKY_DOMAIN=mysky.duckdns.org bash install-sky.sh  # your own address
#
# Safe to run again: it keeps existing keys and data. Private keys stay in ~/sky-keys (here)
# and /etc/sky (server). It ends by printing the four PUBLIC values the app is built with.
#
# The trust root and backup keys are generated in the server's memory and sent straight back
# over SSH, never written to its disk (Cloud Shell can't run the server program itself).
set -euo pipefail

REPO=akhil-769/sky
RELEASE=server-d798219ee828
KEY=${SKY_SSH_KEY:-$HOME/.ssh/sky_ed25519}
KEYS="$HOME/sky-keys"

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }

say "Finding your server"
ip=${SKY_SERVER_IP:-}
if [ -z "$ip" ]; then
  curl -fsSL "https://raw.githubusercontent.com/$REPO/main/deploy/oracle-create.sh" -o oracle-create.sh ||
    die "no internet here: set Cloud Shell's Network menu to Public Network, then run this again"
  bash oracle-create.sh | tee "$HOME/.sky-create.log"
  ip=$(awk '/^Its address:/ {print $3}' "$HOME/.sky-create.log")
fi
[[ $ip =~ ^[0-9]+(\.[0-9]+){3}$ ]] || die "couldn't find the server's address"
domain=${SKY_DOMAIN:-${ip//./-}.sslip.io}
[[ $domain =~ ^[a-z0-9.-]+$ ]] || die "SKY_DOMAIN must look like mysky.duckdns.org"
echo "server $ip, address https://$domain"

on() { ssh -i "$KEY" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 -o ServerAliveInterval=20 "ubuntu@$ip" "$@"; }

say "Connecting"
ok=
for _ in $(seq 18); do if on true 2>/dev/null; then ok=1; break; fi; sleep 10; done
[ -n "$ok" ] || { on true || true; die "can't connect to the server (the line above says why)"; }
arch=$(on uname -m)
# From the release's SHA256SUMS; change them together with RELEASE.
case $arch in
  aarch64) sha=79777f1b2da2c1f0c33dd42376854c495cfdf9f519572e5e36e200718e246acc ;;
  x86_64) sha=a44a567445e0f33f4ad9e20e2fa376264933a079dd15515e714a4aacc79222cd ;;
  *) die "no SKY server program for $arch" ;;
esac

say "Downloading SKY to the server"
on "bash -s" <<EOF
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
command -v cloud-init >/dev/null && sudo cloud-init status --wait >/dev/null 2>&1 || true
sudo apt-get -o DPkg::Lock::Timeout=300 update -qq
sudo apt-get -o DPkg::Lock::Timeout=300 install -y -qq git curl age >/dev/null
if [ -d /opt/sky/src/.git ]; then sudo git -C /opt/sky/src pull -q --ff-only; else sudo git clone -q --depth 1 https://github.com/$REPO.git /opt/sky/src; fi
curl -fsSL -o ~/sky-server "https://github.com/$REPO/releases/download/$RELEASE/sky-server-linux-$arch"
echo "$sha  \$HOME/sky-server" | sha256sum -c --quiet -
chmod +x ~/sky-server
EOF
echo "downloaded and checked"

say "Your private keys"
mkdir -p "$KEYS"; chmod 700 "$KEYS"
umask 077
# Written to a temporary name first, so a dropped connection never leaves half a key.
keep() { local f=$1 want=$2; shift 2; [ -s "$f" ] && return; on "$@" >"$f.part" 2>/dev/null; grep -q "$want" "$f.part" || die "couldn't make a key"; mv "$f.part" "$f"; }
keep "$KEYS/sky-backup-key.txt" '^AGE-SECRET-KEY-' age-keygen
if on "sudo grep -qs '^SKY_SEALED_SENDER_KEY=' /etc/sky/sky.env"; then
  [ -s "$KEYS/sealed.txt" ] || die "the server already has sender keys, but $KEYS/sealed.txt is missing here"
else
  keep "$KEYS/sealed.txt" '^SKY_SEALED_SENDER_TRUST_ROOT=' "./sky-server sealed-keys"
fi
age=$(sed -n 's/^# public key: //p' "$KEYS/sky-backup-key.txt")
echo "saved in $KEYS"

say "Setting up the server (a few minutes)"
on "cd /opt/sky/src/deploy && sudo SKY_DOMAIN='$domain' AGE_RECIPIENT='$age' ./setup-host.sh"
grep '^SKY_SEALED_SENDER_' "$KEYS/sealed.txt" |
  on "sudo grep -q '^SKY_SEALED_SENDER_KEY=' /etc/sky/sky.env && cat >/dev/null || sudo tee -a /etc/sky/sky.env >/dev/null"

say "Starting SKY"
on "sudo /opt/sky/src/deploy/deploy.sh ./sky-server '$sha' && rm -f ./sky-server"
kt=$(on "sudo bash -c 'set -a; . /etc/sky/sky.env; /opt/sky/bin/sky-server kt-public'")

say "Checking https://$domain (the certificate can take two minutes)"
opt=(); [ "$domain" = localhost ] && opt=(-k)   # tests only
ok=
for _ in $(seq 24); do
  if [ "$(curl -fsS "${opt[@]}" --max-time 10 "https://$domain/healthz" 2>/dev/null)" = ok ]; then ok=1; break; fi
  sleep 10
done
[ -n "$ok" ] || die "SKY runs on the server, but https://$domain doesn't answer yet. Run this again in a few minutes. If it repeats, send this message."

cat <<EOF

== SKY IS ONLINE
These four lines are public. Copy them and send them to Claude:

SKY_API_URL=https://$domain
SKY_TRUST_ROOT=$(sed -n 's/^EXPO_PUBLIC_SKY_TRUST_ROOT=//p' "$KEYS/sealed.txt")
SKY_KT_SIGNING_KEY=$(sed -n 's/^EXPO_PUBLIC_SKY_KT_SIGNING_KEY=//p' <<<"$kt")
SKY_KT_VRF_KEY=$(sed -n 's/^EXPO_PUBLIC_SKY_KT_VRF_KEY=//p' <<<"$kt")

Keep the files in $KEYS private.
EOF
