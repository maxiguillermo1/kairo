#!/bin/bash
# Gate 3, a measurement: cold launch to a usable Today, Release build, in an iPhone Simulator,
# on a store of ten years of days (3,650, gate 1's ten-year user).
#
#   measure-launch.sh            seven launches of this revision
#   measure-launch.sh --runs N   N launches
#
# The first launch writes the ten demo years; each measured launch then opens that store as it is
# (`-KairoDemoOpenOnly YES`), so the time is Kairo opening, not the demo being written. Between
# launches the process is ended, so each is a cold start of the process (the files it reads may
# still be in the Mac's cache). Times come from the app's own launch log (`LaunchLog.swift`):
#
#   LAUNCH first frame: median <ms> of <n> (range a to b)
#   LAUNCH usable Today: median <ms> of <n> (range a to b)
#   LAUNCH reads of everything begun by then: <counts>
#
# It does not fail: a Simulator on a shared CI Mac is a trend, not what a phone does. Mac only.
set -uo pipefail
cd "$(dirname "$0")/.."
ROOT=$(cd .. && pwd)
RUNS=7
[ "${1:-}" = "--runs" ] && RUNS="${2:?--runs needs a number}"
BUNDLE=com.maxiguillermo.kairo.native
OUT="$ROOT/native/build/reports/launch"
mkdir -p "$OUT"
DEVICE=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
for runtime, devices in sorted(json.load(sys.stdin)["devices"].items(), reverse=True):
    for device in devices if "iOS" in runtime else []:
        if device["name"].startswith("iPhone") and not device["name"].startswith("iPhone Duo"):
            print(device["udid"])
            sys.exit(0)
')
[ -n "$DEVICE" ] || { echo "measure-launch: no iPhone Simulator is installed"; exit 0; }

# The Release build measure-fluid.sh made for this revision, or one made here alike.
HEAD_LABEL=$(git rev-parse --short HEAD)
APP="$ROOT/native/build/reports/fluid/derived-$HEAD_LABEL/Build/Products/Release-iphonesimulator/Kairo.app"
if [ ! -d "$APP" ]; then
  (KAIRO_QUIET=1 bash scripts/build.sh --project-only) > "$OUT/build.log" 2>&1 \
    || { echo "measure-launch: the project did not build, see native/build/reports/launch/build.log"; exit 0; }
  xcodebuild -project ios/Kairo.xcodeproj -scheme Kairo -configuration Release \
    -destination "id=$DEVICE" -derivedDataPath "$OUT/derived" \
    ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO \
    SWIFT_ACTIVE_COMPILATION_CONDITIONS='$(inherited) KAIRO_MEASURE' build >> "$OUT/build.log" 2>&1 \
    || { echo "measure-launch: Release did not build"; grep -E "error:" "$OUT/build.log" | head -20; exit 0; }
  APP="$OUT/derived/Build/Products/Release-iphonesimulator/Kairo.app"
fi

xcrun simctl boot "$DEVICE" 2>/dev/null || true
xcrun simctl bootstatus "$DEVICE" -b > /dev/null
xcrun simctl terminate "$DEVICE" "$BUNDLE" > /dev/null 2>&1 || true
xcrun simctl uninstall "$DEVICE" "$BUNDLE" > /dev/null 2>&1 || true
xcrun simctl install "$DEVICE" "$APP" || { echo "measure-launch: the build did not install"; exit 0; }
LOG="$(xcrun simctl get_app_container "$DEVICE" "$BUNDLE" data)/Documents/launch-log.jsonl"

# launch <arguments…>: open Kairo, wait for its next launch line, then end the process.
launch() {
  local before
  before=$( [ -f "$LOG" ] && wc -l < "$LOG" || echo 0)
  xcrun simctl launch "$DEVICE" "$BUNDLE" "$@" > /dev/null
  for _ in $(seq 240); do
    [ "$( [ -f "$LOG" ] && wc -l < "$LOG" || echo 0)" -gt "$before" ] && break
    sleep 0.25
  done
  sleep 1
  xcrun simctl terminate "$DEVICE" "$BUNDLE" > /dev/null 2>&1 || true
  sleep 1
}

launch -KairoDemo YES -KairoDemoYears 9
: > "$LOG"
for _ in $(seq "$RUNS"); do
  launch -KairoDemo YES -KairoDemoOpenOnly YES
done
cp "$LOG" "$OUT/launch-log.jsonl"

python3 - "$LOG" "$HEAD_LABEL" <<'PY'
import json, statistics, sys
path, label = sys.argv[1], sys.argv[2]
lines = [json.loads(line) for line in open(path) if line.strip()]
if not lines:
    print("measure-launch: no launch wrote a line; see native/build/reports/launch")
    sys.exit(0)
def report(name, key):
    got = [line[key] for line in lines if key in line]
    if got:
        print(f"LAUNCH {name}: {label} median {statistics.median(got):.0f} ms of {len(got)} (range {min(got)} to {max(got)})")
report("first frame", "sinceProcessStartMs")
report("usable Today", "usableMs")
# Each step's median time since the process started, in the order the first launch reached them.
names = []
for line in lines:
    for name in line.get("phases", {}):
        if name not in names:
            names.append(name)
if names:
    order = sorted(names, key=lambda n: statistics.median([l["phases"][n] for l in lines if n in l.get("phases", {})]))
    print(f"LAUNCH steps, median ms since the process started: {label} " + ", ".join(
        f"{n} {statistics.median([l['phases'][n] for l in lines if n in l.get('phases', {})]):.0f}" for n in order))
print(f"LAUNCH reads of everything begun by then: {label} " + " ".join(str(line.get('refreshes', '?')) for line in lines))
PY
exit 0
