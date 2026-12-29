# One line for each touch the calendar was given, from the lines `TouchReader`'s Ear writes: when it began
# and where, how many moves came and the longest wait between two, how far it had gone after half a second,
# what was recognized and how it ended. A touch is about a hundred lines there, and keeping only the last
# of those lost the one that mattered on 2026-12-29.
function say() {
  if (!open) return
  printf "%s began x %d y %d; %d moves, longest wait %d ms; %d pt after 0.5 s; %s; %s at x %d y %d after %d ms\n", \
    at, x, y, moves, wait * 1000, half, swipe == "" ? "NO SWIPE" : swipe, how == "" ? "never ended, last" : how, lastx, lasty, (last - first) * 1000
  open = 0
}
$3 != "HEARD" { next }
$4 == "began" {
  say()
  open = 1; at = $1 " " $2; first = last = $6; x = lastx = $10; y = lasty = $12
  moves = wait = half = 0; swipe = how = ""
}
$4 == "a" && open { swipe = sprintf("swipe %d after %d ms", $6, ($8 - first) * 1000) }
($4 == "moved" || $4 == "ended" || $4 == "cancelled") && open {
  if ($6 - last > wait) wait = $6 - last
  last = $6; lastx = $10; lasty = $12
  if (last - first <= 0.5) half = lastx - x
  if ($4 == "moved") moves++; else how = $4
}
END { say() }
