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
[ "$wrong" = 0 ] || { echo "testflight-selftest: $wrong wrong"; exit 1; }
echo "testflight-selftest: all passed"
