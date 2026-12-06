"""Print the longest vertical run of pure-white pixels down the Journal card column (x=150 px).

Cards (grey 248) cover that column except ~50 px gaps between cards. A run far above that
means FlashList showed blank space where cards should be.
"""
import struct
import sys

d = open(sys.argv[1], 'rb').read()
off = struct.unpack_from('<I', d, 10)[0]
w, h = struct.unpack_from('<ii', d, 18)
bpp = struct.unpack_from('<H', d, 28)[0] // 8
row = (w * bpp + 3) & ~3
H = abs(h)


def px(x, y):
    r = (H - 1 - y) if h > 0 else y
    i = off + r * row + x * bpp
    return (d[i + 2], d[i + 1], d[i])


best = cur = 0
for y in range(330, 2300):  # below the status bar, above the floating tab bar
    if min(px(150, y)) >= 253:
        cur += 1
        best = max(best, cur)
    else:
        cur = 0
print(best)
