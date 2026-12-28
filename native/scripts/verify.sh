#!/bin/bash
# Every check native Kairo has, in one command. CI's core job runs exactly this; on a Mac it also
# builds the app and runs every UI test (build.sh). A step that runs no tests fails, so a run can't
# pass by skipping its tests.
#
#   bash native/scripts/verify.sh          # any machine; adds the app and UI tests on a Mac
#   bash native/scripts/verify.sh --core   # the core and the checks only, also on a Mac
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"

# The fewest Rust tests a whole run may have. Raise it as tests are added; a drop below it means
# tests went missing, not that they pass.
CORE_TESTS_AT_LEAST=180

step() { printf '\n== %s\n' "$1"; }
fail() { printf '\nFAILED: %s\n' "$1"; exit 1; }
LOGS=$(mktemp -d)
trap 'rm -rf "$LOGS"' EXIT

step "Rust format"
cargo fmt --all -- --check || fail "cargo fmt (run: cd native && cargo fmt --all)"

step "Rust lint, warnings are errors"
cargo clippy --workspace --all-targets -- -D warnings || fail "cargo clippy"

step "Rust tests"
cargo test --workspace 2>&1 | tee "$LOGS/cargo.log" || fail "cargo test"
python3 scripts/check_test_log.py cargo "$LOGS/cargo.log" --at-least "$CORE_TESTS_AT_LEAST" || fail "the Rust test count"

step "The store on a disk with no room left"
code=0
bash scripts/full-disk.sh || code=$?
# 3 is "a small disk cannot be made here". On CI that is a failure, not a skip.
if [ "$code" = 3 ] && [ -z "${CI:-}" ]; then echo "(not a pass: CI runs it)"; elif [ "$code" != 0 ]; then fail "the store on a full disk"; fi

step "Clear All Data with every file operation failing in turn, one and two at a time"
if command -v strace > /dev/null; then
  (cd crates/kairo-ffi && cargo test --test failing_files -- --ignored --exact --nocapture whatever_file_operation_fails_clear_all_does_what_it_said) 2>&1 | tee "$LOGS/failing.log" || fail "a file operation that fails"
  grep -q "^test result: ok. 1 passed" "$LOGS/failing.log" || fail "the failing-files test did not run"
elif [ -n "${CI:-}" ]; then
  fail "strace is needed on CI"
else
  echo "NOT CHECKED: strace is not here (not a pass: CI runs it)"
fi

step "The test-run check catches planted logs"
python3 scripts/check_test_log.py --self-test

step "The check of what GitHub verified catches planted check runs"
python3 scripts/check_ci_evidence.py --self-test
# Prototype Mode is in Debug builds and the build phone.sh makes for Maxi's iPhone (KAIRO_OWNER).
# The build that goes to testers must not be made with it.
bash scripts/testflight-selftest.sh
if grep -q "KAIRO_OWNER" scripts/testflight.sh; then fail "testflight.sh builds with KAIRO_OWNER, which would give testers Prototype Mode"; fi
python3 scripts/check_tester_build.py --self-test || fail "check_tester_build.py misjudges a planted app"
grep -q "KAIRO_OWNER" scripts/phone.sh || fail "phone.sh no longer builds with KAIRO_OWNER, so Maxi's iPhone would lose Prototype Mode"

step "The tests a push runs on a Mac are tests that exist"
# build.sh's SMOKE list names tests by hand. A wrong name would show only on the Mac, a quarter of
# an hour in. The checker judges the list by its exit status (0 good, 1 a wrong list, 2 or 3 it
# could not judge), and nothing here reads its words: a pipe into grep under `pipefail` once made
# this step pass a name that is no test.
SMOKE_BLOCK=$(sed -n '/^SMOKE=(/,/^)/p' scripts/build.sh)
SMOKE=$(printf '%s\n' "$SMOKE_BLOCK" | grep -E '^ +[A-Za-z]+/test' | tr -d ' ' || true)
[ -n "$SMOKE" ] || fail "build.sh has no SMOKE list"
# Every line between SMOKE=( and ) is a name: a line this could not read is a failure, not a skip.
[ "$(printf '%s\n' "$SMOKE_BLOCK" | sed '1d;$d' | grep -c .)" = "$(printf '%s\n' "$SMOKE" | grep -c .)" ] \
  || fail "build.sh's SMOKE list has a line that is not Suite/test"
ASKED=()
for name in $SMOKE; do ASKED+=(--only-test "$name"); done
code=0
python3 scripts/check_test_log.py names ios/KairoUITests "${ASKED[@]}" || code=$?
[ "$code" = 0 ] || fail "build.sh's SMOKE list is not a list of declared tests (the checker exited $code)"
# The check on a list that is wrong, each time this runs: it must say 1, not pass and not break.
code=0
python3 scripts/check_test_log.py names ios/KairoUITests "${ASKED[@]}" --only-test DayTests/testThatIsNotThere > /dev/null || code=$?
[ "$code" = 1 ] || fail "the smoke-list check did not refuse a test that does not exist (it exited $code)"
python3 scripts/check_launch_line.py --self-test

step "The privacy manifest check catches planted manifests"
python3 scripts/check_privacy_manifest.py --self-test

step "The mood colors can be told apart, and the check catches planted palettes"
python3 scripts/check_palette.py --self-test
python3 scripts/check_palette.py

step "Every entitlement is one the phone build's signing profile can carry"
python3 scripts/check_entitlements.py --self-test
python3 scripts/check_entitlements.py

step "The phone update script, with stand-ins for Xcode and the phone"
bash scripts/phone-selftest.sh

step "The Swift API still generates"
cargo build -q -p kairo-ffi
LIBRARY=target/debug/libkairo_ffi.so
[ "$(uname)" = "Darwin" ] && LIBRARY=target/debug/libkairo_ffi.dylib
cargo run -q -p uniffi-bindgen -- generate --library "$LIBRARY" --language swift --out-dir "$LOGS/bindings"
grep -q "open func yearMap" "$LOGS/bindings/kairo_ffi.swift" || fail "the Swift bindings lost yearMap"

if [ "$(uname)" = "Darwin" ] && [ "${1:-}" != "--core" ]; then
  step "The app, built and driven by every UI test"
  bash scripts/build.sh
fi

printf '\nVERIFIED.\n'
