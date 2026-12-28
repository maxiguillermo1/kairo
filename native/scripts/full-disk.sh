#!/bin/bash
# The store on a disk with no room left, as on a full phone: a small disk is made in memory, filled,
# and Kairo is asked to save, open, copy, remove and add a photo on it (both crates' tests/full_disk.rs).
#
#   bash native/scripts/full-disk.sh
#
# Linux only, as root or with sudo: making a disk needs one of them. Elsewhere it says NOT CHECKED
# and exits 3, so nobody can take that for a pass.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"

SUDO=()
[ "$(id -u)" = 0 ] || SUDO=(sudo -n)
DISK=$(mktemp -d)
if [ "$(uname)" != Linux ] || ! "${SUDO[@]}" mount -t tmpfs -o "size=8m,mode=0777" tmpfs "$DISK" 2>/dev/null; then
  rmdir "$DISK"
  echo "NOT CHECKED: a small disk cannot be made here"
  exit 3
fi
trap '"${SUDO[@]}" umount "$DISK" && rmdir "$DISK"' EXIT

# One at a time: they share the disk. The count is held, so a run of no tests is not a pass.
KAIRO_SMALL_DISK="$DISK" cargo test -p kairo-core -p kairo-ffi --test full_disk -- --ignored --test-threads=1 2>&1 | tee "$DISK.log"
ran=$(grep -c '^test .* ok$' "$DISK.log" || true)
rm -f "$DISK.log"
[ "$ran" = 7 ] || { echo "FAILED: $ran of the 7 full-disk tests passed"; exit 1; }
