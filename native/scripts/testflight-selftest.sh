#!/bin/bash
# testflight.sh's command line, tried on any machine with stand-ins for git and Xcode. Nothing is
# built, signed or sent: the stand-in git reports a changed file, which stops a run that got past
# its command line before any build.
#
#   bash native/scripts/testflight-selftest.sh [path to a testflight.sh]
#
# A good command line must say its mode and go on to ask git. A bad one must stop before git or
# Xcode is asked anything, and must not say a mode.
set -euo pipefail
cd "$(dirname "$0")/.."
SCRIPT=${1:-scripts/testflight.sh}
BOX=$(mktemp -d)
trap 'rm -rf "$BOX"' EXIT
mkdir -p "$BOX/home/.cargo/bin"
# testflight.sh puts ~/.cargo/bin first on its PATH, so stand-ins there are the ones it finds.
for tool in git xcodebuild xcrun cargo; do
  printf '#!/bin/bash\necho "%s $*" >> "%s/asked"\nexit 0\n' "$tool" "$BOX" > "$BOX/home/.cargo/bin/$tool"
  chmod +x "$BOX/home/.cargo/bin/$tool"
done
# git says what PLANT tells it: a changed tracked file, or a clean copy with one file git does not have.
cat > "$BOX/home/.cargo/bin/git" <<GIT
#!/bin/bash
echo "git \$*" >> "$BOX/asked"
if [ "\${1:-}" = status ]; then
  case "\${PLANT:-changed}:\$*" in
    changed:*) echo " M planted-change" ;;
    loose:*untracked-files=all*) echo "?? ios/Kairo/Screens/Loose.swift" ;;
  esac
fi
[ "\$*" = "rev-parse --short HEAD" ] && echo abc1234
exit 0
GIT
chmod +x "$BOX/home/.cargo/bin/git"

wrong=0
try() { # try WANT -- words...   WANT is export, upload or refuse
  local want=$1; shift 2
  : > "$BOX/asked"
  local code=0
  HOME="$BOX/home" bash "$SCRIPT" "$@" > "$BOX/out" 2>&1 || code=$?
  local mode=none
  if grep -q "^Mode: .*UPLOAD" "$BOX/out"; then mode=upload; elif grep -q "^Mode: " "$BOX/out"; then mode=export; fi
  local asked; asked=$(grep -c . "$BOX/asked" || true)
  local built; built=$(grep -cE "^(xcodebuild|xcrun|cargo) " "$BOX/asked" || true)
  local ok=yes
  case "$want" in
    refuse) [ "$code" != 0 ] && [ "$mode" = none ] && [ "$asked" = 0 ] || ok=no ;;
    *) [ "$mode" = "$want" ] && [ "$asked" != 0 ] && [ "$built" = 0 ] && [ "$code" != 0 ] || ok=no ;;
  esac
  if [ "$ok" = yes ]; then
    echo "PASS: [$*] -> $want"
  else
    echo "WRONG: [$*] should $want; it exited $code, mode $mode, asked git or Xcode $asked times ($built of them a build)"
    wrong=$((wrong + 1))
  fi
}

try export --
try export -- --dry-run
try upload -- --upload
try refuse -- --upload --dry-run
try refuse -- --dry-run --upload
try refuse -- --upload --upload
try refuse -- --upload junk
try refuse -- --dry-run junk
try refuse -- junk
try refuse -- junk --upload
try refuse -- ""
try refuse -- --upload ""
try refuse -- -upload
try refuse -- --UPLOAD
try refuse -- "--upload "
# A Swift file git does not have, in a copy that is otherwise clean: named, and nothing built.
: > "$BOX/asked"
code=0
PLANT=loose HOME="$BOX/home" bash "$SCRIPT" > "$BOX/out" 2>&1 || code=$?
if [ "$code" != 0 ] && grep -q "Loose.swift" "$BOX/out" && ! grep -qE "^(xcodebuild|xcrun|cargo|git fetch) " "$BOX/asked"; then
  echo "PASS: a file that is not in git stops it before the build"
else
  echo "WRONG: a file that is not in git did not stop it (exit $code)"; wrong=$((wrong + 1))
fi
# The archive, on a copy of the script in a box of its own, so nothing here is removed. Everything
# before it says yes. What xcodebuild says and how it exits must both be a yes. A good archive goes on
# to be looked at, and the stand-in's holds no app, which stops it there.
mkdir -p "$BOX/repo/native/scripts" "$BOX/repo/native/ios"
cp "$SCRIPT" "$BOX/repo/native/scripts/testflight.sh"
for tool in bash python3; do printf '#!/bin/sh\nexit 0\n' > "$BOX/home/.cargo/bin/$tool"; chmod +x "$BOX/home/.cargo/bin/$tool"; done
cat > "$BOX/home/.cargo/bin/xcodebuild" <<'XCODE'
#!/bin/sh
printf '%b\n' "$SAYS"
exit "$EXITS"
XCODE
archive() { # archive WANT(good|bad) EXIT WORDS
  local code=0 got
  PLANT=clean SAYS=$3 EXITS=$2 HOME="$BOX/home" "$(command -v bash)" "$BOX/repo/native/scripts/testflight.sh" > "$BOX/out" 2>&1 || code=$?
  got=unknown
  grep -q "STOPPED: the archive failed" "$BOX/out" && got=bad
  grep -q "STOPPED: the archived app says" "$BOX/out" && got=good
  if [ "$got" = "$1" ] && [ "$code" != 0 ]; then echo "PASS: an archive that exits $2 saying '$3' is $1"
  else echo "WRONG: an archive that exits $2 saying '$3' was $got, not $1"; wrong=$((wrong + 1)); fi
}
archive good 0 "** ARCHIVE SUCCEEDED **"
archive bad 65 "** ARCHIVE SUCCEEDED **"
archive bad 0 "** ARCHIVE FAILED **\n** ARCHIVE SUCCEEDED **"
archive bad 0 "nothing"
archive bad 65 "** ARCHIVE FAILED **"
[ "$wrong" = 0 ] || { echo "testflight-selftest: $wrong wrong"; exit 1; }
echo "testflight-selftest: all passed"
