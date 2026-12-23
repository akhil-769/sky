#!/usr/bin/env bash
# MobSF static analysis of an APK (spec §33: MobSF/MASTG testing).
# Usage: scripts/mobsf-scan.sh <apk> <report-dir>
# Expects MobSF at $MOBSF_URL (default http://127.0.0.1:8000) with $MOBSF_API_KEY.
# Fails on any high-severity finding that isn't triaged in tools/mobsf/triage.json.
set -euo pipefail
apk=${1:?apk}; out=${2:?report dir}
url=${MOBSF_URL:-http://127.0.0.1:8000}; key=${MOBSF_API_KEY:?MOBSF_API_KEY}
mkdir -p "$out"
for _ in $(seq 1 90); do curl -fsS "$url/api/v1/scans" -H "Authorization: $key" >/dev/null 2>&1 && break; sleep 2; done
hash=$(curl -fsS -F "file=@$apk" "$url/api/v1/upload" -H "Authorization: $key" | python3 -c 'import sys,json; print(json.load(sys.stdin)["hash"])')
curl -fsS -X POST --data-urlencode "hash=$hash" "$url/api/v1/scan" -H "Authorization: $key" > "$out/mobsf-report.json"
curl -fsS -X POST --data-urlencode "hash=$hash" "$url/api/v1/scorecard" -H "Authorization: $key" > "$out/mobsf-scorecard.json"
curl -fsS -X POST --data-urlencode "hash=$hash" "$url/api/v1/download_pdf" -H "Authorization: $key" -o "$out/mobsf-report.pdf" || true
python3 - "$out/mobsf-scorecard.json" "$(dirname "$0")/../tools/mobsf/triage.json" <<'PY'
import json, sys
card = json.load(open(sys.argv[1]))
triage = {t["title"]: t["reason"] for t in json.load(open(sys.argv[2]))["high"]}
print(f"MobSF security score: {card.get('security_score')}/100, trackers: {card.get('trackers', {}).get('detected_trackers', 'n/a')}")
for level in ("high", "warning", "info", "secure", "hotspot"):
    items = card.get(level, [])
    print(f"\n{level.upper()} ({len(items)})")
    for i in items:
        t = i.get("title", "?")
        note = f"  [triaged: {triage[t]}]" if level == "high" and t in triage else ""
        print(f"  - {t}{note}")
untriaged = [i.get("title") for i in card.get("high", []) if i.get("title") not in triage]
if untriaged:
    print("\nUntriaged high-severity findings:\n  " + "\n  ".join(untriaged))
    sys.exit(1)
print("\nNo untriaged high-severity findings.")
PY
