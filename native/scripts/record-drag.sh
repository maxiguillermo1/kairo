#!/usr/bin/env bash
# Records the Simulator while a UI test holds and drags across the year, in light and in dark,
# then prints frames into the log (SHOT-BEGIN/SHOT-END, base64 JPEG) for looking at the preview
# above the finger mid-gesture, which a still screenshot cannot catch. Run after build.sh, which
# leaves the test build in build/ios. Mac only.
set -uo pipefail
cd "$(dirname "$0")/.."
OUT=build/reports/drag
mkdir -p "$OUT"
DEVICE=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
for runtime, devices in sorted(json.load(sys.stdin)["devices"].items(), reverse=True):
    for device in devices if "iOS" in runtime else []:
        if device["name"].startswith("iPhone") and not device["name"].startswith("iPhone Duo"):
            print(device["udid"]); sys.exit(0)
')
[ -n "$DEVICE" ] || { echo "no iPhone Simulator"; exit 0; }
xcrun simctl boot "$DEVICE" 2>/dev/null || true
xcrun simctl bootstatus "$DEVICE" -b > /dev/null

cat > "$OUT/frames.swift" <<'SWIFT'
import AVFoundation
import AppKit
let url = URL(fileURLWithPath: CommandLine.arguments[1])
let prefix = CommandLine.arguments[2]
let asset = AVURLAsset(url: url)
let generator = AVAssetImageGenerator(asset: asset)
generator.appliesPreferredTrackTransform = true
generator.requestedTimeToleranceBefore = .zero
generator.requestedTimeToleranceAfter = .zero
let seconds = CMTimeGetSeconds(asset.duration)
var t = 0.0
var n = 0
while t < seconds {
    if let image = try? generator.copyCGImage(at: CMTime(seconds: t, preferredTimescale: 600), actualTime: nil) {
        let rep = NSBitmapImageRep(cgImage: image)
        if let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.4]) {
            try? jpeg.write(to: URL(fileURLWithPath: String(format: "%@-%03d.jpg", prefix, n)))
        }
    }
    t += 0.5
    n += 1
}
SWIFT

for look in light dark; do
  xcrun simctl ui "$DEVICE" appearance "$look"
  rm -f "$OUT/$look.mp4"
  xcrun simctl io "$DEVICE" recordVideo --codec h264 --force "$OUT/$look.mp4" > /dev/null 2>&1 &
  RECORDER=$!
  sleep 2
  TEST_RUNNER_KAIRO_RECORD=1 xcodebuild -project ios/Kairo.xcodeproj -scheme Kairo -configuration Debug \
    -destination "id=$DEVICE" -derivedDataPath build/ios ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO \
    -only-testing:KairoUITests/DayTests/testRecordedDragAcrossTheYear test-without-building > "$OUT/test-$look.log" 2>&1 || true
  grep -E "Test Case .*(passed|failed|skipped)" "$OUT/test-$look.log" || tail -5 "$OUT/test-$look.log"
  kill -INT "$RECORDER" 2>/dev/null || true
  wait "$RECORDER" 2>/dev/null || true
  [ -s "$OUT/$look.mp4" ] || { echo "no recording for $look"; continue; }
  swift "$OUT/frames.swift" "$OUT/$look.mp4" "$OUT/$look" 2>&1 | tail -3
  for frame in "$OUT/$look"-*.jpg; do
    [ -f "$frame" ] || continue
    sips -Z 700 "$frame" > /dev/null
    name="drag-$look-$(basename "$frame" .jpg | sed 's/.*-//')"
    echo "SHOT-BEGIN $name"
    base64 -b 160 -i "$frame"
    echo "SHOT-END $name"
  done
done
xcrun simctl ui "$DEVICE" appearance light
