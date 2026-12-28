#!/bin/bash
# Launches the Simulator build on its demo year and prints small screenshots into the log as
# base64, between SHOT-BEGIN and SHOT-END lines, so a session with no screen can look at the app.
# Run after build.sh. CI runs it (.github/workflows/native.yml).
set -euo pipefail
cd "$(dirname "$0")/.."
BUNDLE=com.maxiguillermo.kairo.native
APP="build/ios/Build/Products/Debug-iphonesimulator/Kairo.app"
OUT="build/reports/screenshots"
mkdir -p "$OUT"

# device <name prefix> [not prefix]: the newest available Simulator whose name starts with the prefix.
device() {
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

# Where the Debug app notes what it has drawn (Shown, in Duo.swift).
shown() { echo "$(xcrun simctl get_app_container "$1" "$BUNDLE" data)/Documents/shown.txt"; }

# expected <tab>: what must have been drawn before this launch is worth a picture, from the tab, the
# launch's own words (EXTRA) and whether two pages show (WIDE).
expected() {
  local span=year
  case "${EXTRA:-}" in *"KairoSpan month"*) span=month ;; *"KairoSpan week"*) span=week ;; esac
  case "${EXTRA:-}" in
    *KairoWelcome*) echo welcome; return ;;
    *"KairoOpen settings"*) echo settings; return ;;
    *"KairoOpen share"*) echo share; return ;;
    *"KairoOpen yourYear"*) echo yourYear; return ;;
    *"KairoOpen day"*) echo day "$span"; return ;;
  esac
  case "$1" in journal) span=journal ;; esac
  if [ -n "${WIDE:-}" ]; then echo day "$span"
  elif [ "$1" = today ]; then echo day
  else echo "$span"; fi
}

# wait_shown <udid> <picture> <what>...: until each was drawn, and two seconds more for what moves to
# come to rest. A fixed wait once photographed a spinner as Month (run 52093249044). A picture whose
# content never came is still taken, named as such, and fails the run at its end.
NOT_SHOWN=0
wait_shown() {
  local file what
  file=$(shown "$1")
  for what in "${@:3}"; do
    for _ in $(seq 60); do
      grep -qx "$what" "$file" 2>/dev/null && break
      sleep 1
    done
    if ! grep -qx "$what" "$file" 2>/dev/null; then
      echo "NOT SHOWN: $2 was still without its $what after 60 seconds"
      NOT_SHOWN=$((NOT_SHOWN + 1))
    fi
  done
  sleep 2
}
trap 'code=$?; if [ "$code" = 0 ] && [ "$NOT_SHOWN" != 0 ]; then echo "FAILED: $NOT_SHOWN pictures are of a wait"; exit 1; fi; exit $code' EXIT

# shoot <udid> <label> <light|dark> <text size> <tab>...: one screenshot per tab, the app launched
# fresh on its demo year. The text size is one of simctl's content sizes: "large" is the phone's
# default, "accessibility-extra-extra-extra-large" the largest a person can choose.
shoot() {
  local udid="$1" label="$2" appearance="$3" size="$4"
  shift 4
  xcrun simctl ui "$udid" appearance "$appearance"
  xcrun simctl ui "$udid" content_size "$size" || echo "note: this Simulator did not take text size $size"
  # Each picture names its palette, so a choice left saved in Settings by a UI test shows in none.
  local colors="-KairoPalette current"
  case "${EXTRA:-}" in *KairoPalette*) colors="" ;; esac
  for tab in "$@"; do
    xcrun simctl terminate "$udid" "$BUNDLE" 2>/dev/null || true
    rm -f "$(shown "$udid")"
    # shellcheck disable=SC2086
    xcrun simctl launch "$udid" "$BUNDLE" -KairoDemo "${DEMO:-YES}" -KairoTab "$tab" $colors ${EXTRA:-} > /dev/null
    wait_shown "$udid" "$label-$tab" $(expected "$tab")
    xcrun simctl io "$udid" screenshot ${DISPLAY_ARG:-} "$OUT/$label-$tab.png" > /dev/null
    sips -Z 1000 -s format jpeg -s formatOptions 45 "$OUT/$label-$tab.png" --out "$OUT/$label-$tab.jpg" > /dev/null
    echo "SHOT-BEGIN $label-$tab"
    base64 -b 160 -i "$OUT/$label-$tab.jpg"
    echo "SHOT-END $label-$tab"
  done
}

start() {
  xcrun simctl boot "$1" 2>/dev/null || true
  xcrun simctl bootstatus "$1" -b > /dev/null
  xcrun simctl install "$1" "$APP"
}

# Leaves the Simulator as it was found: light, default text size, off.
finish() {
  xcrun simctl ui "$1" appearance light
  xcrun simctl ui "$1" content_size large || true
  xcrun simctl shutdown "$1" 2>/dev/null || true
}

# `KAIRO_SHOTS=duo`: the closed iPhone Duo itself. It starts closed, on its outer screen, display 1.
# Only a Mac with Xcode 27.1 has one.
if [ "${KAIRO_SHOTS:-all}" = duo ]; then
  xcrun simctl list devices available | grep -i duo || true
  DUO=$(device "iPhone Duo")
  [ -n "$DUO" ] || { echo "no iPhone Duo Simulator on this Mac"; exit 1; }
  DISPLAY_ARG="--display=1"
  P="-pagesLook YES -KairoDemoMoments YES -KairoFullDay YES"
  start "$DUO"
  EXTRA="$P" shoot "$DUO" realduo light large today year journal
  EXTRA="$P -KairoSpan month" shoot "$DUO" realduo-month light large year
  EXTRA="$P -KairoOpen day" shoot "$DUO" realduo-day light large year
  EXTRA="$P" shoot "$DUO" realduo-dark dark large today year
  EXTRA="$P" shoot "$DUO" realduo-xxl light accessibility-extra-extra-extra-large today year journal
  shoot "$DUO" realduo-before light large today year
  finish "$DUO"
  exit 0
fi

PHONE=$(device "iPhone" "iPhone Duo")
# `KAIRO_SHOTS=pages`: the Pages look alone (Prototype Mode), for a quick look while it is designed.
if [ "${KAIRO_SHOTS:-all}" = pages ]; then
  P="-pagesLook YES -KairoDemoMoments YES"
  start "$PHONE"
  EXTRA="$P -KairoFullDay YES" shoot "$PHONE" pages light large today year journal
  EXTRA="$P -KairoFullDay YES" shoot "$PHONE" pages-dark dark large today year
  EXTRA="$P -pagesInk YES" shoot "$PHONE" pages-ink light large year
  EXTRA="$P -KairoSpan month" shoot "$PHONE" pages-month light large year
  EXTRA="$P -KairoSpan week" shoot "$PHONE" pages-week light large year
  EXTRA="$P -KairoOpen settings" shoot "$PHONE" pages-settings light large today
  EXTRA="$P -KairoOpen yourYear" shoot "$PHONE" pages-your light large year
  EXTRA="$P -KairoOpen day" shoot "$PHONE" pages-day light large year
  EXTRA="$P -KairoFullDay YES -KairoScrub $(date +%Y)-09-15" shoot "$PHONE" pages-scrub light large year
  EXTRA="$P -KairoFullDay YES" shoot "$PHONE" pages-xxl light accessibility-extra-extra-extra-large today
  # The fixed week of June 14 to 20, 2026, the same picture on every machine.
  JUNE="-pagesLook YES -KairoStore june-pages.db -KairoToday 2026-06-20 -KairoFixture june"
  DEMO=NO EXTRA="$JUNE -KairoSpan week" shoot "$PHONE" june-week light large year
  DEMO=NO EXTRA="$JUNE -KairoSpan month" shoot "$PHONE" june-month light large year
  EXTRA="$P -KairoToday 2026-11-30 -KairoSpan month" shoot "$PHONE" november-month light large year
  DEMO=NO EXTRA="-pagesLook YES -KairoStore first-pages.db" shoot "$PHONE" pages-new light large today
  finish "$PHONE"
  PAD=$(device "iPad" || true)
  if [ -n "$PAD" ]; then
    start "$PAD"
    WIDE=1 EXTRA="$P -KairoFullDay YES -KairoSpan month" shoot "$PAD" pages-pad light large today
    WIDE=1 EXTRA="$P -KairoFullDay YES" shoot "$PAD" pages-pad-dark dark large today
    # The opened Duo at its own size, and turned upright.
    for pose in open upright closed; do
      two=1
      [ "$pose" != closed ] || two=""
      WIDE=$two EXTRA="$P -KairoFullDay YES -KairoStage $pose" shoot "$PAD" "duo-$pose" light large year
      WIDE=$two EXTRA="$P -KairoFullDay YES -KairoStage $pose -KairoSpan month" shoot "$PAD" "duo-$pose-month" light large year
      # The largest text on each of the Duo's shapes.
      WIDE=$two EXTRA="$P -KairoFullDay YES -KairoStage $pose" shoot "$PAD" "duo-$pose-xxl" light accessibility-extra-extra-extra-large year
    done
    # One day, June 17, in each of the three.
    DEMO=NO EXTRA="$JUNE -KairoOpen 2026-06-17 -KairoStage closed" shoot "$PAD" june-closed light large year
    for pose in open upright; do
      DEMO=NO WIDE=1 EXTRA="$JUNE -KairoOpen 2026-06-17 -KairoSpan month -KairoStage $pose" shoot "$PAD" "june-$pose" light large year
    done
    WIDE=1 EXTRA="$P -KairoFullDay YES -KairoStage open" shoot "$PAD" duo-open-dark dark large year
    EXTRA="$P -KairoFullDay YES -KairoStage closed" shoot "$PAD" duo-closed light large today journal
    WIDE=1 EXTRA="$P -KairoFullDay YES -KairoStage open" shoot "$PAD" duo-open light large journal
    finish "$PAD"
  fi
  exit 0
fi
if [ -n "$PHONE" ]; then
  start "$PHONE"
  # Each palette Settings → Colors offers, over the same demo year. The default, Kairo, is the
  # full set of shots below.
  for palette in plain natural nordic apple; do
    EXTRA="-KairoPalette $palette" shoot "$PHONE" "palette-$palette" light large today year
    EXTRA="-KairoPalette $palette" shoot "$PHONE" "palette-$palette-dark" dark large year
  done
  # The press-and-drag preview held over one day with no finger, light and dark.
  EXTRA="-KairoScrub $(date +%Y)-09-15" shoot "$PHONE" phone-scrub light large year
  EXTRA="-KairoScrub $(date +%Y)-09-15" shoot "$PHONE" phone-scrub-dark dark large year
  # At the grid's left edge, where a centred label would run off the screen.
  EXTRA="-KairoScrub $(date +%Y)-10-04" shoot "$PHONE" phone-scrub-edge light large year
  shoot "$PHONE" phone light large today year journal
  # Polish is judged where it is hardest: on black, and at the largest text a person can set.
  shoot "$PHONE" phone-dark dark large today year journal
  # Glass and transparency where they are hardest: habits done, and a day opened over the year.
  EXTRA="-KairoOpen day" shoot "$PHONE" phone-day light large year
  EXTRA="-KairoOpen day" shoot "$PHONE" phone-day-dark dark large year
  EXTRA="-KairoFullDay YES" shoot "$PHONE" phone-full light large today
  EXTRA="-KairoFullDay YES" shoot "$PHONE" phone-full-dark dark large today
  EXTRA="-KairoFullDay YES" shoot "$PHONE" phone-full-xxl dark accessibility-extra-extra-extra-large today
  shoot "$PHONE" phone-xxl light accessibility-extra-extra-extra-large today year journal
  # What a person who has turned on Differentiate Without Color sees: a letter in each cell.
  EXTRA="-KairoLetters YES" shoot "$PHONE" phone-letters light large year
  # The picture Share Year sends, in light and dark.
  EXTRA="-KairoCard YES" shoot "$PHONE" phone-card light large year
  EXTRA="-KairoCard YES" shoot "$PHONE" phone-card-dark dark large year
  EXTRA="-KairoCard YES -KairoCardFormat tall" shoot "$PHONE" phone-card-tall light large year
  # Your year and Share Year as they open, over three years of days.
  EXTRA="-KairoDemoYears 3 -KairoOpen yourYear" shoot "$PHONE" phone-yours light large year
  EXTRA="-KairoOpen share" shoot "$PHONE" phone-share dark large year
  EXTRA="-KairoOpen settings" shoot "$PHONE" phone-settings light large today
  EXTRA="-KairoDemoYears 3" shoot "$PHONE" phone-years light large today
  # A person on their first day: nothing graded yet.
  DEMO=NO EXTRA="-KairoStore first-day.db" shoot "$PHONE" phone-new light large today year
  # The welcome a new Kairo opens with, each on a store of its own, so each is new.
  DEMO=NO EXTRA="-KairoStore welcome-$RANDOM.db -KairoWelcome YES" shoot "$PHONE" phone-welcome light large today
  DEMO=NO EXTRA="-KairoStore welcome-$RANDOM.db -KairoWelcome YES" shoot "$PHONE" phone-welcome-dark dark large today
  DEMO=NO EXTRA="-KairoStore welcome-$RANDOM.db -KairoWelcome YES" shoot "$PHONE" phone-welcome-xxl light accessibility-extra-extra-extra-large today
  # Kairo 2 (Settings → Kairo 2 Look): paper, sheets and lowercase names. Every tab, light and
  # dark, and the views that differ most.
  K2="-kairoTwo YES -KairoDemoMoments YES"
  EXTRA="$K2 -KairoFullDay YES" shoot "$PHONE" phone-two light large today year journal
  EXTRA="$K2 -KairoFullDay YES" shoot "$PHONE" phone-two-dark dark large today year journal
  EXTRA="$K2 -KairoSpan month" shoot "$PHONE" phone-two-month light large year
  EXTRA="$K2 -KairoSpan week" shoot "$PHONE" phone-two-week light large year
  EXTRA="$K2 -KairoOpen day" shoot "$PHONE" phone-two-day light large year
  EXTRA="$K2 -KairoOpen settings" shoot "$PHONE" phone-two-settings light large today
  EXTRA="$K2 -KairoFullDay YES" shoot "$PHONE" phone-two-xxl light accessibility-extra-extra-extra-large today year
  # The sheets and the first day in this look, which the tabs above do not show.
  EXTRA="$K2 -KairoDemoYears 3 -KairoOpen yourYear" shoot "$PHONE" phone-two-yours light large year
  EXTRA="$K2 -KairoOpen share" shoot "$PHONE" phone-two-share light large year
  DEMO=NO EXTRA="-kairoTwo YES -KairoStore first-day-two.db" shoot "$PHONE" phone-two-new light large today
  # The calendar's other two views.
  EXTRA="-KairoSpan month" shoot "$PHONE" phone-month light large year
  EXTRA="-KairoSpan week" shoot "$PHONE" phone-week light large year
  finish "$PHONE"
fi
# The smallest iPhone the app runs on, where the year is tightest.
SMALL=$(device "iPhone SE" || device "iPhone 16e" || true)
if [ -z "$SMALL" ]; then
  # Not installed on this Mac: make one from Xcode's own device types, with the newest iOS here.
  RUNTIME=$(xcrun simctl list runtimes available -j | python3 -c 'import json,sys; r=[x["identifier"] for x in json.load(sys.stdin)["runtimes"] if x["platform"]=="iOS"]; print(r[-1] if r else "")')
  SMALL=$(xcrun simctl create "Kairo Small" com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation "$RUNTIME" 2>/dev/null || true)
fi
if [ -n "$SMALL" ]; then
  start "$SMALL"
  shoot "$SMALL" small light large today year
  shoot "$SMALL" small-dark dark large year
  DEMO=NO EXTRA="-KairoStore welcome-$RANDOM.db -KairoWelcome YES" shoot "$SMALL" small-welcome light large today
  finish "$SMALL"
else
  echo "No small iPhone Simulator here: the tightest layout was not photographed."
fi

# The App Store's required set: a 6.9-inch iPhone, full size, with Apple's clean status bar. They
# go into the reports artifact (build/reports/appstore), not the log.
MAX=$(device "iPhone 17 Pro Max" || true)
if [ -n "$MAX" ]; then
  start "$MAX"
  mkdir -p "$OUT/../appstore"
  xcrun simctl status_bar "$MAX" override --time 9:41 --batteryState charged --batteryLevel 100 \
    --cellularMode active --cellularBars 4 --wifiBars 3 || echo "note: the status bar was not set"
  for look in light dark; do
    xcrun simctl ui "$MAX" appearance "$look"
    for tab in today year journal; do
      xcrun simctl terminate "$MAX" "$BUNDLE" 2>/dev/null || true
      xcrun simctl launch "$MAX" "$BUNDLE" -KairoDemo YES -KairoTab "$tab" -KairoPalette current > /dev/null
      sleep 7
      xcrun simctl io "$MAX" screenshot "$OUT/../appstore/$look-$tab.png" > /dev/null
    done
  done
  sips -g pixelWidth -g pixelHeight "$OUT/../appstore/light-today.png" | tail -2
  xcrun simctl status_bar "$MAX" clear || true
  finish "$MAX"
else
  echo "No iPhone 17 Pro Max Simulator here: the App Store set was not made."
fi
# An iPad is wide enough for the two-pane layout the iPhone Duo gets when opened.
PAD=$(device "iPad" || true)
if [ -n "$PAD" ]; then
  start "$PAD"
  WIDE=1 shoot "$PAD" pad light large today year journal
  WIDE=1 shoot "$PAD" pad-dark dark large today
  WIDE=1 EXTRA="-KairoSpan week" shoot "$PAD" pad-week dark large today
  # Kairo 2 Look in the two halves the opened Duo gets.
  WIDE=1 EXTRA="-kairoTwo YES -KairoDemoMoments YES -KairoFullDay YES" shoot "$PAD" pad-two light large today
  WIDE=1 EXTRA="-kairoTwo YES -KairoDemoMoments YES" shoot "$PAD" pad-two-dark dark large today
  finish "$PAD"
else
  echo "No iPad Simulator here: the wide layout was not photographed."
fi
