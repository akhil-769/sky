#!/usr/bin/env bash
# Install SKY on a running emulator and check that it really starts: the process stays
# up, the first screen renders, and nothing crashes. Run by CI (android-emulator-runner).
# Usage: scripts/emulator-smoke.sh path/to/app.apk
set -euo pipefail
APK="$1"
PKG=app.sky.messenger
OUT="${SMOKE_OUT:-emulator-smoke}"
mkdir -p "$OUT"

adb wait-for-device
until [ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ]; do sleep 2; done
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0

adb install -r "$APK"
# The installed app keeps no backup (allowBackup=false) and asks for no dangerous permission up front.
adb shell dumpsys package "$PKG" > "$OUT/package.txt"
if grep -E 'android.permission.(CAMERA|RECORD_AUDIO|POST_NOTIFICATIONS): granted=true' "$OUT/package.txt"; then
  echo "::error::a permission was granted before anyone asked"; exit 1
fi
grep -q 'ALLOW_BACKUP' "$OUT/package.txt" && { echo "::error::backup is allowed"; exit 1; } || true

adb logcat -c
start=$(date +%s)
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 > /dev/null

# Wait for the first screen (onboarding: "Say it. Let it go."), up to 3 minutes.
found=0
for _ in $(seq 1 90); do
  adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1 || true
  adb pull /sdcard/ui.xml "$OUT/ui.xml" > /dev/null 2>&1 || true
  if grep -q 'Say it' "$OUT/ui.xml" 2>/dev/null; then found=1; break; fi
  sleep 2
done
echo "first screen after $(( $(date +%s) - start )) s"
adb logcat -d > "$OUT/logcat.txt"
adb shell screencap -p /sdcard/s.png && adb pull /sdcard/s.png "$OUT/screen.png" > /dev/null || true
if [ "$found" != 1 ]; then echo "::error::the first screen never appeared"; tail -80 "$OUT/logcat.txt"; exit 1; fi

# Still alive 20 s later, with no crash from SKY's process (Java or native).
sleep 20
pid=$(adb shell pidof "$PKG" | tr -d '\r')
[ -n "$pid" ] || { echo "::error::SKY's process died"; exit 1; }
adb logcat -d > "$OUT/logcat.txt"
if grep -E "FATAL EXCEPTION|Fatal signal|AndroidRuntime: Process: $PKG" "$OUT/logcat.txt" | grep -v ' I '; then
  echo "::error::a crash was logged"; exit 1
fi
# Nothing secret in the log: no tokens or keys printed by the app.
if grep -iE "$PKG|ReactNativeJS" "$OUT/logcat.txt" | grep -iE 'bearer [A-Za-z0-9]|access_token|refresh_token|private_key|BEGIN [A-Z ]*PRIVATE'; then
  echo "::error::something that looks like a secret was logged"; exit 1
fi
# Kept with the other artifacts for reading later.
adb shell dumpsys window windows > "$OUT/windows.txt" || true
echo "SKY started, rendered its first screen and stayed up (pid $pid)."
