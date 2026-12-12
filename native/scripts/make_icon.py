#!/usr/bin/env python3
"""Draws the app icon from the mood colors in MoodStyle.swift: nine days, best to worst.

Run it after the palette changes, and commit the picture it writes. Needs Pillow (`pip install pillow`).

    python3 native/scripts/make_icon.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

from check_palette import SWIFT, read_swift

OUT = SWIFT.parent.parent / "Assets.xcassets" / "AppIcon.appiconset" / "icon-1024.png"
PAGE = (246, 243, 236)
DAYS = [["aPlus", "a", "b"], ["a", "b", "c"], ["b", "d", "f"]]
SIZE, SCALE, MARGIN, GAP = 1024, 4, 0.21, 0.14


def main():
    paints, _ = read_swift(SWIFT.read_text())
    side = SIZE * SCALE
    picture = Image.new("RGB", (side, side), PAGE)
    draw = ImageDraw.Draw(picture)
    cell = side * (1 - 2 * MARGIN) / (3 + 2 * GAP)
    for row, grades in enumerate(DAYS):
        for column, grade in enumerate(grades):
            x = side * MARGIN + column * cell * (1 + GAP)
            y = side * MARGIN + row * cell * (1 + GAP)
            color = tuple(round(channel * 255) for channel in paints[grade][0])
            # The same corner as a day on the year map.
            draw.rounded_rectangle([x, y, x + cell, y + cell], radius=cell * 0.28, fill=color)
    picture.resize((SIZE, SIZE), Image.LANCZOS).save(OUT)
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
