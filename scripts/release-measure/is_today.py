"""Exit 0 if a 1206x2622 BMP screenshot shows Kairo's Today screen rendered (light mode).

Signal: the large "Today" title (dark pixels in its box) on an app-white background,
which rules out the splash, the blank white frame, the launch animation and the dev menu sheet.
"""
import struct
import sys

data = open(sys.argv[1], 'rb').read()
off = struct.unpack_from('<I', data, 10)[0]
w, h = struct.unpack_from('<ii', data, 18)
bpp = struct.unpack_from('<H', data, 28)[0] // 8
row = (w * bpp + 3) & ~3
bottom_up = h > 0
h = abs(h)


def px(x, y):
    r = (h - 1 - y) if bottom_up else y
    i = off + r * row + x * bpp
    b, g, rr = data[i], data[i + 1], data[i + 2]
    return rr, g, b


def white(p):
    return min(p) >= 235


# App background on both sides of the title and mid-screen below the card.
if not all(white(px(x, y)) for x, y in [(600, 260), (900, 300), (600, 1700), (1100, 1600)]):
    sys.exit(1)
dark = sum(1 for y in range(229, 315, 2) for x in range(72, 344, 2) if max(px(x, y)) < 90)
sys.exit(0 if dark > 400 else 1)
