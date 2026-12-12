#!/usr/bin/env python3
"""Gate 5: the six mood colors can be told apart, and a letter on each can be read.

The year map is the product and it is made of these colors, so they are checked as numbers. This
reads the colors out of the Swift file the app is built from and fails when

  - two grades are closer than 10 (CIEDE2000) with typical vision, or as simulated for red-blind
    (protan), green-blind (deutan) or blue-blind (tritan) vision,
  - a grade is closer than 10 to a day with no mood, in light or dark,
  - a letter on its color, or on its faded color in the day's row of six, is under 4.5 to 1.

    check_palette.py                the app's palette (any machine)
    check_palette.py --self-test    the rules against planted palettes

The color-blind views are the Machado, Oliveira and Fernandes (2009) matrices at full severity,
applied to linear RGB. They are a model of dichromacy, not a person: a pass here is not proof that
every eye tells the colors apart, which is why the map also has letters and VoiceOver.
"""
import itertools
import math
import re
import sys
from pathlib import Path

SWIFT = Path(__file__).resolve().parent.parent / "ios" / "Kairo" / "Model" / "MoodStyle.swift"
GRADES = ["aPlus", "a", "b", "c", "d", "f"]
MIN_APART = 10.0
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
    """The palette as the Swift file states it: grade → (color, ink), and the three strengths."""
    paints = dict(
        (grade, (rgb(color), rgb(ink)))
        for grade, color, ink in re.findall(r"case \.(\w+): return \(0x([0-9A-Fa-f]{6}), 0x([0-9A-Fa-f]{6})\)", text)
    )
    if sorted(paints) != sorted(GRADES):
        raise SystemExit(f"FAILED: expected the six grades' colors in {SWIFT.name}, found {sorted(paints)}")
    strengths = {}
    for name in ("emptyDayOpacity", "dayToComeOpacity", "fadedGradeOpacity"):
        found = re.search(rf"static let {name} = ([0-9.]+)", text)
        if not found:
            raise SystemExit(f"FAILED: {name} is not in {SWIFT.name}")
        strengths[name] = float(found.group(1))
    return paints, strengths


def problems(paints, strengths):
    found = []
    # A day with no mood is the text color laid faintly over the background.
    empty = {
        "an empty day in light": over(BLACK, strengths["emptyDayOpacity"], WHITE),
        "an empty day in dark": over(WHITE, strengths["emptyDayOpacity"], BLACK),
    }
    for view in VIEWS:
        for one, two in itertools.combinations(GRADES, 2):
            apart = ciede2000(lab(paints[one][0], view), lab(paints[two][0], view))
            if apart < MIN_APART:
                found.append(f"{one} and {two} are {apart:.1f} apart with {view} vision (under {MIN_APART:.0f})")
        for grade in GRADES:
            for name, color in empty.items():
                apart = ciede2000(lab(paints[grade][0], view), lab(color, view))
                if apart < MIN_APART:
                    found.append(f"{grade} and {name} are {apart:.1f} apart with {view} vision (under {MIN_APART:.0f})")
    for grade in GRADES:
        color, ink = paints[grade]
        if contrast(color, ink) < MIN_INK:
            found.append(f"the letter on {grade} is {contrast(color, ink):.2f} to 1 (under {MIN_INK})")
        # Faded in the row of six, its letter is the text color: black in light, white in dark.
        for mode, text, page in (("light", BLACK, WHITE), ("dark", WHITE, BLACK)):
            faded = over(color, strengths["fadedGradeOpacity"], page)
            if contrast(faded, text) < MIN_INK:
                found.append(f"the letter on faded {grade} in {mode} is {contrast(faded, text):.2f} to 1 (under {MIN_INK})")
    return found


def closest(paints):
    out = []
    for view in VIEWS:
        apart, one, two = min(
            (ciede2000(lab(paints[a][0], view), lab(paints[b][0], view)), a, b) for a, b in itertools.combinations(GRADES, 2)
        )
        out.append(f"{view} {apart:.1f} ({one}, {two})")
    return "; ".join(out)


def self_test():
    # CIEDE2000 itself, against a pair from Sharma, Wu and Dalal's published test data.
    known = ciede2000((50.0, 2.6772, -79.7751), (50.0, 0.0, -82.7485))
    if abs(known - 2.0425) > 0.0001:
        print(f"FAILED: CIEDE2000 gives {known:.4f} for a pair whose published difference is 2.0425")
        return 1
    strengths = {"emptyDayOpacity": 0.07, "dayToComeOpacity": 0.035, "fadedGradeOpacity": 0.28}
    good = {
        "aPlus": ("0A625E", "FFFFFF"), "a": ("499D8E", "000000"), "b": ("9DC9B5", "000000"),
        "c": ("E7D39C", "000000"), "d": ("E0995C", "000000"), "f": ("B8492E", "FFFFFF"),
    }  # fmt: skip

    def palette(**changed):
        return {grade: (rgb(color), rgb(ink)) for grade, (color, ink) in {**good, **changed}.items()}

    # Kairo's first six colors: the dark green and the red were one color to red-blind vision.
    first = palette(
        aPlus=("1B7838", "FFFFFF"), a=("30D158", "000000"), b=("4A90E2", "000000"),
        c=("FFD60A", "000000"), d=("FF9F0A", "000000"), f=("FF453A", "000000"),
    )  # fmt: skip
    cases = [
        ("the palette the rules were set for", palette(), None),
        ("the first palette", first, "aPlus and f are 1.6 apart with red-blind vision"),
        ("two grades one step apart", palette(b=("55A596", "000000")), "a and b are"),
        ("a grade the gray of an empty day", palette(c=("EDEDED", "000000")), "c and an empty day in light"),
        ("a white letter on a pale color", palette(c=("E7D39C", "FFFFFF")), "the letter on c is"),
        ("a dark color faded under dark text", {**palette(), "strengths": {**strengths, "fadedGradeOpacity": 0.9}}, "the letter on faded aPlus in light"),
    ]
    failed = 0
    for name, paints, expected in cases:
        used = paints.pop("strengths", strengths)
        found = problems(paints, used)
        ok = (not found) if expected is None else any(expected in line for line in found)
        if not ok:
            failed += 1
            print(f"FAILED self-test: {name}: expected {expected or 'no problem'}, found {found or 'none'}")
    if failed:
        return 1
    print(f"PASS: palette check self-test, {len(cases)} cases and CIEDE2000 against its published value")
    return 0


def main():
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    paints, strengths = read_swift(SWIFT.read_text())
    found = problems(paints, strengths)
    if found:
        print("FAILED: the mood colors, as " + SWIFT.name + " has them:")
        for line in found:
            print("  " + line)
        return 1
    print(f"PASS: six mood colors apart by at least {MIN_APART:.0f}. Closest pair per view: {closest(paints)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
