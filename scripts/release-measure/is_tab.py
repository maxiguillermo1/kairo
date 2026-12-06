"""Exit 0 if a 1206x2622 BMP shows the given Kairo tab rendered: calendar | journal (light mode)."""
import struct, sys
tab, path = sys.argv[1], sys.argv[2]
d = open(path, 'rb').read(); off = struct.unpack_from('<I', d, 10)[0]; w, h = struct.unpack_from('<ii', d, 18)
bpp = struct.unpack_from('<H', d, 28)[0] // 8; row = (w * bpp + 3) & ~3; H = abs(h)
def px(x, y):
    r = (H - 1 - y) if h > 0 else y; i = off + r * row + x * bpp; return (d[i + 2], d[i + 1], d[i])
grey = lambda p: all(244 <= c <= 251 for c in p)
white = lambda p: min(p) >= 253
def dark(x0, x1, y0, y1):
    return sum(1 for y in range(y0, y1, 2) for x in range(x0, x1, 2) if max(px(x, y)) < 90)
if tab == 'calendar':
    ok = grey(px(600, 400)) and dark(48, 428, 694, 766) > 300      # month large title on grouped canvas
elif tab == 'journal':
    ok = grey(px(150, 610)) and white(px(600, 400)) and dark(72, 420, 229, 315) > 400  # title + first card
else:
    ok = False
sys.exit(0 if ok else 1)
