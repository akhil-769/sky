#!/usr/bin/env bash
# Creates SKY's free server on Oracle Cloud. Run it in Oracle's own Cloud Shell, which is
# already signed in as you, so no password or API key is needed (docs/DEPLOYMENT.md, step 1).
#
# Makes, once: a network, open ports 22/80/443, and one Ampere VM (Ubuntu 24.04, 2 OCPU,
# 12 GB: the Always Free allowance). Safe to run again: it reuses whatever already exists.
set -euo pipefail

NAME=sky
SHAPE=VM.Standard.A1.Flex
KEY="$HOME/.ssh/sky_ed25519"
TRIES=${TRIES:-10}
PAUSE=${PAUSE:-60}
WAIT=${WAIT:-5}

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
# One value from an oci list or create call; empty when there is none.
get() { local q=$1 v; shift; v=$(oci "$@" --query "$q" --raw-output 2>"$ERR") || die "$(cat "$ERR")"; [ "$v" = null ] && v=; printf '%s' "$v"; }
ERR=$(mktemp); trap 'rm -f "$ERR"' EXIT

command -v oci >/dev/null || die "run this in Oracle's Cloud Shell (the >_ icon at the top of the Oracle website)"
ROOT=${OCI_TENANCY:-$(get 'data[0]."compartment-id"' iam availability-domain list)}
[ -n "$ROOT" ] || die "couldn't find your Oracle account"

say "Login key"
if [ ! -f "$KEY" ]; then
  mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"
  ssh-keygen -q -t ed25519 -N '' -C sky-server -f "$KEY"
fi
echo "ready: $KEY"

say "Network"
vcn=$(get 'data[0].id' network vcn list -c "$ROOT" --display-name "$NAME-net" --lifecycle-state AVAILABLE)
if [ -z "$vcn" ]; then
  vcn=$(get 'data.id' network vcn create -c "$ROOT" --display-name "$NAME-net" --cidr-blocks '["10.0.0.0/16"]' \
    --wait-for-state AVAILABLE --wait-interval-seconds "$WAIT")
fi
gw=$(get 'data[0].id' network internet-gateway list -c "$ROOT" --vcn-id "$vcn")
if [ -z "$gw" ]; then
  gw=$(get 'data.id' network internet-gateway create -c "$ROOT" --vcn-id "$vcn" --is-enabled true --display-name "$NAME-internet" \
    --wait-for-state AVAILABLE --wait-interval-seconds "$WAIT")
fi
rt=$(get 'data."default-route-table-id"' network vcn get --vcn-id "$vcn")
sl=$(get 'data."default-security-list-id"' network vcn get --vcn-id "$vcn")
get 'data.id' network route-table update --rt-id "$rt" --force \
  --route-rules "[{\"destination\":\"0.0.0.0/0\",\"destinationType\":\"CIDR_BLOCK\",\"networkEntityId\":\"$gw\"}]" >/dev/null
port() { printf '{"source":"0.0.0.0/0","protocol":"6","tcpOptions":{"destinationPortRange":{"min":%s,"max":%s}}}' "$1" "$1"; }
# ICMP type 3 code 4 lets connections find the right packet size.
get 'data.id' network security-list update --security-list-id "$sl" --force \
  --egress-security-rules '[{"destination":"0.0.0.0/0","protocol":"all"}]' \
  --ingress-security-rules "[$(port 22),$(port 80),$(port 443),{\"source\":\"0.0.0.0/0\",\"protocol\":\"1\",\"icmpOptions\":{\"type\":3,\"code\":4}}]" >/dev/null
subnet=$(get 'data[0].id' network subnet list -c "$ROOT" --vcn-id "$vcn" --lifecycle-state AVAILABLE)
if [ -z "$subnet" ]; then
  subnet=$(get 'data.id' network subnet create -c "$ROOT" --vcn-id "$vcn" --display-name "$NAME-public" --cidr-block 10.0.0.0/24 \
    --wait-for-state AVAILABLE --wait-interval-seconds "$WAIT")
fi
echo "ready: ports 22, 80 and 443 are open"

say "Server"
vm=$(get "data[?\"lifecycle-state\"!='TERMINATED' && \"lifecycle-state\"!='TERMINATING'] | [0].id" compute instance list -c "$ROOT" --display-name "$NAME" --all)
if [ -z "$vm" ]; then
  image=$(get 'data[0].id' compute image list -c "$ROOT" --operating-system 'Canonical Ubuntu' --operating-system-version 24.04 \
    --shape "$SHAPE" --sort-by TIMECREATED --sort-order DESC)
  [ -n "$image" ] || die "this region has no Ubuntu 24.04 image for $SHAPE"
  # shellcheck disable=SC2016 # the backticks are part of the query, not a command
  ads=$(get 'join(`\n`, data[].name)' iam availability-domain list -c "$ROOT")
  for ((i = 1; i <= TRIES && ! ${#vm}; i++)); do
    while IFS= read -r ad; do
      echo "try $i of $TRIES in $ad"
      if vm=$(oci --no-retry compute instance launch -c "$ROOT" --availability-domain "$ad" --display-name "$NAME" --shape "$SHAPE" \
        --shape-config '{"ocpus":2,"memoryInGBs":12}' --image-id "$image" --subnet-id "$subnet" --assign-public-ip true \
        --ssh-authorized-keys-file "$KEY.pub" --query data.id --raw-output 2>"$ERR"); then break; fi
      vm=
      grep -qiE 'out of (host )?capacity|TooManyRequests' "$ERR" || die "$(cat "$ERR")"
    done <<<"$ads"
    if [ -z "$vm" ] && [ "$i" -lt "$TRIES" ]; then echo "Oracle has no free machine right now; trying again in $PAUSE s"; sleep "$PAUSE"; fi
  done
  [ -n "$vm" ] || die "Oracle is out of free machines in your region. Nothing is broken: run the same command again in a few hours."
fi

for _ in $(seq 60); do
  state=$(get 'data."lifecycle-state"' compute instance get --instance-id "$vm")
  case $state in RUNNING) break ;; STOPPED | STOPPING) die "the server exists but is stopped: start it on the Oracle website, then run this again" ;; esac
  sleep "$WAIT"
done
[ "$state" = RUNNING ] || die "the server is still $state; run this again in a few minutes"
ip=$(get 'data[0]."public-ip"' compute instance list-vnics --instance-id "$vm")
[ -n "$ip" ] || die "the server has no public address yet; run this again in a minute"

cat <<EOF

== DONE. Your server is running.
Its address:  $ip

Wait a minute, then connect from here with:
ssh -i $KEY ubuntu@$ip
EOF
