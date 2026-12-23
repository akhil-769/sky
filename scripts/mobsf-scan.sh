#!/usr/bin/env bash
# MobSF static analysis of an APK (spec §33: MobSF/MASTG testing).
# Usage: scripts/mobsf-scan.sh <apk> <report-dir> [r8-mapping.txt]
# With the R8 mapping, findings in renamed classes are shown with their original names.
# Expects MobSF at $MOBSF_URL (default http://127.0.0.1:8000) with $MOBSF_API_KEY.
# Fails on any high-severity finding that isn't triaged in tools/mobsf/triage.json.
set -euo pipefail
apk=${1:?apk}; out=${2:?report dir}; mapping=${3:-}
url=${MOBSF_URL:-http://127.0.0.1:8000}; key=${MOBSF_API_KEY:?MOBSF_API_KEY}
mkdir -p "$out"
# MobSF migrates its database on first start: allow up to 5 minutes.
up=0
for _ in $(seq 1 150); do
  if curl -fsS "$url/api/v1/scans" -H "Authorization: $key" >/dev/null 2>&1; then up=1; break; fi
  sleep 2
done
[ "$up" = 1 ] || { echo "MobSF didn't start"; exit 1; }
hash=$(curl -fsS -F "file=@$apk" "$url/api/v1/upload" -H "Authorization: $key" | python3 -c 'import sys,json; print(json.load(sys.stdin)["hash"])')
curl -fsS -X POST --data-urlencode "hash=$hash" "$url/api/v1/scan" -H "Authorization: $key" > "$out/mobsf-report.json"
curl -fsS -X POST --data-urlencode "hash=$hash" "$url/api/v1/scorecard" -H "Authorization: $key" > "$out/mobsf-scorecard.json"
curl -fsS -X POST --data-urlencode "hash=$hash" "$url/api/v1/download_pdf" -H "Authorization: $key" -o "$out/mobsf-report.pdf" || true
python3 - "$out/mobsf-scorecard.json" "$(dirname "$0")/../tools/mobsf/triage.json" "$out/mobsf-report.json" "$mapping" <<'PY'
import json, re, sys
# R8 mapping: "original.Class -> obfuscated.Name:" (members are indented).
renamed = {}
if len(sys.argv) > 4 and sys.argv[4]:
    try:
        for line in open(sys.argv[4], encoding="utf-8", errors="replace"):
            m = re.match(r"^(\S+) -> (\S+):$", line.rstrip("\n"))
            if m:
                renamed[m.group(2)] = m.group(1)
    except OSError:
        pass
def original(path):
    """defpackage/f7.java or a/b/C.java -> the class name before R8, when known."""
    cls = re.sub(r"\.(java|kt)$", "", path).replace("/", ".")
    cls = cls[len("defpackage."):] if cls.startswith("defpackage.") else cls
    return f"{path}  (= {renamed[cls]})" if cls in renamed else path
card = json.load(open(sys.argv[1]))
try:
    report = json.load(open(sys.argv[3]))
except (OSError, ValueError):
    report = {}
triage = {t["title"]: t["reason"] for t in json.load(open(sys.argv[2]))["high"]}
trackers = card.get("trackers")
if isinstance(trackers, dict):
    trackers = trackers.get("detected_trackers")
print(f"MobSF security score: {card.get('security_score')}/100, trackers: {trackers}")
for level in ("high", "warning", "info", "secure", "hotspot"):
    items = card.get(level) or []
    if not isinstance(items, list):
        items = []
    print(f"\n{level.upper()} ({len(items)})")
    for i in items:
        t = i.get("title", "?")
        note = f"  [triaged: {triage[t]}]" if level == "high" and t in triage else ""
        print(f"  - {t}{note}")
# Evidence for triage: where each high-severity code finding matched.
findings = (report.get("code_analysis") or {}).get("findings") or {}
for rule, f in sorted(findings.items()):
    meta = f.get("metadata") or {}
    if meta.get("severity") != "high":
        continue
    files = sorted((f.get("files") or {}).keys())
    print(f"\nCode finding {rule}: {meta.get('description', '')[:120]}")
    for path in files[:20]:
        print(f"    {original(path)}")
    if len(files) > 20:
        print(f"    ... and {len(files) - 20} more")
high = card.get("high") if isinstance(card.get("high"), list) else []
untriaged = [i.get("title") for i in high if i.get("title") not in triage]
if untriaged:
    print("\nUntriaged high-severity findings:\n  " + "\n  ".join(untriaged))
    sys.exit(1)
print("\nNo untriaged high-severity findings.")
PY
