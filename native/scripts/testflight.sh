#!/bin/bash
# Sends native Kairo to TestFlight in one command, from a Mac signed in to Xcode with the paid
# Apple Developer team. Gate 6: one command from a green main to TestFlight.
#
#   bash native/scripts/testflight.sh            archive and export to native/build/release. Nothing is uploaded.
#   bash native/scripts/testflight.sh --upload   the same, and upload it to App Store Connect
#
# Uploading is asked for by name; with no word it uploads nothing (`--dry-run` still means that).
#
# It refuses a Mac with uncommitted changes or one not at origin/main, and a revision GitHub has
# not verified: this exact commit must have passed the Linux checks, the Mac smoke tests, every UI
# test and the accessibility audit (check_ci_evidence.py; `gh workflow run native-nightly.yml`
# runs the last two by hand). Then it builds the Rust core, archives a Release build numbered by
# the commit count (so each upload is higher than the last), checks the privacy manifest inside it,
# and exports with Xcode's own App Store Connect upload. Before the first upload, App Store Connect
# needs an app record for com.maxiguillermo.kairo.native.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

say() { printf '\n== %s\n' "$1"; }
stop() { printf '\nSTOPPED: %s\n' "$1"; exit 1; }
# Runs xcodebuild into a log. It worked only when it exited 0 and said so, and said no failure: its words
# alone once passed a run that had ended with an error after them.
xcode() { # xcode LOG WORD arguments...
  local log=$1 word=$2 code=0; shift 2
  xcodebuild "$@" > "$log" 2>&1 || code=$?
  grep -E "error:|$word (SUCCEEDED|FAILED)|Upload succeeded|Uploaded" "$log" | head -20 || true
  [ "$code" = 0 ] || echo "xcodebuild exited $code."
  [ "$code" = 0 ] && grep -q "$word SUCCEEDED" "$log" && ! grep -q "$word FAILED" "$log"
}
# The whole command line is judged before anything is built: nothing, `--dry-run` or `--upload`,
# alone. `--upload --dry-run` once uploaded, because only the first word was read.
UPLOAD=0
case "$#:${1:-}" in
  0:|1:--dry-run) ;;
  1:--upload) UPLOAD=1 ;;
  *) stop "this takes one word at most, --upload or --dry-run, and was given $#: '$*'. Nothing was built or sent." ;;
esac
if [ "$UPLOAD" = 1 ]; then echo "Mode: archive, export and UPLOAD."; else echo "Mode: archive and export. Nothing is uploaded."; fi

say "Checking this Mac's copy"
[ -z "$(git status --porcelain --untracked-files=no)" ] || stop "there are uncommitted changes. Commit or put them away first, so what ships is what is on GitHub."
# A file GitHub does not have is built in all the same: the Xcode project takes every file it finds
# in the app's folders. What a build makes (the generated project, bindings and frameworks) is
# ignored by git, is made again below from this commit, and is not listed here.
LOOSE=$(git status --porcelain --untracked-files=all -- . | grep '^??' || true)
[ -z "$LOOSE" ] || stop "native/ holds files that are not in git and would be built in. Commit or remove them:
$LOOSE"
git fetch --quiet origin main || stop "GitHub could not be reached."
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || stop "this Mac is not at origin/main. Run: git pull --ff-only"
REVISION=$(git rev-parse --short HEAD)
BUILD=$(git rev-list --count HEAD)
echo "Revision $REVISION, build $BUILD."

say "Checking that GitHub verified this exact revision"
# A clean copy at origin/main says what would ship, not that it works. The answer is read from this
# commit's own check runs: another commit's green, a queued job and a skipped one do not count.
REPO=$(git remote get-url origin | sed -E 's#(\.git)?$##; s#.*[:/]([^/]+/[^/]+)$#\1#')
python3 scripts/check_ci_evidence.py release --fetch "$REPO" --sha "$(git rev-parse HEAD)" \
  || stop "this revision is not verified, so nothing was archived. The lines above name what is missing."

say "Building Kairo's core and the Xcode project"
KAIRO_QUIET=1 bash scripts/build.sh --project-only

OUT=build/release
rm -rf "$OUT"
mkdir -p "$OUT"
ARCHIVE="$OUT/Kairo.xcarchive"
LOG="$OUT/archive.log"

say "Archiving a Release build (several minutes)"
xcode "$LOG" ARCHIVE -project ios/Kairo.xcodeproj -scheme Kairo -configuration Release \
  -destination "generic/platform=iOS" -archivePath "$ARCHIVE" \
  -allowProvisioningUpdates CURRENT_PROJECT_VERSION="$BUILD" clean archive || stop "the archive failed. Full log: native/$LOG"
APP="$ARCHIVE/Products/Applications/Kairo.app"

say "The archived app is this commit, and has nothing made for Maxi's phone alone"
INSIDE=$(/usr/libexec/PlistBuddy -c "Print :KairoRevision" "$APP/Info.plist" 2>/dev/null || true)
[ "$INSIDE" = "$REVISION" ] || stop "the archived app says it is '$INSIDE', not $REVISION."
NUMBER=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$APP/Info.plist" 2>/dev/null || true)
[ "$NUMBER" = "$BUILD" ] || stop "the archived app's build number is '$NUMBER', not $BUILD."
# Prototype Mode is compiled out of this build. Its switch's words in the binary would mean it is not.
if grep -rqa "Prototype Mode" "$APP"; then stop "the archived app has Prototype Mode in it, which testers must not get."; fi
# Nor the look being worked on: its switch is compiled out with the other.
if grep -rqa "New Look" "$APP"; then stop "the archived app has the New Look switch in it, which testers must not get."; fi
echo "Revision $INSIDE, build $NUMBER, no Prototype Mode and no New Look."

say "The privacy manifest in the archived app covers what its binary calls"
python3 scripts/check_privacy_manifest.py "$APP" || stop "the privacy manifest needs work before this can ship."

TEAM=$(sed -n 's/^DEVELOPMENT_TEAM = //p' ios/Local.xcconfig)
[ -n "$TEAM" ] || stop "no signing team in native/ios/Local.xcconfig. Sign in to Xcode with the Apple Developer account."
DESTINATION=$([ "$UPLOAD" = 1 ] && echo upload || echo export)
cat > "$OUT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key><string>app-store-connect</string>
	<key>destination</key><string>$DESTINATION</string>
	<key>teamID</key><string>$TEAM</string>
	<key>signingStyle</key><string>automatic</string>
	<key>manageAppVersionAndBuildNumber</key><false/>
	<key>uploadSymbols</key><true/>
</dict>
</plist>
PLIST

if [ "$UPLOAD" = 1 ]; then
  say "Uploading build $BUILD to App Store Connect"
else
  say "Exporting build $BUILD (nothing is uploaded without --upload)"
fi
xcode "$OUT/export.log" EXPORT -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$OUT/ExportOptions.plist" \
  -exportPath "$OUT/export" -allowProvisioningUpdates || stop "the export failed. Full log: native/$OUT/export.log"

if [ "$UPLOAD" = 1 ]; then
  echo
  echo "DONE: build $BUILD ($REVISION) is uploaded. App Store Connect takes 5 to 30 minutes to process it,"
  echo "then it shows under TestFlight for your testers."
else
  echo
  echo "DONE: build $BUILD ($REVISION) is in native/$OUT/export. Nothing was uploaded."
  echo "To upload this revision: bash native/scripts/testflight.sh --upload"
fi
