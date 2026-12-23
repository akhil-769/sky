#!/usr/bin/env bash
# MASVS checks on a built release APK (spec §25.5). Usage: scripts/check-apk.sh <apk>
# Needs the Android SDK build-tools (aapt) on ANDROID_HOME. Exits non-zero on failure.
set -euo pipefail
apk=${1:?usage: check-apk.sh <apk>}
aapt=$(printf '%s\n' "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/aapt
fail=0
ok() { echo "ok    $*"; }
bad() { echo "FAIL  $*"; fail=1; }

manifest=$("$aapt" dump xmltree "$apk" AndroidManifest.xml)
attr() { # value of an application attribute, e.g. attr debuggable
  echo "$manifest" | awk '/E: application/{a=1} a && /E: (activity|service|receiver|provider)/{exit} a' | grep -E "A: android:$1\(" | head -1 | sed -E 's/.*=\(type 0x[0-9a-f]+\)//; s/.*="?([^" ]*)"?.*/\1/'
}

check() { local d=$1; shift; if "$@"; then ok "$d"; else bad "$d"; fi; }
files=$(unzip -Z1 "$apk")
# shellcheck disable=SC2329 # invoked through check
has_file() { grep -qE "$1" <<<"$files"; }
# shellcheck disable=SC2329
in_manifest() { grep -qE "$1" <<<"$manifest"; }
# shellcheck disable=SC2329
eq() { [ "$1" = "$2" ]; }
# shellcheck disable=SC2329
not() { ! "$@"; }

# MSTG-CODE-2: not debuggable.
check "not debuggable" not in_manifest 'A: android:debuggable\(0x0101000f\)=\(type 0x12\)0xffffffff'
# MSTG-STORAGE-8: no backups.
check "allowBackup=false" eq "$(attr allowBackup)" "0x0"
# MSTG-NETWORK-2: no cleartext, and a network security config.
check "usesCleartextTraffic=false" eq "$(attr usesCleartextTraffic)" "0x0"
check "networkSecurityConfig set" in_manifest 'A: android:networkSecurityConfig'
# MSTG-NETWORK-4: a pin-set with at least two pins, somewhere in the compiled XML.
pins=0
while read -r f; do
  n=$("$aapt" dump xmltree "$apk" "$f" 2>/dev/null | grep -c 'E: pin ' || true)
  pins=$((pins + n))
done < <(grep -E '^res/.*\.xml$' <<<"$files")
check "certificate pins: $pins (need 2+)" [ "$pins" -ge 2 ]

# MSTG-PLATFORM-1: exported components. Only the launcher activity is open to other
# apps; anything else exported must be permission-protected.
# Each component is printed when the next one starts (or at the end), so attribute order
# doesn't matter. Only its first android:name counts (intent-filter actions also have
# names). No android:exported means not exported (targetSdk 31+).
exported=$(awk '
  function flush() { if (kind != "") print kind, name, (exported_ == "" ? "no" : exported_), perm; kind = "" }
  /E: (activity|activity-alias|service|receiver|provider) / { flush(); kind = $2; name = ""; exported_ = ""; perm = "" ; next }
  /E: application/ { flush(); next }
  kind != "" && name == "" && /A: android:name\(/ { match($0, /"[^"]*"/); name = substr($0, RSTART + 1, RLENGTH - 2) }
  kind != "" && /A: android:exported\(/ { exported_ = ($0 ~ /0xffffffff/) ? "yes" : "no" }
  kind != "" && perm == "" && /A: android:permission\(/ { match($0, /"[^"]*"/); perm = substr($0, RSTART + 1, RLENGTH - 2) }
  END { flush() }' <<<"$manifest")
while read -r line; do [ -n "$line" ] && echo "      component: $line"; done <<<"$exported"
open=$(awk '$3=="yes" && $4=="" && $2 !~ /\.MainActivity$/' <<<"$exported")
check "no unprotected exported components besides the launcher${open:+: $open}" [ -z "$open" ]

# MSTG-RESILIENCE-9 / release hygiene: Hermes bytecode, no source maps, R8 ran.
magic=$({ unzip -p "$apk" assets/index.android.bundle || true; } | head -c 8 | od -An -tx1 | tr -d ' \n' || true)
check "JavaScript shipped as Hermes bytecode ($magic)" eq "$magic" "c61fbc03c103191f"
check "no source maps" not has_file '\.map$'
check "no test-only libsignal" not has_file 'libsignal_jni_testing\.so'
check "MLS core present" has_file 'lib/arm64-v8a/libsky_mls\.so'
check "libsignal present" has_file 'lib/arm64-v8a/libsignal_jni\.so'
# R8 renames app classes: our dispatcher shouldn't appear by name in the dex.
dexnames=$(unzip -p "$apk" 'classes*.dex' | strings -n 12 | grep -c 'app/sky/signal/SignalDispatch' || true)
check "app classes obfuscated by R8" eq "$dexnames" "0"

badging=$("$aapt" dump badging "$apk")
grep -E "^(package|sdkVersion|targetSdkVersion)" <<<"$badging" | sed 's/^/      /'
# Android 10+ only (MobSF: older versions no longer get reasonable security updates).
minsdk=$(sed -nE "s/^sdkVersion:'([0-9]+)'.*/\1/p" <<<"$badging")
check "minSdk ${minsdk:-?} (need 29+)" [ "${minsdk:-0}" -ge 29 ]
exit $fail
