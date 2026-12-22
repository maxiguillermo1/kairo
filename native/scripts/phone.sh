#!/bin/bash
# Updates Kairo on the iPhone that Xcode can see (plugged in, or paired over Wi-Fi), and opens it.
# One command, from any folder, the way Media Vault's scripts/ios/phone.sh works:
#
#   bash ~/Developer/kairo/scripts/ios/phone.sh
#
# It gets the newest Kairo from GitHub, builds the Rust core and the Xcode project, waits up to
# 10 minutes for a phone, builds a signed Release app, installs it beside the React Native Kairo
# (it has its own app id and its own data, which an update keeps), opens it, and prints how long
# the first screen took.
#
#   --no-pull   build what is on this Mac, without asking GitHub for anything newer
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

APP_ID=com.maxiguillermo.kairo.native
PROJECT=ios/Kairo.xcodeproj
LOG=build/ios/xcodebuild-phone.log

say() { printf '\n== %s\n' "$1"; }
stop() { printf '\nSTOPPED: %s\n' "$1"; exit 1; }

mkdir -p build/ios
WAS=$(git rev-parse --short HEAD)
BRANCH=$(git rev-parse --abbrev-ref HEAD)
if [ "${1:-}" = "--updated" ]; then
  : # This is the new copy of the script, started by the old one just after it updated.
elif [ "${1:-}" = "--no-pull" ]; then
  say "Getting the newest Kairo"
  echo "Building what is on this Mac ($WAS)."
elif [ "$BRANCH" != "main" ]; then
  say "Getting the newest Kairo"
  echo "This Mac is on the branch $BRANCH, not main. Building what is here ($WAS)."
elif [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  say "Getting the newest Kairo"
  echo "This Mac has changes that are not committed. Building what is here ($WAS), without getting anything newer."
elif say "Getting the newest Kairo" && git pull --ff-only --quiet origin main > build/ios/git-pull.log 2>&1; then
  NOW=$(git rev-parse --short HEAD)
  if [ "$NOW" = "$WAS" ]; then
    echo "Already the newest ($NOW)."
  else
    echo "Updated $WAS to $NOW: $(git log -1 --format=%s)"
    # The update may have changed this script. Start again from the new copy.
    exec bash "$0" --updated
  fi
else
  echo "GitHub could not be reached, or this Mac's copy has gone its own way (native/build/ios/git-pull.log)."
  echo "Building what is here ($WAS)."
fi

# A real phone's line reads "{ platform:iOS, arch:arm64e, id:<id>, name:<name> }". The "Any iOS
# Device" line has a placeholder id and is left out, as are Simulators and the Mac.
phone_id() {
  xcodebuild -project "$PROJECT" -scheme Kairo -showdestinations 2>/dev/null \
    | grep "platform:iOS," | grep -v "placeholder" \
    | sed -n 's/.*id:\([^,}]*\),.*/\1/p' | tr -d ' ' | head -1
}

say "Building Kairo's core (a minute or two after an update)"
KAIRO_QUIET=1 bash scripts/build.sh --project-only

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

say "Building and signing for the iPhone (a few minutes the first time)"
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
# The result is kept for the record and shown only if it needs work. It does not stop a build
# going onto your own phone.
OUT="build/reports/phone"
mkdir -p "$OUT"
STAMP=$(date +%Y%m%d-%H%M%S)
python3 scripts/check_privacy_manifest.py "$APP" > "$OUT/privacy-$STAMP.txt" 2>&1 \
  || echo "NOTE: the privacy manifest needs work before an App Store upload. See native/$OUT/privacy-$STAMP.txt"

say "Installing on the iPhone"
xcrun devicectl device install app --device "$ID" "$APP" \
  || stop "install failed. Unlock the phone, check Developer Mode is on, and run this again."

say "Opening Kairo on the iPhone"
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
printf '\nDONE: Kairo is on the iPhone and open, at %s. Your days are kept across updates.\n' "$(git rev-parse --short HEAD)"
if [ -s "$PHONE_LOG" ]; then
  MS=$(tail -1 "$PHONE_LOG" | sed -n 's/.*"sinceProcessStartMs":\([0-9]*\).*/\1/p')
  echo "First screen ${MS:-?} ms after iOS started the app (measured on the phone)."
  USABLE=$(tail -1 "$PHONE_LOG" | sed -n 's/.*"usableMs":\([0-9]*\).*/\1/p')
  [ -n "$USABLE" ] && echo "Today usable, its day read and drawn, ${USABLE} ms after iOS started the app (measured on the phone; gate 3 asks for 1,000 or less)."
else
  echo "No launch time came back. Unlock the phone; the next run copies it."
fi
