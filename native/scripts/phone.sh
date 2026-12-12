#!/bin/bash
# Puts native Kairo on the iPhone that Xcode can see (plugged in, or paired over Wi-Fi) and opens it.
# The method is Media Vault's scripts/ios/phone.sh, which ran on the iPhone Duo on 2026-12-11.
#
#   bash native/scripts/phone.sh        (or: npm run phone:native)
#
# It builds the Rust core and the Xcode project first, waits up to 10 minutes for a phone, builds a
# signed Release app, installs it beside the React Native Kairo (it has its own app id, and its own
# data), opens it, and prints how long the first screen took.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

APP_ID=com.maxiguillermo.kairo.native
PROJECT=ios/Kairo.xcodeproj
LOG=build/ios/xcodebuild-phone.log

say() { printf '\n== %s\n' "$1"; }
stop() { printf '\nSTOPPED: %s\n' "$1"; exit 1; }

bash scripts/build.sh --project-only

# A real phone's line reads "{ platform:iOS, arch:arm64e, id:<id>, name:<name> }". The "Any iOS
# Device" line has a placeholder id and is left out, as are Simulators and the Mac.
phone_id() {
  xcodebuild -project "$PROJECT" -scheme Kairo -showdestinations 2>/dev/null \
    | grep "platform:iOS," | grep -v "placeholder" \
    | sed -n 's/.*id:\([^,}]*\),.*/\1/p' | tr -d ' ' | head -1
}

say "Looking for the iPhone"
ID=""
for _ in $(seq 1 60); do
  ID=$(phone_id || true)
  [ -n "$ID" ] && break
  echo "No iPhone yet. Plug it in and unlock it (tap Trust if asked), or pair it over Wi-Fi."
  sleep 10
done
[ -n "$ID" ] || stop "Xcode sees no iPhone after 10 minutes."
echo "Found iPhone $ID"

say "Building and signing for the iPhone"
mkdir -p build/ios
xcodebuild -project "$PROJECT" -scheme Kairo -configuration Release \
  -destination "id=$ID" -derivedDataPath build/ios \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  ARCHS=arm64 build > "$LOG" 2>&1 || true
grep -E "error:|BUILD (SUCCEEDED|FAILED)" "$LOG" | head -20 || true
if ! grep -q "BUILD SUCCEEDED" "$LOG"; then
  if grep -qi "developer mode" "$LOG"; then
    stop "turn on Developer Mode on the phone (Settings, Privacy & Security, Developer Mode), then run this again."
  fi
  stop "the build failed. Full log: native/$LOG"
fi
APP="build/ios/Build/Products/Release-iphoneos/Kairo.app"
[ -d "$APP" ] || stop "the build made no app at native/$APP"

# Gate 4 on the build that ships: the manifest inside the Release app covers what its binary calls.
# A gap is reported and kept for the record. It does not stop a build going onto your own phone.
OUT="build/reports/phone"
mkdir -p "$OUT"
STAMP=$(date +%Y%m%d-%H%M%S)
say "The privacy manifest in the Release app"
python3 scripts/check_privacy_manifest.py "$APP" 2>&1 | tee "$OUT/privacy-$STAMP.txt" \
  || echo "NOTE: the privacy manifest needs work before an App Store upload. Kept in native/$OUT/privacy-$STAMP.txt"

say "Installing on the iPhone"
xcrun devicectl device install app --device "$ID" "$APP" \
  || stop "install failed. Unlock the phone, check Developer Mode is on, and run this again."

say "Opening Kairo Native"
xcrun devicectl device process launch --terminate-existing --device "$ID" "$APP_ID" \
  || stop "installed, but it did not open. Unlock the phone and tap Kairo Native."

# The app writes one line when its first screen appears, with the time since iOS started it.
PHONE_LOG="$OUT/launch-log-$STAMP.jsonl"
for _ in $(seq 10); do
  sleep 2
  if xcrun devicectl device copy from --device "$ID" --domain-type appDataContainer \
    --domain-identifier "$APP_ID" --source Documents/launch-log.jsonl --destination "$PHONE_LOG" \
    > build/ios/devicectl-copy.log 2>&1 && [ -s "$PHONE_LOG" ]; then
    break
  fi
done
printf '\nDONE: Kairo Native is on the iPhone and open.\n'
if [ -s "$PHONE_LOG" ]; then
  MS=$(tail -1 "$PHONE_LOG" | sed -n 's/.*"sinceProcessStartMs":\([0-9]*\).*/\1/p')
  echo "First screen ${MS:-?} ms after iOS started the app (measured on the phone). Log: native/$PHONE_LOG"
else
  echo "No launch time came back. Unlock the phone; the next run copies it."
fi
