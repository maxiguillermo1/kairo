#!/bin/bash
# Films the fold tests on an iPad Simulator, where the app stands on the Duo's stage (DuoStage), and
# prints the film into the log as base64 between FILE-BEGIN and FILE-END. Then builds the app as a
# tester gets it, Release with no owner's flag, and shows that asking it for the new look or for
# Prototype Mode gives neither. Run after `build.sh --no-sim`. A measurement: nothing here signs,
# uploads or touches a phone.
set -euo pipefail
cd "$(dirname "$0")/.."
BUNDLE=com.maxiguillermo.kairo.native
OUT=build/reports/fold
mkdir -p "$OUT"
PAD=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
for runtime, devices in sorted(json.load(sys.stdin)["devices"].items(), reverse=True):
    for device in devices if "iOS" in runtime else []:
        if device["name"].startswith("iPad"):
            print(device["udid"]); sys.exit(0)')
[ -n "$PAD" ] || { echo "no iPad Simulator here"; exit 1; }
xcodebuild -version | tr '\n' ' '; echo "revision $(git rev-parse --short HEAD)"
xcrun simctl list devices | grep "$PAD"
build() { xcodebuild -project ios/Kairo.xcodeproj -scheme Kairo "$@" ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO; }
build -configuration Debug -destination "id=$PAD" -derivedDataPath build/ios build-for-testing > "$OUT/build.log" 2>&1 \
  || { grep "error:" "$OUT/build.log" | head; exit 1; }
xcrun simctl boot "$PAD" 2>/dev/null || true
xcrun simctl bootstatus "$PAD" -b > /dev/null

file() { echo "FILE-BEGIN $1"; base64 -b 160 -i "$2"; echo "FILE-END $1"; }
FAILED=0
for name in testTypingGoesOnThroughEveryPose testAPastDaysWordsStayOnThatDay testYearComesBackAsItWas; do
  xcrun simctl io "$PAD" recordVideo --codec h264 --force "$OUT/$name.mov" > /dev/null 2>&1 &
  RECORDER=$!
  sleep 2
  build -configuration Debug -destination "id=$PAD" -derivedDataPath build/ios \
    "-only-testing:KairoUITests/FoldTests/$name" test-without-building > "$OUT/$name.log" 2>&1 || FAILED=1
  grep -E "error:|Test Case .*(passed|failed)" "$OUT/$name.log" | cut -c1-300 || true
  kill -INT "$RECORDER" 2>/dev/null || true
  wait "$RECORDER" 2>/dev/null || true
  rm -f "$OUT/$name.mp4"
  avconvert --source "$OUT/$name.mov" --output "$OUT/$name.mp4" --preset Preset1280x720 --replace > /dev/null 2>&1 \
    && file "$name.mp4" "$OUT/$name.mp4" || echo "no film of $name"
done

echo "== The build a tester gets"
build -configuration Release -destination "generic/platform=iOS Simulator" -derivedDataPath build/tester build > "$OUT/release.log" 2>&1 \
  || { grep "error:" "$OUT/release.log" | head; exit 1; }
APP=build/tester/Build/Products/Release-iphonesimulator/Kairo.app
python3 scripts/check_tester_build.py "$APP" || FAILED=1
# The same search on the build that has both, so finding nothing above means something.
python3 scripts/check_tester_build.py build/ios/Build/Products/Debug-iphonesimulator/Kairo.app --owner || FAILED=1
xcrun simctl uninstall "$PAD" "$BUNDLE" 2>/dev/null || true
xcrun simctl install "$PAD" "$APP"
for asked in "" "-pagesLook YES -prototypeMode YES -KairoStage closed"; do
  # shellcheck disable=SC2086
  xcrun simctl launch --terminate-running-process "$PAD" "$BUNDLE" $asked > /dev/null
  sleep 12
  shot="tester-$([ -z "$asked" ] && echo plain || echo asked)"
  xcrun simctl io "$PAD" screenshot "$OUT/$shot.png" > /dev/null
  sips -Z 900 -s format jpeg -s formatOptions 45 "$OUT/$shot.png" --out "$OUT/$shot.jpg" > /dev/null
  file "$shot.jpg" "$OUT/$shot.jpg"
done
xcrun simctl uninstall "$PAD" "$BUNDLE" || true
xcrun simctl shutdown "$PAD" || true
exit "$FAILED"
