#!/usr/bin/env python3
"""Gates 5 and 2: the six mood blooms can be told apart, and a letter on each can be read, in
every palette Settings → Colors offers: the first Kairo's blooms, and the solid palettes, where each
grade is one color with its own letter color (`MoodPalette` in the same Swift file).

The year map is the product and it is made of these colors, so they are checked as numbers. Each
grade is drawn as a bloom: its color at the top left, a lighter color at `bloomMidLocation` (78 %), the one pink all
grades share at the bottom right (the first Kairo's `src/theme/moodGradeBloom.js`). A day is a
circle, so what the eye takes in is the bloom averaged over that circle. This reads the colors out
of the Swift file the app is built from and fails when

  - two grades' circles are closer than 10 (CIEDE2000) with typical vision,
  - two grades' circles are closer than 5 as simulated for red-blind (protan), green-blind (deutan)
    or blue-blind (tritan) vision, a floor that keeps the colors from getting worse than the first
    Kairo's: its yellow and orange are 5.9 apart for green-blind vision (measured), which is why the
    year map also has letters (Differentiate Without Color) and VoiceOver,
  - a grade's circle is closer than 10 to a day with no mood, in light or dark, in any view,
  - a letter on a bloom is under 4.5 to 1 anywhere across the middle half of the bloom, where the
    letter sits.

    check_palette.py                the app's palette (any machine)
    check_palette.py --self-test    the rules against planted palettes

The color-blind views are the Machado, Oliveira and Fernandes (2009) matrices at full severity,
applied to linear RGB. They are a model of dichromacy, not a person.
"""
import itertools
import json
import math
import re
import sys
from pathlib import Path

SWIFT = Path(__file__).resolve().parent.parent / "ios" / "Kairo" / "Model" / "MoodStyle.swift"
GRADES = ["aPlus", "a", "b", "c", "d", "f"]
MIN_APART = 10.0
MIN_APART_DICHROMAT = 5.0
MIN_INK = 4.5
VIEWS = {
    "typical": None,
    "red-blind": [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
    "green-blind": [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
    "blue-blind": [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
}
WHITE, BLACK = (1.0, 1.0, 1.0), (0.0, 0.0, 0.0)


def rgb(hex6):
    return tuple(int(hex6[i : i + 2], 16) / 255 for i in (0, 2, 4))


def linear(channel):
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


def over(top, alpha, under):
    """`top` at `alpha` laid over `under`, as the screen blends them (in sRGB values)."""
    return tuple(alpha * top[i] + (1 - alpha) * under[i] for i in range(3))


def luminance(color):
    r, g, b = (linear(c) for c in color)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(one, two):
    hi, lo = sorted((luminance(one), luminance(two)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def lab(color, view):
    lin = [linear(c) for c in color]
    matrix = VIEWS[view]
    if matrix:
        lin = [min(1.0, max(0.0, sum(matrix[row][col] * lin[col] for col in range(3)))) for row in range(3)]
    r, g, b = lin
    x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
    y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b
    z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883

    def f(t):
        return t ** (1 / 3) if t > 216 / 24389 else (24389 / 27 * t + 16) / 116

    return (116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z)))


def ciede2000(one, two):
    l1, a1, b1 = one
    l2, a2, b2 = two
    c_mean = (math.hypot(a1, b1) + math.hypot(a2, b2)) / 2
    g = 0.5 * (1 - math.sqrt(c_mean**7 / (c_mean**7 + 25**7)))
    a1p, a2p = (1 + g) * a1, (1 + g) * a2
    c1p, c2p = math.hypot(a1p, b1), math.hypot(a2p, b2)
    h1p = math.degrees(math.atan2(b1, a1p)) % 360 if c1p else 0.0
    h2p = math.degrees(math.atan2(b2, a2p)) % 360 if c2p else 0.0
    dl, dc = l2 - l1, c2p - c1p
    dh = 0.0
    if c1p * c2p:
        dh = h2p - h1p
        if dh > 180:
            dh -= 360
        elif dh < -180:
            dh += 360
    dH = 2 * math.sqrt(c1p * c2p) * math.sin(math.radians(dh / 2))
    l_mean, cp_mean = (l1 + l2) / 2, (c1p + c2p) / 2
    if c1p * c2p == 0:
        h_mean = h1p + h2p
    elif abs(h1p - h2p) <= 180:
        h_mean = (h1p + h2p) / 2
    elif h1p + h2p < 360:
        h_mean = (h1p + h2p + 360) / 2
    else:
        h_mean = (h1p + h2p - 360) / 2
    t = (
        1
        - 0.17 * math.cos(math.radians(h_mean - 30))
        + 0.24 * math.cos(math.radians(2 * h_mean))
        + 0.32 * math.cos(math.radians(3 * h_mean + 6))
        - 0.20 * math.cos(math.radians(4 * h_mean - 63))
    )
    rc = 2 * math.sqrt(cp_mean**7 / (cp_mean**7 + 25**7))
    sl = 1 + 0.015 * (l_mean - 50) ** 2 / math.sqrt(20 + (l_mean - 50) ** 2)
    sc = 1 + 0.045 * cp_mean
    sh = 1 + 0.015 * cp_mean * t
    rt = -math.sin(math.radians(60 * math.exp(-(((h_mean - 275) / 25) ** 2)))) * rc
    return math.sqrt((dl / sl) ** 2 + (dc / sc) ** 2 + (dH / sh) ** 2 + rt * (dc / sc) * (dH / sh))


def read_swift(text):
    """The palette as the Swift file states it: grade → (color, mid), and the bloom's settings."""
    paints = dict(
        (grade, (rgb(color), rgb(mid)))
        for grade, color, mid in re.findall(r"case \.(\w+): return \(0x([0-9A-Fa-f]{6}), 0x([0-9A-Fa-f]{6})\)", text)
    )
    if sorted(paints) != sorted(GRADES):
        raise SystemExit(f"FAILED: expected the six grades' colors in {SWIFT.name}, found {sorted(paints)}")
    settings = {}
    for name, pattern, read in (
        ("bloomEnd", r"static let bloomEnd: UInt32 = 0x([0-9A-Fa-f]{6})", rgb),
        ("bloomMidLocation", r"static let bloomMidLocation = ([0-9.]+)", float),
        ("bloomInk", r"static let bloomInk: UInt32 = 0x([0-9A-Fa-f]{6})", rgb),
        ("emptyDayOpacity", r"static let emptyDayOpacity = ([0-9.]+)", float),
    ):
        found = re.search(pattern, text)
        if not found:
            raise SystemExit(f"FAILED: {name} is not in {SWIFT.name}")
        settings[name] = read(found.group(1))
    return paints, settings


def read_solid_palettes(text):
    """name → grade → (color, color, color, ink), from `MoodPalette.solid`'s rows."""
    shades = dict(re.findall(r"private static let (dark|light): UInt32 = 0x([0-9A-Fa-f]{6})", text))
    out = {}
    for name, row in re.findall(r"case \.(\w+): row = \[(.*?)\]\n", text):
        pairs = re.findall(r"\(0x([0-9A-Fa-f]{6}), MoodPalette\.(dark|light)\)", row)
        if len(pairs) != len(GRADES):
            raise SystemExit(f"FAILED: the {name} palette has {len(pairs)} colors, not {len(GRADES)}")
        out[name] = {grade: (rgb(c), rgb(c), rgb(c), rgb(shades[ink])) for grade, (c, ink) in zip(GRADES, pairs)}
    if not out:
        raise SystemExit(f"FAILED: no solid palettes found in {SWIFT.name}")
    return out


def bloom_at(paint, settings, t):
    """The bloom's color a fraction `t` of the way from its top left corner to its bottom right.
    A paint is (color, mid) for a bloom, or (color, mid, end, ink) for a solid palette."""
    color, mid = paint[0], paint[1]
    end = paint[2] if len(paint) > 2 else settings["bloomEnd"]
    at_mid = settings["bloomMidLocation"]
    if t <= at_mid:
        k, one, two = t / at_mid, color, mid
    else:
        k, one, two = (t - at_mid) / (1 - at_mid), mid, end
    return tuple(one[i] + (two[i] - one[i]) * k for i in range(3))


def circle_mean(paint, settings, steps=200):
    """The bloom averaged over a circle in its square, weighted by the length of each line of the
    circle across the gradient, mixed in linear light as the eye mixes it."""
    total, weight = [0.0, 0.0, 0.0], 0.0
    for step in range(steps):
        u = -1 + 2 * (step + 0.5) / steps
        chord = math.sqrt(1 - u * u)
        t = 0.5 + u * 0.5 / math.sqrt(2)
        for i, channel in enumerate(bloom_at(paint, settings, t)):
            total[i] += chord * linear(channel)
        weight += chord
    return tuple((12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055) for c in (x / weight for x in total))


def problems(paints, settings):
    found = []
    seen = {grade: circle_mean(paints[grade], settings) for grade in GRADES}
    # A day with no mood is the text color laid faintly over the background.
    empty = {
        "an empty day in light": over(BLACK, settings["emptyDayOpacity"], WHITE),
        "an empty day in dark": over(WHITE, settings["emptyDayOpacity"], BLACK),
    }
    for view in VIEWS:
        floor = MIN_APART if view == "typical" else MIN_APART_DICHROMAT
        for one, two in itertools.combinations(GRADES, 2):
            apart = ciede2000(lab(seen[one], view), lab(seen[two], view))
            if apart < floor:
                found.append(f"{one} and {two} are {apart:.1f} apart with {view} vision (under {floor:.0f})")
        for grade in GRADES:
            for name, color in empty.items():
                apart = ciede2000(lab(seen[grade], view), lab(color, view))
                if apart < MIN_APART:
                    found.append(f"{grade} and {name} are {apart:.1f} apart with {view} vision (under {MIN_APART:.0f})")
    for grade in GRADES:
        ink = paints[grade][3] if len(paints[grade]) > 3 else settings["bloomInk"]
        worst = min(contrast(bloom_at(paints[grade], settings, 0.25 + 0.5 * i / 20), ink) for i in range(21))
        if worst < MIN_INK:
            found.append(f"the letter on {grade} is {worst:.2f} to 1 at its lightest point (under {MIN_INK})")
    return found


def closest(paints, settings):
    seen = {grade: circle_mean(paints[grade], settings) for grade in GRADES}
    out = []
    for view in VIEWS:
        apart, one, two = min(
            (ciede2000(lab(seen[a], view), lab(seen[b], view)), a, b) for a, b in itertools.combinations(GRADES, 2)
        )
        out.append(f"{view} {apart:.1f} ({one}, {two})")
    return "; ".join(out)


def tint_problems(asset, screens):
    """What sits on the app's tint is the page's own color (white in light, black in dark), because
    the tint is near black in light and near white in dark. A fixed white on it was 1.1 to 1 in dark:
    a habit done at night could not be read (2026-12-23). `asset` is AccentColor's Contents.json,
    `screens` is name → Swift text."""
    found = []
    for entry in json.loads(asset)["colors"]:
        dark = any(a.get("value") == "dark" for a in entry.get("appearances", []))
        parts = entry["color"]["components"]
        worst = contrast(tuple(float(parts[c]) for c in ("red", "green", "blue")), BLACK if dark else WHITE)
        if worst < MIN_INK:
            found.append(f"the page's color on the {'dark' if dark else 'light'} tint is {worst:.2f} to 1 (under {MIN_INK})")
    for name, text in screens.items():
        for number, line in enumerate(text.splitlines(), 1):
            if re.search(r"Color\.(white|black)\b|foregroundStyle\(\.(white|black)\)", line):
                found.append(f"{name}:{number} draws in a fixed white or black, which one of light and dark cannot show")
    return found


def wash_problems(palettes, strengths):
    """The day's color falls down its page from the top (`DayWash`), and the date and the section
    names are read over it: 4.5 to 1 in every palette, grade and mode. The date sits about 15 % down
    the screen and the first section name about 30 %, and the wash is gone at 45 %."""
    found = []
    for mode, page, ink in (("light", WHITE, BLACK), ("dark", BLACK, WHITE)):
        for name, paints in palettes.items():
            for grade in GRADES:
                for what, down, opacity in (("date", 0.15, 1.0), ("section names", 0.30, strengths["title"])):
                    under = over(paints[grade][0], strengths[mode] * (1 - down / 0.45), page)
                    got = contrast(over(ink, opacity, under), under)
                    if got < MIN_INK:
                        found.append(f"the {what} over {name}'s {grade} wash in {mode} is {got:.2f} to 1 (under {MIN_INK})")
    return found


def read_wash(design):
    out = {}
    for key, pattern in (("light", r"static let lightStrength = ([0-9.]+)"), ("dark", r"static let darkStrength = ([0-9.]+)"),
                         ("title", r"static let quietStrength: CGFloat = ([0-9.]+)")):  # fmt: skip
        found = re.search(pattern, design)
        if not found:
            raise SystemExit(f"FAILED: the wash's {key} strength is not in Design.swift")
        out[key] = float(found.group(1))
    return out


def self_test():
    # CIEDE2000 itself, against a pair from Sharma, Wu and Dalal's published test data.
    known = ciede2000((50.0, 2.6772, -79.7751), (50.0, 0.0, -82.7485))
    if abs(known - 2.0425) > 0.0001:
        print(f"FAILED: CIEDE2000 gives {known:.4f} for a pair whose published difference is 2.0425")
        return 1
    settings = {"bloomEnd": rgb("FFB7E5"), "bloomMidLocation": 0.7, "bloomInk": rgb("1C1C1E"), "emptyDayOpacity": 0.07}
    first = {
        "aPlus": ("1B7838", "82D194"), "a": ("30D158", "BDF6A8"), "b": ("4A90E2", "8AB4F8"),
        "c": ("FFD60A", "FFE68A"), "d": ("FF9F0A", "FFC27A"), "f": ("FF453A", "FF8B87"),
    }  # fmt: skip

    def palette(**changed):
        return {grade: (rgb(color), rgb(mid)) for grade, (color, mid) in {**first, **changed}.items()}

    # The first Kairo's hues as one color each, with the letter colors Solid uses.
    flat = {"aPlus": ("1B7838", "FFFFFF"), "a": ("30D158", "1C1C1E"), "b": ("4A90E2", "1C1C1E"),
            "c": ("FFD60A", "1C1C1E"), "d": ("FF9F0A", "1C1C1E"), "f": ("FF453A", "1C1C1E")}  # fmt: skip

    def solid(**changed):
        return {grade: (rgb(c), rgb(c), rgb(c), rgb(ink)) for grade, (c, ink) in {**flat, **changed}.items()}

    cases = [
        ("the first Kairo's palette, which the rules were set for", palette(), settings, None),
        ("two grades one color", palette(b=("30D158", "BDF6A8")), settings, "a and b are"),
        ("orange moved onto the yellow for green-blind eyes", palette(d=("FFC40A", "FFE08A")), settings, "c and d are"),
        ("a dark grade with no lighter middle", palette(aPlus=("1B7838", "1B7838")), settings, "the letter on aPlus"),
        ("a grade dark only near its corner", palette(aPlus=("0A3A1A", "82D194")), settings, "the letter on aPlus"),
        ("a pink apart for typical eyes, near another grade for green-blind eyes", palette(d=("FC63F0", "FC63F0")), settings, "with green-blind vision (under 5)"),
        ("a green 7.6 from others for typical eyes", palette(d=("43A255", "43A255")), settings, "with typical vision (under 10)"),
        ("a white letter", palette(), {**settings, "bloomInk": rgb("FFFFFF")}, "the letter on c"),
        ("a gray grade on a gray bloom", palette(c=("EDEDED", "EDEDED")), {**settings, "bloomEnd": rgb("EDEDED")}, "c and an empty day in light"),
        ("a solid palette with a white letter on its yellow", solid(c=("FFD60A", "FFFFFF")), settings, "the letter on c"),
        ("Solid as first drawn: A+ and F alike for red-blind eyes", solid(), settings, "aPlus and f are 1.6 apart with red-blind vision"),
        ("Solid as it ships, F a touch lighter", solid(f=("FF5847", "1C1C1E")), settings, None),
    ]
    failed = 0
    for name, paints, used, expected in cases:
        found = problems(paints, used)
        ok = (not found) if expected is None else any(expected in line for line in found)
        if not ok:
            failed += 1
            print(f"FAILED self-test: {name}: expected {expected or 'no problem'}, found {found or 'none'}")
    asset = '{"colors": [{"color": {"components": {"red": "0.110", "green": "0.110", "blue": "0.118"}}}]}'
    pale = asset.replace("0.110", "0.900")
    for name, found, expected in (
        ("the wash as it ships", wash_problems({"first": palette()}, {"light": 0.2, "dark": 0.2, "title": 0.6}), None),
        ("a wash strong enough to swallow the date", wash_problems({"first": palette()}, {"light": 0.2, "dark": 1.5, "title": 0.6}), "the date over first"),
        ("section names too faint", wash_problems({"first": palette()}, {"light": 0.2, "dark": 0.3, "title": 0.45}), "the section names over first"),
        ("a tint the page's color reads on", tint_problems(asset, {"A.swift": "Color(.systemBackground)"}), None),
        ("a pale tint in light", tint_problems(pale, {}), "on the light tint"),
        ("the chip as it was, white in dark too", tint_problems(asset, {"A.swift": ".foregroundStyle(done ? Color.white : Color.primary)"}), "A.swift:1 draws in a fixed white"),
    ):
        if (bool(found) if expected is None else not any(expected in line for line in found)):
            failed += 1
            print(f"FAILED self-test: {name}: expected {expected or 'no problem'}, found {found or 'none'}")
    if failed:
        return 1
    print(f"PASS: palette check self-test, 6 tint and wash cases, {len(cases)} cases and CIEDE2000 against its published value")
    return 0


def main():
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    text = SWIFT.read_text()
    paints, settings = read_swift(text)
    palettes = {"current": paints, **read_solid_palettes(text)}
    failed = 0
    for name, each in palettes.items():
        found = problems(each, settings)
        if found:
            failed = 1
            print(f"FAILED: the {name} palette, as {SWIFT.name} has it:")
            for line in found:
                print("  " + line)
        else:
            print(f"PASS: {name}: six moods apart. Closest pair per view: {closest(each, settings)}")
    ios = SWIFT.parents[2]
    screens = {p.name: p.read_text() for p in sorted((ios / "Kairo" / "Screens").glob("*.swift"))}
    found = tint_problems((ios / "Kairo" / "Assets.xcassets" / "AccentColor.colorset" / "Contents.json").read_text(), screens)
    if found:
        failed = 1
        print("FAILED: what sits on the tint:")
        for line in found:
            print("  " + line)
    else:
        print(f"PASS: what sits on the tint can be read in light and dark, {len(screens)} screens")
    found = wash_problems(palettes, read_wash(screens["Design.swift"]))
    if found:
        failed = 1
        print("FAILED: what is read over a day's wash:")
        for line in found[:8]:
            print("  " + line)
    else:
        print(f"PASS: the date and section names read over every wash, {len(palettes) * len(GRADES) * 2} washes")
    return failed


if __name__ == "__main__":
    sys.exit(main())
