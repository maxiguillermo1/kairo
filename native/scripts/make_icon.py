#!/usr/bin/env python3
"""Draws the app icon from the mood blooms in MoodStyle.swift: nine days as circles, best to worst.

Run it after the palette changes, and commit the picture it writes. Needs Pillow (`pip install pillow`).

    python3 native/scripts/make_icon.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

from check_palette import SWIFT, bloom_at, read_swift

OUT = SWIFT.parent.parent / "Assets.xcassets" / "AppIcon.appiconset" / "icon-1024.png"
PAGE = (255, 255, 255)
DAYS = [["aPlus", "a", "b"], ["a", "b", "c"], ["b", "d", "f"]]
SIZE, SCALE, MARGIN, GAP = 1024, 4, 0.21, 0.14


def main():
    paints, settings = read_swift(SWIFT.read_text())
    side = SIZE * SCALE
    picture = Image.new("RGB", (side, side), PAGE)
    cell = side * (1 - 2 * MARGIN) / (3 + 2 * GAP)
    span = int(cell)
    for row, grades in enumerate(DAYS):
        for column, grade in enumerate(grades):
            x = round(side * MARGIN + column * cell * (1 + GAP))
            y = round(side * MARGIN + row * cell * (1 + GAP))
            # The bloom across the circle's square, top left to bottom right, as the app draws it.
            square = Image.new("RGB", (span, span))
            pixels = square.load()
            for py in range(span):
                for px in range(span):
                    t = (px + py) / (2 * (span - 1))
                    pixels[px, py] = tuple(round(channel * 255) for channel in bloom_at(paints[grade], settings, t))
            mask = Image.new("L", (span, span), 0)
            ImageDraw.Draw(mask).ellipse([0, 0, span - 1, span - 1], fill=255)
            picture.paste(square, (x, y), mask)
    picture.resize((SIZE, SIZE), Image.LANCZOS).save(OUT)
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
