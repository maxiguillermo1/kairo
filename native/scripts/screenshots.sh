#!/bin/bash
# Launches the Simulator build on its demo year and prints small screenshots into the log as
# base64, between SHOT-BEGIN and SHOT-END lines, so a session with no screen can look at the app.
# Run after build.sh. CI runs it (.github/workflows/native.yml).
set -euo pipefail
cd "$(dirname "$0")/.."
BUNDLE=com.maxiguillermo.kairo.native
APP="build/ios/Build/Products/Debug-iphonesimulator/Kairo.app"
OUT="build/reports/screenshots"
mkdir -p "$OUT"

# device <name prefix> [not prefix]: the newest available Simulator whose name starts with the prefix.
device() {
  xcrun simctl list devices available -j | python3 -c '
import json, sys
want, skip = sys.argv[1], sys.argv[2]
for runtime, devices in sorted(json.load(sys.stdin)["devices"].items(), reverse=True):
    for device in devices if "iOS" in runtime else []:
        name = device["name"]
        if name.startswith(want) and not (skip and name.startswith(skip)):
            print(device["udid"])
            sys.exit(0)
' "$1" "${2:-}"
}

# shoot <udid> <label> <tab>...: one screenshot per tab, the app launched fresh on its demo year.
shoot() {
  local udid="$1" label="$2"
  shift 2
  xcrun simctl boot "$udid" 2>/dev/null || true
  xcrun simctl bootstatus "$udid" -b > /dev/null
  xcrun simctl ui "$udid" appearance light
  xcrun simctl install "$udid" "$APP"
  for tab in "$@"; do
    xcrun simctl terminate "$udid" "$BUNDLE" 2>/dev/null || true
    xcrun simctl launch "$udid" "$BUNDLE" -KairoDemo YES -KairoTab "$tab" > /dev/null
    sleep 7
    xcrun simctl io "$udid" screenshot "$OUT/$label-$tab.png" > /dev/null
    sips -Z 1000 -s format jpeg -s formatOptions 45 "$OUT/$label-$tab.png" --out "$OUT/$label-$tab.jpg" > /dev/null
    echo "SHOT-BEGIN $label-$tab"
    base64 -b 160 -i "$OUT/$label-$tab.jpg"
    echo "SHOT-END $label-$tab"
  done
  xcrun simctl shutdown "$udid" 2>/dev/null || true
}

PHONE=$(device "iPhone" "iPhone Duo")
[ -n "$PHONE" ] && shoot "$PHONE" phone today year journal
# An iPad is wide enough for the two-pane layout the iPhone Duo gets when opened.
PAD=$(device "iPad" || true)
if [ -n "$PAD" ]; then shoot "$PAD" pad today; else echo "No iPad Simulator here: the wide layout was not photographed."; fi
