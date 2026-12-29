#!/bin/bash
# Builds native Kairo: the Rust core for iPhone and Simulator, its Swift bindings, the Xcode project,
# and the app for the Simulator. The method is Media Vault's scripts/ios/build.sh.
#
#   bash native/scripts/build.sh            # build, then run the UI tests in an iPhone Simulator
#   bash native/scripts/build.sh --no-sim         # build for the Simulator, no tests
#   bash native/scripts/build.sh --project-only   # the core and the Xcode project only (what phone.sh needs)
#
# Needs a Mac with Xcode, Rust (rustup) and Homebrew. The first run adds the iPhone targets for
# Rust and installs xcodegen.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
# The C code inside the core (SQLite) is compiled for the same iOS the app targets.
export IPHONEOS_DEPLOYMENT_TARGET=17.0

step() { printf '\n== %s\n' "$1"; }
pass() { printf 'PASS: %s\n' "$1"; }
fail() { printf '\nFAILED: %s\n' "$1"; exit 1; }
# phone.sh sets KAIRO_QUIET: one line for the whole core build, as Media Vault's phone script reads.
# The compilers' own output goes to a log, and its last lines are shown only if a step fails.
QUIET="${KAIRO_QUIET:-}"
if [ -n "$QUIET" ]; then
  step() { :; }
  pass() { :; }
fi

# Kairo's own Swift compiles without a warning. The bindings uniffi-bindgen writes (Generated/)
# are not ours to change, so they are left out.
no_warnings() {
  local found
  found=$(grep -E '\.swift:[0-9]+:[0-9]+: warning:' "$1" | grep -v '/Generated/' | sort -u || true)
  if [ -n "$found" ]; then
    printf '%s\n' "$found" | head -40
    fail "$(printf '%s\n' "$found" | wc -l | tr -d ' ') compiler warnings in $2, see native/$1"
  fi
  pass "no compiler warnings in $2"
}

[ "$(uname)" = "Darwin" ] || fail "this needs a Mac with Xcode"
command -v cargo >/dev/null || fail "Rust is not installed. Get it from https://rustup.rs, then run this again."
REVISION=$(git rev-parse --short HEAD 2>/dev/null || echo dev)
OUT="build/reports/$REVISION"
mkdir -p "$OUT"
CORE_LOG="$OUT/core-build.log"
: > "$CORE_LOG"
# run <what failed> <command...>: the command, with its output kept out of the way when quiet.
run() {
  local what="$1"
  shift
  if [ -n "$QUIET" ]; then
    "$@" >> "$CORE_LOG" 2>&1 || { tail -30 "$CORE_LOG"; fail "$what. Full log: native/$CORE_LOG"; }
  else
    "$@" || fail "$what"
  fi
}

step "Tools"
rustup target add aarch64-apple-ios aarch64-apple-ios-sim >/dev/null 2>&1 \
  || fail "rustup could not add the iPhone targets"
command -v xcodegen >/dev/null || brew install xcodegen
# Which Xcode and SDK built this, for the record: the iPhone Duo's behaviors need the iOS 27.1 SDK.
echo "$(xcodebuild -version | tr '\n' ' '), iOS SDK $(xcrun --sdk iphoneos --show-sdk-version 2>/dev/null || echo unknown)" >> "$CORE_LOG"
[ -n "$QUIET" ] || tail -1 "$CORE_LOG"
pass "Rust targets for iPhone and Simulator, xcodegen $(xcodegen --version 2>/dev/null | head -1)"

# A phone update skips the core's tests: CI runs them on every revision, and an update should be quick.
if [ -z "$QUIET" ]; then
  step "The core's own tests"
  TESTS=$(cargo test --workspace --quiet 2>&1) || { printf '%s\n' "$TESTS" | tail -40; fail "cargo test"; }
  # The last lines cargo prints are the documentation tests, which are none, so the totals are added
  # up here. A run that ran nothing is not a pass.
  RAN=$(printf '%s\n' "$TESTS" | awk '/^test result: ok/ { n += $4 } END { print n + 0 }')
  [ "$RAN" -gt 0 ] || fail "cargo test ran no tests"
  pass "cargo test, $RAN tests"
fi

step "Rust core for iPhone and Simulator"
for target in aarch64-apple-ios aarch64-apple-ios-sim; do
  run "the Rust core did not build for $target" \
    cargo rustc --release -p kairo-ffi --lib --target "$target" --crate-type staticlib
done
pass "kairo-ffi for aarch64-apple-ios and aarch64-apple-ios-sim"

step "Swift bindings"
rm -rf ios/Generated
run "the Rust core did not build for this Mac" cargo build --release -p kairo-ffi
run "the Swift bindings were not generated" cargo run --release -q -p uniffi-bindgen -- generate \
  --library target/release/libkairo_ffi.dylib --language swift --out-dir ios/Generated
pass "Swift bindings, $(wc -l < ios/Generated/kairo_ffi.swift | tr -d ' ') lines"

step "XCFramework"
rm -rf ios/Frameworks/KairoFFI.xcframework
mkdir -p ios/Frameworks
run "the XCFramework was not made" xcodebuild -create-xcframework \
  -library target/aarch64-apple-ios/release/libkairo_ffi.a \
  -library target/aarch64-apple-ios-sim/release/libkairo_ffi.a \
  -output ios/Frameworks/KairoFFI.xcframework
pass "KairoFFI.xcframework"

step "Signing"
# The team inside the Apple Development certificate Xcode made when the Apple ID was added.
TEAM=$(security find-certificate -c "Apple Development" -p 2>/dev/null \
  | openssl x509 -noout -subject 2>/dev/null | sed -n 's/.*OU *= *\([A-Z0-9]\{10\}\).*/\1/p' | head -1 || true)
printf 'DEVELOPMENT_TEAM = %s\nKAIRO_REVISION = %s\n' "$TEAM" "$REVISION" > ios/Local.xcconfig
pass "signing team: ${TEAM:-none (fine for the Simulator)}"

step "Xcode project"
(cd ios && xcodegen generate --quiet)
pass "ios/Kairo.xcodeproj generated from ios/project.yml"

if [ "${1:-}" = "--project-only" ]; then
  [ -z "$QUIET" ] || echo "Core and Xcode project ready ($REVISION)."
  exit 0
fi

step "Build for the Simulator"
LOG="$OUT/xcodebuild-simulator.log"
xcodebuild -project ios/Kairo.xcodeproj -scheme Kairo -configuration Debug \
  -destination "generic/platform=iOS Simulator" -derivedDataPath build/ios \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO build > "$LOG" 2>&1 || true
grep -E "error:|BUILD (SUCCEEDED|FAILED)" "$LOG" | head -40 || true
grep -q "BUILD SUCCEEDED" "$LOG" || fail "Simulator build, see native/$LOG"
pass "Simulator build"
# From the iOS 27.1 SDK on, the app asks iOS where the fold is (Duo.swift). Whether this build does.
SDK_NOW=$(xcrun --sdk iphonesimulator --show-sdk-version 2>/dev/null || echo 0)
if [ "$(printf '27.1\n%s\n' "$SDK_NOW" | sort -V | head -1)" = 27.1 ]; then
  grep -q -- "-D KAIRO_FOLD" "$LOG" || fail "built with the iOS $SDK_NOW SDK and does not ask iOS about the fold: add that SDK in ios/project.yml"
  pass "this build asks iOS about the fold (SDK $SDK_NOW)"
fi
no_warnings "$LOG" "the app"

step "The privacy manifest in the app covers what its binary calls"
python3 scripts/check_privacy_manifest.py "build/ios/Build/Products/Debug-iphonesimulator/Kairo.app" \
  || fail "privacy manifest (native/ios/Kairo/PrivacyInfo.xcprivacy)"

if [ "${1:-}" = "--no-sim" ]; then
  exit 0
fi

# simulator <prefix> [not prefix]: the newest available one whose name starts with the prefix.
simulator() {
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
# The newest iPhone that is not an iPhone Duo: a Duo Simulator cannot be driven by a test
# (Media Vault's DECISIONS, R34).
DEVICE=$(simulator "iPhone" "iPhone Duo")
[ -n "$DEVICE" ] || fail "no iPhone Simulator is installed"

# Starts a Simulator and opens the app in it once, before any test. The first test on a Simulator
# that has just started has met a Mac still busy starting it: Xcode gave up opening the app (run
# 52047588432) and swipes went unanswered (run 51897128964). Not a second try at a test: an app that
# does not open here fails the run. It is removed again, so the tests meet a phone without it.
warm() {
  xcrun simctl boot "$1" 2>/dev/null || true
  xcrun simctl bootstatus "$1" -b > /dev/null || fail "the Simulator $1 did not start"
  xcrun simctl install "$1" "build/ios/Build/Products/Debug-iphonesimulator/Kairo.app" || fail "the app could not be installed in the Simulator"
  xcrun simctl launch "$1" com.maxiguillermo.kairo.native > /dev/null || fail "the app did not open in the Simulator"
  sleep 10
  xcrun simctl terminate "$1" com.maxiguillermo.kairo.native \
    || fail "the app was not running ten seconds after it opened in the Simulator"
  xcrun simctl uninstall "$1" com.maxiguillermo.kairo.native
}

# KAIRO_TESTS says which UI tests this run is for: `all` (the default, as on a Mac by hand),
# `smoke` (the few a push must not break: a mood and a note kept, the year on the screen, Clear All
# Data, and the calendar under a finger), `screens` (every suite but the accessibility audit, and
# the wide layout on an iPad) or `audit` (the accessibility audit alone). CI runs `smoke` on every
# push (native.yml) and the two full halves each night (native-nightly.yml).
SMOKE=(
  CalendarTouchTests/testTheYearScrollsAndStillDoesAfterAPressAndDrag
  CalendarTouchTests/testASwipeTurnsTheYear
  CalendarTouchTests/testASwipeTurnsTheMonthAndTheWeek
  DayTests/testAMoodAndANoteAreKeptAndShownAgainAfterTheAppCloses
  DayTests/testTheWholeYearIsOnTheScreenWhenYearOpens
  DayTests/testClearAllDataRemovesTheDayAfterAsking
)
TESTS="${KAIRO_TESTS:-all}"
case "$TESTS" in
  all) PICK=(-skip-testing:KairoUITests/FluidityTests -skip-testing:KairoUITests/FoldTests)
       RAN=(--skip-suite FluidityTests --skip-suite FoldTests) ;;
  screens) PICK=(-skip-testing:KairoUITests/FluidityTests -skip-testing:KairoUITests/AccessibilityTests -skip-testing:KairoUITests/FoldTests)
           RAN=(--skip-suite FluidityTests --skip-suite AccessibilityTests --skip-suite FoldTests) ;;
  audit) PICK=(-only-testing:KairoUITests/AccessibilityTests); RAN=(--only-suite AccessibilityTests) ;;
  smoke) PICK=(); RAN=()
         for name in "${SMOKE[@]}"; do PICK+=("-only-testing:KairoUITests/$name"); RAN+=(--only-test "$name"); done ;;
  *) fail "KAIRO_TESTS is all, smoke, screens or audit, not $TESTS" ;;
esac

# What the calendar was given by the touch tests (`Ear` in TouchReader.swift), when one of them failed.
heard() {
  echo "== every touch the calendar heard"
  xcrun simctl spawn "$1" log show --last 60m --style compact --predicate 'eventMessage CONTAINS "HEARD"' 2>/dev/null \
    | sed -n -E 's/^([^ ]+ [^ ]+).*(HEARD.*)/\1 \2/p' | awk -f scripts/heard.awk || true
}

if [ "$TESTS" != audit ] && [ "$TESTS" != smoke ]; then
step "The calendar under a finger, in the wide layout"
# An iPad stands in for the opened Duo: the same two halves, and a test can drive it. The iPhone
# runs the same tests with all the others below.
PAD=$(simulator "iPad")
if [ -n "$PAD" ]; then
  warm "$PAD"
  LOG="$OUT/xcodebuild-uitests-wide.log"
  xcodebuild -project ios/Kairo.xcodeproj -scheme Kairo -configuration Debug \
    -destination "id=$PAD" -derivedDataPath build/ios \
    ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO \
    -only-testing:KairoUITests/CalendarTouchTests -only-testing:KairoUITests/FoldTests test > "$LOG" 2>&1 && CODE=0 || CODE=$?
  grep -E "error:|Test Case .*(passed|failed)|\*\* TEST (SUCCEEDED|FAILED)" "$LOG" | cut -c1-400 | head -40 || true
  grep -q "TEST SUCCEEDED" "$LOG" || heard "$PAD"
  xcrun simctl shutdown "$PAD" 2>/dev/null || true
  if ! grep -q "TEST SUCCEEDED" "$LOG"; then
    sed -n -E '/^SHOT-BEGIN (fold|fail)-/,/^SHOT-END/p' "$LOG" || true
  fi
  grep -q "TEST SUCCEEDED" "$LOG" || fail "UI tests in the wide layout, see native/$LOG"
  # The same check the iPhone run gets: each calendar test by name, once started and passed. A
  # count of "passed" lines let one test passing three times stand for three tests.
  [ "$CODE" = 0 ] || fail "xcodebuild exited $CODE in the wide layout, see native/$LOG"
  python3 scripts/check_test_log.py xcode "$LOG" ios/KairoUITests --only-suite CalendarTouchTests --only-suite FoldTests \
    || fail "UI tests in the wide layout, see native/$LOG"
  sed -n -E '/^SHOT-BEGIN fold-/,/^SHOT-END/p' "$LOG" || true
  pass "the calendar scrolls and turns in the wide layout, in both looks, and a fold keeps the place and the words"
elif [ -n "${CI:-}" ]; then
  # On GitHub the wide layout is part of what this run says it verified.
  fail "this runner has no iPad Simulator, so the wide layout was not driven"
else
  echo "NOT DRIVEN: no iPad Simulator here, so the wide layout was not tested"
fi
fi

step "UI tests in an iPhone Simulator"
warm "$DEVICE"
LOG="$OUT/xcodebuild-uitests.log"
xcodebuild -project ios/Kairo.xcodeproj -scheme Kairo -configuration Debug \
  -destination "id=$DEVICE" -derivedDataPath build/ios \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO \
  "${PICK[@]}" test > "$LOG" 2>&1 && CODE=0 || CODE=$?
grep -E "error:|Test Case .*(passed|failed)|\*\* TEST (SUCCEEDED|FAILED)" "$LOG" | cut -c1-400 | head -90 || true
# Everything Apple's accessibility audit found, screen by screen (AccessibilityTests).
grep -E "^AUDIT FOUND" "$LOG" | sort | uniq -c | cut -c1-260 | head -400 || true
grep -E "^AUDIT allowed" "$LOG" | cut -d'|' -f1-3 | sort | uniq -c | cut -c1-200 | head -200 || true
# How many texts each screen had measured at the largest size, so a screen that measured none shows.
grep -E "^AUDIT measured" "$LOG" | sort | cut -c1-200 | head -60 || true
# How many evenings iOS held when a reminder test gave up.
grep -E "^EVENING held" "$LOG" | cut -c1-200 | head -5 || true
# A tap in the audit that did not take and was made again. None is the usual.
grep -E "^AUDIT retap" "$LOG" | cut -c1-200 | head -20 || true
# A first swipe the calendar did not answer (that test fails), and a tap that left a field without
# the keyboard and was made again. None is the usual.
grep -hE "^TOUCH again" "$OUT/xcodebuild-uitests.log" "$OUT/xcodebuild-uitests-wide.log" 2>/dev/null | cut -c1-200 | head -20 || true
# Each of those is a touch that did not do its work the first time, counted so the number can be
# watched from run to run. What caused one is not known from the count. A test that fails is never
# run again.
AGAIN=$(cat "$OUT"/xcodebuild-uitests*.log 2>/dev/null | grep -cE "^(TOUCH again|AUDIT retap)" || true)
echo "FLAKY: ${AGAIN:-0} taps or swipes did not work the first time in this run"
# The screens those are on, and any the tests lost their way on.
sed -n -E '/^SHOT-BEGIN (audit|fail)-/,/^SHOT-END/p' "$LOG" || true
if ! grep -q "TEST SUCCEEDED" "$LOG"; then
  heard "$DEVICE"
  # Each failed test, step by step, with what was on the screen when it gave up.
  awk '/^Test Case .* started\.$/ { block = "" }
       { block = block $0 "\n" }
       /^Test Case .* failed \(/ { printf "%s", block }' "$LOG" | grep -E "^Test Case|^ *t = |SCREEN: |error:" | cut -c1-240 | head -300
  fail "UI tests, see native/$LOG"
fi
[ "$CODE" = 0 ] || fail "xcodebuild exited $CODE, see native/$LOG"
# "TEST SUCCEEDED" also comes from a run that ran nothing. Every declared test must have run; only
# the filmed drag, which needs the screen recorder, may skip.
python3 scripts/check_test_log.py xcode "$LOG" ios/KairoUITests \
  "${RAN[@]}" --may-skip testRecordedDragAcrossTheYear || fail "UI tests, see native/$LOG"
no_warnings "$LOG" "the UI tests"
pass "UI tests"

step "A launch writes the launch log"
BUNDLE=com.maxiguillermo.kairo.native
xcrun simctl boot "$DEVICE" 2>/dev/null || true
xcrun simctl bootstatus "$DEVICE" -b > /dev/null
xcrun simctl install "$DEVICE" "build/ios/Build/Products/Debug-iphonesimulator/Kairo.app"
DATA=$(xcrun simctl get_app_container "$DEVICE" "$BUNDLE" data)
rm -f "$DATA/Documents/launch-log.jsonl"
xcrun simctl launch "$DEVICE" "$BUNDLE" -KairoDemo YES > /dev/null
for _ in $(seq 30); do
  [ -s "$DATA/Documents/launch-log.jsonl" ] && break
  sleep 1
done
[ -s "$DATA/Documents/launch-log.jsonl" ] || fail "the app never wrote its launch log"
sleep 2
xcrun simctl io "$DEVICE" screenshot "$OUT/today-demo.png" > /dev/null
cp "$DATA/Documents/launch-log.jsonl" "$OUT/launch-log.jsonl"
pass "launched to its first screen: $(tail -1 "$OUT/launch-log.jsonl")"
# One read of everything before Today is usable: two held it back (measure-launch.sh, run 51174573319).
python3 scripts/check_launch_line.py "$(tail -1 "$OUT/launch-log.jsonl")" || fail "the launch read more than it needed before Today was usable"
pass "one read of everything before Today was usable"

printf '\nALL PASSED. Reports: native/%s\n' "$OUT"
