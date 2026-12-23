#!/bin/bash
# Gate 3, a measurement: where the main thread spends a cold launch, from Instruments' Time
# Profiler, recorded headless with xctrace on the Release build in an iPhone Simulator.
#
#   profile-launch.sh     after measure-launch.sh, which leaves the ten-year store installed
#
# Prints the functions the main thread was in for the most samples in its first seconds, both
# counted wherever they sit on the stack (inclusive) and only at the top (self):
#
#   PROFILE main thread: <n> samples of 1 ms
#   PROFILE inclusive <ms> <function> [<binary>]
#   PROFILE self <ms> <function> [<binary>]
#
# The trace stays in native/build/reports/profile for Instruments. It does not fail. Mac only.
set -uo pipefail
cd "$(dirname "$0")/.."
ROOT=$(cd .. && pwd)
OUT="$ROOT/native/build/reports/profile"
rm -rf "$OUT" && mkdir -p "$OUT"
BUNDLE=com.maxiguillermo.kairo.native
DEVICE=$(xcrun simctl list devices booted -j | python3 -c '
import json, sys
for devices in json.load(sys.stdin)["devices"].values():
    for device in devices:
        if device["name"].startswith("iPhone"):
            print(device["udid"])
            sys.exit(0)
')
[ -n "$DEVICE" ] || { echo "profile-launch: no booted iPhone Simulator; run measure-launch.sh first"; exit 0; }
APP=$(xcrun simctl get_app_container "$DEVICE" "$BUNDLE" app 2>/dev/null)
[ -n "$APP" ] || { echo "profile-launch: Kairo is not installed; run measure-launch.sh first"; exit 0; }
xcrun simctl terminate "$DEVICE" "$BUNDLE" > /dev/null 2>&1 || true
sleep 1

# The timing lines go to the step's own output, past any redirection of the command.
exec 3>&1
# limited <seconds> <what> <command…>: runs it, ends it when the time is up, and says how long it
# took. Run 51270706645 spent its step's 15 minutes in here without a word.
limited() {
  local seconds="$1" what="$2" started=$SECONDS
  shift 2
  "$@" <&0 &
  local pid=$!
  ( sleep "$seconds"; kill "$pid" 2> /dev/null ) &
  local watch=$!
  wait "$pid"
  local status=$?
  kill "$watch" 2> /dev/null
  echo "profile-launch: $what took $((SECONDS - started)) s (exit $status)" >&3
  return "$status"
}

limited 180 "recording" xcrun xctrace record --template 'Time Profiler' --device "$DEVICE" --time-limit 4s \
  --output "$OUT/launch.trace" --launch -- "$APP" -KairoDemo YES -KairoDemoOpenOnly YES \
  > "$OUT/record.log" 2>&1 || { echo "profile-launch: xctrace did not record"; tail -20 "$OUT/record.log"; exit 0; }
limited 240 "exporting" sh -c "xcrun xctrace export --input '$OUT/launch.trace' --xpath '/trace-toc/run[@number=\"1\"]/data/table[@schema=\"time-profile\"]' > '$OUT/time-profile.xml' 2> '$OUT/export.log'" \
  || { echo "profile-launch: xctrace did not export"; tail -20 "$OUT/export.log"; exit 0; }
echo "profile-launch: $(wc -c < "$OUT/time-profile.xml" | tr -d ' ') bytes of samples"

limited 300 "reading the samples" python3 - "$OUT/time-profile.xml" <<'PY'
import collections, sys
import xml.etree.ElementTree as ET

root = ET.parse(sys.argv[1]).getroot()
# xctrace writes each value once with an id and refers to it after that with ref.
by_id = {}
for element in root.iter():
    if "id" in element.attrib:
        by_id[element.attrib["id"]] = element
def real(element):
    return by_id.get(element.attrib["ref"], element) if element is not None and "ref" in element.attrib else element

def frames(backtrace):
    out = []
    for frame in real(backtrace).iter("frame"):
        frame = real(frame)
        name = frame.attrib.get("name", "?")
        binary = real(frame.find("binary"))
        out.append((name, binary.attrib.get("name", "?") if binary is not None else "?"))
    return out

inclusive, top, samples = collections.Counter(), collections.Counter(), 0
for row in root.iter("row"):
    thread = real(row.find("thread"))
    if thread is None or "Main Thread" not in thread.attrib.get("fmt", ""):
        continue
    backtrace = row.find("backtrace")
    if backtrace is None:
        continue
    stack = frames(backtrace)
    if not stack:
        continue
    samples += 1
    top[stack[0]] += 1
    for frame in set(stack):
        inclusive[frame] += 1

print(f"PROFILE main thread: {samples} samples of 1 ms")
for (name, binary), count in inclusive.most_common(45):
    print(f"PROFILE inclusive {count} {name[:140]} [{binary}]")
for (name, binary), count in top.most_common(25):
    print(f"PROFILE self {count} {name[:140]} [{binary}]")
PY
exit 0
