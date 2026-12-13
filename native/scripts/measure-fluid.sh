#!/bin/bash
# Gate 3, a measurement: builds Kairo as Release for testing and runs FluidityTests in an iPhone
# Simulator on the demo year: opening, switching tabs, picking moods, scrolling the journal.
# Prints each number as `FLUID: <test> <metric> <average> <unit> (spread <rsd>)`. Mac only.
set -uo pipefail
cd "$(dirname "$0")/.."

DEVICE=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
for runtime, devices in sorted(json.load(sys.stdin)["devices"].items(), reverse=True):
    for device in devices if "iOS" in runtime else []:
        if device["name"].startswith("iPhone") and not device["name"].startswith("iPhone Duo"):
            print(device["udid"])
            sys.exit(0)
')
[ -n "$DEVICE" ] || { echo "measure-fluid: no iPhone Simulator is installed"; exit 2; }

OUT="build/reports/fluid"
mkdir -p "$OUT"
LOG="$OUT/fluid-$(git rev-parse --short HEAD 2>/dev/null || echo work).log"
xcodebuild -project ios/Kairo.xcodeproj -scheme Kairo -configuration Release \
  -destination "id=$DEVICE" -derivedDataPath build/ios-release \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO \
  -only-testing:KairoUITests/FluidityTests test > "$LOG" 2>&1 || true

# xcodebuild writes: <file>: Test Case '-[KairoUITests.FluidityTests testX]' measured [Name, unit] average: 1.234, relative standard deviation: 5.6%, values: [...]
grep -E "measured \[" "$LOG" | sed -E "s/.*FluidityTests ([A-Za-z]+)\]' measured \[([^,]+), ([^]]+)\] average: ([0-9.]+), relative standard deviation: ([0-9.]+%).*/FLUID: \1 \2 \4 \3 (spread \5)/" 
grep -E "Test Case .*(passed|failed)|error:" "$LOG" | head -20
grep -q "measured \[" "$LOG" || { echo "measure-fluid: no numbers came out, see native/$LOG"; tail -40 "$LOG"; }
exit 0
