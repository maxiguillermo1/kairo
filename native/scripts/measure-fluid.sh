#!/bin/bash
# Gate 3, a measurement: how quick Kairo feels, as FluidityTests time it on the demo year in an
# iPhone Simulator, Release build: opening, switching tabs, picking moods, scrolling the journal.
#
#   measure-fluid.sh                     this revision, two rounds
#   measure-fluid.sh --against <rev>     this revision and <rev>, built alike and run in turns
#                                        (A B A B), so a slow moment on the Mac falls on both
#
# Prints `FLUID <test> <metric>: <rev> median <m> s of <n>` per revision, and the change.
# It does not fail: a Simulator on a shared CI Mac shows a trend, not what a phone feels. Mac only.
set -uo pipefail
cd "$(dirname "$0")/.."
ROOT=$(cd .. && pwd)
AGAINST=""
[ "${1:-}" = "--against" ] && AGAINST="${2:?--against needs a revision}"

DEVICE=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
for runtime, devices in sorted(json.load(sys.stdin)["devices"].items(), reverse=True):
    for device in devices if "iOS" in runtime else []:
        if device["name"].startswith("iPhone") and not device["name"].startswith("iPhone Duo"):
            print(device["udid"])
            sys.exit(0)
')
[ -n "$DEVICE" ] || { echo "measure-fluid: no iPhone Simulator is installed"; exit 2; }
OUT="$ROOT/native/build/reports/fluid"
mkdir -p "$OUT"
RESULTS="$OUT/values.tsv"
: > "$RESULTS"

# build <label> <checkout>: the core, the Xcode project and a Release build for testing.
build() {
  local label="$1" tree="$2"
  (cd "$tree/native" && KAIRO_QUIET=1 bash scripts/build.sh --project-only) > "$OUT/build-$label.log" 2>&1 \
    || { echo "measure-fluid: $label did not build, see native/build/reports/fluid/build-$label.log"; tail -20 "$OUT/build-$label.log"; return 1; }
  xcodebuild -project "$tree/native/ios/Kairo.xcodeproj" -scheme Kairo -configuration Release \
    -destination "id=$DEVICE" -derivedDataPath "$OUT/derived-$label" \
    ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO \
    SWIFT_ACTIVE_COMPILATION_CONDITIONS='$(inherited) KAIRO_MEASURE' build-for-testing >> "$OUT/build-$label.log" 2>&1 \
    || { echo "measure-fluid: $label did not build for testing"; grep -E "error:" "$OUT/build-$label.log" | head -20; return 1; }
}

# run <label> <checkout> <round>: the tests once, every measured value kept as `label test metric value`.
run() {
  local label="$1" tree="$2" log="$OUT/run-$1-$3.log"
  xcodebuild -project "$tree/native/ios/Kairo.xcodeproj" -scheme Kairo -configuration Release \
    -destination "id=$DEVICE" -derivedDataPath "$OUT/derived-$label" \
    -only-testing:KairoUITests/FluidityTests test-without-building > "$log" 2>&1 || true
  # xcodebuild writes: Test Case '-[KairoUITests.FluidityTests testX]' measured [Name, s] average: …, values: [a, b, …]
  python3 - "$label" "$log" >> "$RESULTS" <<'PY'
import re, sys
label, log = sys.argv[1], sys.argv[2]
for line in open(log, errors="replace"):
    found = re.search(r"FluidityTests (\w+)\]' measured \[([^,\]]+)[^\]]*\] average: ([0-9.]+)", line)
    if not found:
        continue
    each = re.search(r"values: \[([^\]]*)\]", line)
    # Each iteration's value where xcodebuild lists them, else the run's average once.
    for value in each.group(1).split(",") if each else [found.group(3)]:
        print(f"{label}\t{found.group(1)}\t{found.group(2)}\t{float(value)}")
PY
  grep -E "FluidityTests .*failed|error:" "$log" | head -5
  grep -m1 "measured \[" "$log" | cut -c1-300
}

HEAD_LABEL=$(git rev-parse --short HEAD)
build "$HEAD_LABEL" "$ROOT" || exit 0
if [ -n "$AGAINST" ]; then
  BASE_LABEL=$(git rev-parse --short "$AGAINST")
  BASE_TREE="$OUT/tree-$BASE_LABEL"
  rm -rf "$BASE_TREE"
  git worktree add --detach "$BASE_TREE" "$AGAINST" > /dev/null 2>&1 || { echo "measure-fluid: cannot check out $AGAINST"; exit 0; }
  build "$BASE_LABEL" "$BASE_TREE" || exit 0
  for round in 1 2; do
    run "$BASE_LABEL" "$BASE_TREE" "$round"
    run "$HEAD_LABEL" "$ROOT" "$round"
  done
  git worktree remove --force "$BASE_TREE" > /dev/null 2>&1
else
  for round in 1 2; do run "$HEAD_LABEL" "$ROOT" "$round"; done
fi

python3 - "$RESULTS" "${BASE_LABEL:-}" "$HEAD_LABEL" <<'PY'
import statistics, sys
path, base, head = sys.argv[1], sys.argv[2], sys.argv[3]
values = {}
for line in open(path):
    label, test, metric, value = line.rstrip("\n").split("\t")
    values.setdefault((test, metric), {}).setdefault(label, []).append(float(value))
if not values:
    print("measure-fluid: no numbers came out; see native/build/reports/fluid/run-*.log")
for (test, metric), by_label in sorted(values.items()):
    parts = []
    for label in [l for l in (base, head) if l and l in by_label]:
        got = by_label[label]
        parts.append(f"{label} median {statistics.median(got):.3f} s of {len(got)} (range {min(got):.3f} to {max(got):.3f})")
    change = ""
    if base in by_label and head in by_label:
        was, now = statistics.median(by_label[base]), statistics.median(by_label[head])
        change = f"; change {100 * (now - was) / was:+.1f} %"
    print(f"FLUID {test} {metric}: " + "; ".join(parts) + change)
PY
exit 0
