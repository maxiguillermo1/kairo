#!/bin/bash
# Gate 3, a measurement: cold launch to a usable Today, Release build, in an iPhone Simulator,
# on a store of ten years of days (3,650, gate 1's ten-year user).
#
#   measure-launch.sh                  seven launches of this revision
#   measure-launch.sh --runs N         N launches
#   measure-launch.sh --against <rev>  this revision and <rev>, built alike, launched in turns
#                                      (A B A B) on the same store, since one revision's launch
#                                      time moved 430 ms between two CI runs (51198694138 and
#                                      51215526752) while a second run is the only comparison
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
# CI compares with the revision in native/scripts/launch-baseline: the last one before a launch
# change, moved on once that change is measured.
#
# It does not fail: a Simulator on a shared CI Mac is a trend, not what a phone does. Mac only.
set -uo pipefail
cd "$(dirname "$0")/.."
ROOT=$(cd .. && pwd)
RUNS=7
AGAINST=""
while [ $# -gt 0 ]; do
  case "$1" in
    --runs) RUNS="${2:?--runs needs a number}"; shift 2 ;;
    --against) AGAINST="${2:?--against needs a revision}"; shift 2 ;;
    *) echo "measure-launch: unknown argument $1"; exit 0 ;;
  esac
done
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

# release_app <label> <checkout>: a Release build of that checkout, made here (or measure-fluid.sh's
# build of this revision when it is there), path printed.
release_app() {
  local label="$1" tree="$2" made="$ROOT/native/build/reports/fluid/derived-$1/Build/Products/Release-iphonesimulator/Kairo.app"
  if [ "$tree" = "$ROOT" ] && [ -d "$made" ]; then echo "$made"; return 0; fi
  (cd "$tree/native" && KAIRO_QUIET=1 bash scripts/build.sh --project-only) > "$OUT/build-$label.log" 2>&1 \
    || { echo "measure-launch: $label did not build, see native/build/reports/launch/build-$label.log" >&2; return 1; }
  xcodebuild -project "$tree/native/ios/Kairo.xcodeproj" -scheme Kairo -configuration Release \
    -destination "id=$DEVICE" -derivedDataPath "$OUT/derived-$label" \
    ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO \
    SWIFT_ACTIVE_COMPILATION_CONDITIONS='$(inherited) KAIRO_MEASURE' build >> "$OUT/build-$label.log" 2>&1 \
    || { echo "measure-launch: $label did not build as Release" >&2; grep -E "error:" "$OUT/build-$label.log" | head -20 >&2; return 1; }
  echo "$OUT/derived-$label/Build/Products/Release-iphonesimulator/Kairo.app"
}
HEAD_LABEL=$(git rev-parse --short HEAD)
APP=$(release_app "$HEAD_LABEL" "$ROOT") || exit 0
LABELS=("$HEAD_LABEL")
APPS=("$APP")
if [ -n "$AGAINST" ]; then
  BASE_LABEL=$(git rev-parse --short "$AGAINST")
  BASE_TREE="$OUT/tree-$BASE_LABEL"
  rm -rf "$BASE_TREE"
  git worktree add --detach "$BASE_TREE" "$AGAINST" > /dev/null 2>&1 || { echo "measure-launch: cannot check out $AGAINST"; exit 0; }
  BASE_APP=$(release_app "$BASE_LABEL" "$BASE_TREE") || { git worktree remove --force "$BASE_TREE"; exit 0; }
  LABELS=("$BASE_LABEL" "$HEAD_LABEL")
  APPS=("$BASE_APP" "$APP")
fi

xcrun simctl boot "$DEVICE" 2>/dev/null || true
xcrun simctl bootstatus "$DEVICE" -b > /dev/null
xcrun simctl terminate "$DEVICE" "$BUNDLE" > /dev/null 2>&1 || true
xcrun simctl uninstall "$DEVICE" "$BUNDLE" > /dev/null 2>&1 || true
xcrun simctl install "$DEVICE" "${APPS[0]}" || { echo "measure-launch: the build did not install"; exit 0; }
# Where the launch log is. Asked again after every install: installing a build moves the app's
# data, with its store, to a new folder (run 51233148578 waited on the old one until the job's
# time ran out).
find_log() {
  LOG="$(xcrun simctl get_app_container "$DEVICE" "$BUNDLE" data)/Documents/launch-log.jsonl"
  mkdir -p "$(dirname "$LOG")"
}
find_log

# launch <arguments…>: open Kairo, wait for its next launch line, then end the process.
launch() {
  local before
  before=$( [ -f "$LOG" ] && wc -l < "$LOG" || echo 0)
  xcrun simctl launch "$DEVICE" "$BUNDLE" "$@" > /dev/null
  for _ in $(seq 120); do
    [ "$( [ -f "$LOG" ] && wc -l < "$LOG" || echo 0)" -gt "$before" ] && break
    sleep 0.25
  done
  sleep 1
  xcrun simctl terminate "$DEVICE" "$BUNDLE" > /dev/null 2>&1 || true
  sleep 1
}

launch -KairoDemo YES -KairoDemoYears 9
# Each build in turn, installed over the other: the app's data stays, so both open the same store.
: > "$OUT/lines.tsv"
SILENT=0
for _ in $(seq "$RUNS"); do
  for i in "${!APPS[@]}"; do
    xcrun simctl install "$DEVICE" "${APPS[$i]}" > /dev/null 2>&1
    find_log
    : > "$LOG"
    launch -KairoDemo YES -KairoDemoOpenOnly YES
    if [ -s "$LOG" ]; then
      SILENT=0
      printf '%s\t%s\n' "${LABELS[$i]}" "$(tail -1 "$LOG")" >> "$OUT/lines.tsv"
    else
      SILENT=$((SILENT + 1))
      echo "measure-launch: ${LABELS[$i]} wrote no launch line within 30 s"
      [ "$SILENT" -ge 3 ] && { echo "measure-launch: three launches in a row wrote nothing; stopping"; break 2; }
    fi
  done
done
[ -n "$AGAINST" ] && git worktree remove --force "$BASE_TREE" > /dev/null 2>&1

python3 - "$OUT/lines.tsv" "${LABELS[@]}" <<'PY'
import json, statistics, sys
path, labels = sys.argv[1], sys.argv[2:]
by_label = {}
for row in open(path):
    label, _, text = row.rstrip("\n").partition("\t")
    by_label.setdefault(label, []).append(json.loads(text))
if not by_label:
    print("measure-launch: no launch wrote a line; see native/build/reports/launch")
    sys.exit(0)
median = statistics.median
def summary(values):
    return f"median {median(values):.0f} ms of {len(values)} (range {min(values)} to {max(values)})"
for name, key in (("first frame", "sinceProcessStartMs"), ("usable Today", "usableMs")):
    parts = {label: [l[key] for l in by_label.get(label, []) if key in l] for label in labels}
    text = "; ".join(f"{label} {summary(got)}" for label, got in parts.items() if got)
    if len(labels) == 2 and all(parts.values()):
        was, now = median(parts[labels[0]]), median(parts[labels[1]])
        text += f"; change {now - was:+.0f} ms ({100 * (now - was) / was:+.1f} %)"
    print(f"LAUNCH {name}: {text}")
for label in labels:
    lines = by_label.get(label, [])
    steps = {}
    for line in lines:
        for step, at in line.get("phases", {}).items():
            steps.setdefault(step, []).append(at)
    if steps:
        ordered = sorted(steps, key=lambda step: median(steps[step]))
        print(f"LAUNCH steps, median ms since the process started: {label} "
              + ", ".join(f"{step} {median(steps[step]):.0f}" for step in ordered))
    print(f"LAUNCH reads of everything begun by then: {label} " + " ".join(str(l.get("refreshes", "?")) for l in lines))
PY
exit 0
