#!/bin/bash
# A measurement, not a gate: runs chosen UI tests many times against the build build.sh made, and
# says how often each passed. For a test that fails now and then, where one run says little.
#
#   ui-soak.sh <times> <test>...             each test that many times
#   KAIRO_FLAGS="-KairoPlainPress YES" ui-soak.sh 6 testAReminderIsGivenATimeOfDayAndKeepsIt
#                                            the same, with launch flags added to every launch
#
# A failed run prints its steps and what was on the screen (the SCREEN lines the tests write).
set -uo pipefail
cd "$(dirname "$0")/.."
TIMES="${1:?how many times}"
shift
[ $# -gt 0 ] || { echo "ui-soak: name at least one test"; exit 2; }

DEVICE=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
for runtime, devices in sorted(json.load(sys.stdin)["devices"].items(), reverse=True):
    for device in devices if "iOS" in runtime else []:
        name = device["name"]
        if name.startswith("iPhone") and not name.startswith("iPhone Duo"):
            print(device["udid"])
            sys.exit(0)
')
[ -n "$DEVICE" ] || { echo "ui-soak: no iPhone Simulator is installed"; exit 2; }

OUT="build/reports/soak"
mkdir -p "$OUT"
ONLY=()
for test in "$@"; do
  ONLY+=("-only-testing:KairoUITests/DayTests/$test")
done
LABEL="${KAIRO_FLAGS:+ with ${KAIRO_FLAGS}}"
LOG="$OUT/soak-$(date +%H%M%S).log"
# xcodebuild hands TEST_RUNNER_<NAME> to the test runner as <NAME>.
TEST_RUNNER_KAIRO_FLAGS="${KAIRO_FLAGS:-}" xcodebuild test-without-building \
  -project ios/Kairo.xcodeproj -scheme Kairo -configuration Debug \
  -destination "id=$DEVICE" -derivedDataPath build/ios \
  "${ONLY[@]}" -test-iterations "$TIMES" > "$LOG" 2>&1 || true

for test in "$@"; do
  passed=$(grep -c "Test Case '-\[KairoUITests.DayTests $test\]' passed" "$LOG" || true)
  failed=$(grep -c "Test Case '-\[KairoUITests.DayTests $test\]' failed" "$LOG" || true)
  echo "SOAK$LABEL: $test passed $passed, failed $failed, of $TIMES"
  [ $((passed + failed)) -eq "$TIMES" ] || echo "SOAK$LABEL: $test ran $((passed + failed)) times, not $TIMES. See native/$LOG"
done
# Each failed run, step by step, with what was on the screen when it gave up.
awk '/^Test Case .* started\.$/ { block = "" }
     { block = block $0 "\n" }
     /^Test Case .* failed \(/ { printf "%s", block }' "$LOG" | grep -E "^Test Case|^ *t = |SCREEN: |error:" | cut -c1-240 | head -600
exit 0
