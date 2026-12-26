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

step "The test-run check catches planted logs"
python3 scripts/check_test_log.py --self-test

step "The tests a push runs on a Mac are tests that exist"
# build.sh's SMOKE list names tests by hand. A wrong name would show only on the Mac, a quarter of
# an hour in: an empty log against the real sources fails here for a name that is not declared.
SMOKE=$(sed -n '/^SMOKE=(/,/^)/p' scripts/build.sh | grep -E '^ +[A-Za-z]+/test' | tr -d ' ')
[ -n "$SMOKE" ] || fail "build.sh has no SMOKE list"
: > "$LOGS/empty.log"
ASKED=()
for name in $SMOKE; do ASKED+=(--only-test "$name"); done
if python3 scripts/check_test_log.py xcode "$LOGS/empty.log" ios/KairoUITests "${ASKED[@]}" 2>&1 | grep -q "not declared"; then
  fail "build.sh's SMOKE list names a test that is not declared"
fi
echo "PASS: the $(printf '%s\n' $SMOKE | wc -l | tr -d ' ') tests a push runs are declared"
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
