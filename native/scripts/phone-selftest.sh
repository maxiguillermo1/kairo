#!/bin/bash
# Proves native/scripts/phone.sh on any machine, with stand-ins for Xcode, cargo and the phone.
# It runs the script the way Maxi does (one command, from another folder) through each thing that
# can be true of his Mac: already newest, one update behind, uncommitted changes, another branch,
# GitHub out of reach, and a core that does not compile. CI runs it (.github/workflows/native.yml).
#
#   bash native/scripts/phone-selftest.sh
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
BIN="$WORK/home/.cargo/bin"
mkdir -p "$BIN"

stand_in() { cat > "$BIN/$1"; chmod +x "$BIN/$1"; }
stand_in uname <<'SH'
#!/bin/bash
echo Darwin
SH
stand_in rustup <<'SH'
#!/bin/bash
exit 0
SH
stand_in security <<'SH'
#!/bin/bash
exit 1
SH
stand_in xcodegen <<'SH'
#!/bin/bash
if [ "${1:-}" = "--version" ]; then echo "Version: 2.49.0"; exit 0; fi
mkdir -p Kairo.xcodeproj
SH
stand_in cargo <<'SH'
#!/bin/bash
echo "   Compiling noise for $*" >&2
case "$*" in *uniffi-bindgen*) mkdir -p ios/Generated; printf 'a\nb\n' > ios/Generated/kairo_ffi.swift ;; esac
[ -z "${FAKE_CARGO_FAILS:-}" ] || { echo "error[E0001]: planted failure" >&2; exit 101; }
SH
stand_in xcodebuild <<'SH'
#!/bin/bash
case "$*" in
  *-version*) printf 'Xcode 27.2\nBuild version 27C100\n' ;;
  *-create-xcframework*) mkdir -p ios/Frameworks/KairoFFI.xcframework; echo "xcframework successfully written out" ;;
  *-showdestinations*)
    echo "	{ platform:iOS, arch:arm64e, id:00008160-0012116A02900036, name:An iPhone }"
    echo "	{ platform:iOS, id:dvtdevice-DVTiPhonePlaceholder-iphoneos:placeholder, name:Any iOS Device }" ;;
  *build*) mkdir -p build/ios/Build/Products/Release-iphoneos/Kairo.app; echo "** BUILD SUCCEEDED **" ;;
esac
SH
stand_in xcrun <<'SH'
#!/bin/bash
case "$*" in
  *show-sdk-version*) echo 27.2 ;;
  *"device install app"*) echo "App installed:" ;;
  *"process launch"*) echo "Launched application with com.maxiguillermo.kairo.native bundle identifier." ;;
  *"copy from"*)
    dest=""
    while [ $# -gt 0 ]; do [ "$1" = "--destination" ] && dest="$2"; shift; done
    if [ -n "${FAKE_LAUNCH_LINES:-}" ]; then
      rev=$(git rev-parse --short HEAD)
      : > "$dest"
      echo '{"v":2,"revision":"older","sinceProcessStartMs":1,"usableMs":9999,"refreshes":1}' >> "$dest"
      for ms in 500 900 600 800 700; do
        echo "{\"v\":2,\"revision\":\"$rev\",\"sinceProcessStartMs\":200,\"usableMs\":$ms,\"refreshes\":1}" >> "$dest"
      done
    else
      echo '{"v":1,"app":"native","sinceProcessStartMs":112}' > "$dest"
    fi ;;
esac
SH

# "GitHub" is a copy of this repo, and "the Mac" is a clone of that.
export HOME="$WORK/home"
git config --global user.name "Self Test"
git config --global user.email "selftest@example.invalid"
git config --global init.defaultBranch main
git config --global advice.detachedHead false
git clone -q "$REPO" "$WORK/github"
# The working tree under test, uncommitted edits included, is what "GitHub" holds.
(cd "$REPO" && tar cf - --exclude=.git --exclude=node_modules --exclude=target --exclude=build scripts/ios native/scripts) | (cd "$WORK/github" && tar xf -)
(cd "$WORK/github" && git checkout -q -B main && git add -A && git commit -q --allow-empty -m "The Kairo under test")
git clone -q "$WORK/github" "$WORK/mac"
MAC="$WORK/mac"

failed=0
# expect <name> <text the output must hold> [text it must not hold]
expect() {
  if ! grep -qF -- "$2" "$WORK/out"; then echo "FAILED: $1: no line says: $2"; sed 's/^/    /' "$WORK/out"; failed=1; return; fi
  if [ -n "${3:-}" ] && grep -qF -- "$3" "$WORK/out"; then echo "FAILED: $1: a line says: $3"; sed 's/^/    /' "$WORK/out"; failed=1; return; fi
  echo "PASS: $1"
}
# The one command, from another folder, as Media Vault's is run.
phone() { (cd / && bash "$MAC/scripts/ios/phone.sh" "$@") > "$WORK/out" 2>&1 || true; }

phone
expect "already newest: says so" "Already the newest"
expect "already newest: ends on the phone, with the launch time" "First screen 112 ms"
expect "the compilers' own lines stay out of the way" "DONE: Kairo is on the iPhone" "Compiling"

(cd "$WORK/github" && git commit -q --allow-empty -m "A newer Kairo")
phone
expect "one update behind: gets it and says what it is" ": A newer Kairo"
expect "one update behind: carries on to the phone" "DONE: Kairo is on the iPhone"
[ "$(git -C "$MAC" rev-parse HEAD)" = "$(git -C "$WORK/github" rev-parse HEAD)" ] && echo "PASS: the Mac is at GitHub's revision" || { echo "FAILED: the Mac did not move to GitHub's revision"; failed=1; }

echo "# a change" >> "$MAC/CLAUDE.md"
(cd "$WORK/github" && git commit -q --allow-empty -m "Newer still")
phone
expect "uncommitted changes: builds what is here and does not pull" "changes that are not committed" "Newer still"
git -C "$MAC" checkout -q CLAUDE.md

git -C "$MAC" checkout -q -b try
phone
expect "another branch: builds what is here" "not main"
git -C "$MAC" checkout -q main

FAKE_LAUNCH_LINES=1 phone --no-pull
expect "five launches: the gate's median from this build's own lines" "Today usable median 700 ms of 5 launches (range 500 to 900)"
expect "five launches: says whether it passes" "It passes the 1,000 ms target here"

# The Mac's main and GitHub's both move on: the pull cannot fast-forward.
(cd "$MAC" && git commit -q --allow-empty -m "Only on the Mac")
(cd "$WORK/github" && git commit -q --allow-empty -m "Only on GitHub")
phone
expect "two copies moved apart: says so, not that GitHub is out of reach" "1 commit(s) that GitHub's main does not" "could not be reached"
expect "two copies moved apart: ends on the phone" "DONE: Kairo is on the iPhone"
git -C "$MAC" reset -q --hard origin/main

git -C "$MAC" remote set-url origin "$WORK/nowhere.git"
phone
expect "GitHub out of reach: says so and still updates the phone from what is here" "GitHub could not be reached"
expect "GitHub out of reach: ends on the phone" "DONE: Kairo is on the iPhone"
git -C "$MAC" remote set-url origin "$WORK/github"

FAKE_CARGO_FAILS=1 phone --no-pull
expect "a core that does not compile: stops and shows the compiler's error" "error[E0001]: planted failure" "DONE:"
expect "a core that does not compile: says where the full log is" "core-build.log"

[ "$failed" = 0 ] || { echo; echo "phone-selftest: FAILED"; exit 1; }
echo
echo "phone-selftest: all passed"
