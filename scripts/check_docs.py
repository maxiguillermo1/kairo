#!/usr/bin/env python3
"""The docs a session reads first name only files that are there.

A doc that names a file in code marks (`native/scripts/verify.sh`, `PROGRESS.md`) makes a promise a
reader acts on. This fails when one of the living docs names a file the repo does not hold.

The living docs are the ones kept true as the code changes. The records of past work (decisions,
the sync design, the audit) name files of the React Native app, which left the repo on 2026-12-26;
they say so in their first lines and are not read here.

    python3 scripts/check_docs.py              the repo's docs
    python3 scripts/check_docs.py --self-test  its own rules against planted docs
"""

import re
import subprocess
import sys
import tempfile
from pathlib import Path

LIVING = [
    "CLAUDE.md",
    "README.md",
    "AGENTS.md",
    "docs/AGENTS.md",
    "docs/ACCESSIBILITY.md",
    "docs/PRIVACY.md",
    "docs/TERMS.md",
    "docs/engineering/PROGRESS.md",
    "docs/engineering/SHIP_BAR.md",
    "docs/engineering/ACCOUNTS.md",
    "docs/engineering/BETA.md",
    "docs/engineering/REDESIGN_2026-12.md",
]

# What is in code marks and looks like a file: no spaces, and an ending a tracked file can have.
NAMED = re.compile(r"`([A-Za-z0-9_./~-]+\.(?:md|sh|py|rs|swift|yml|yaml|toml|json|sql|mjs|js|xcprivacy|plist))`")
# Made by a build or kept outside the repo, so never tracked.
NOT_TRACKED = ("~/", "native/build/", "native/target/", "native/ios/Generated/", ".git/")


def missing(root: Path, tracked: list[str], docs: list[str]) -> list[str]:
    """Each `doc: name` a living doc names that no tracked file answers to."""
    names = {Path(path).name for path in tracked}
    found = []
    for doc in docs:
        path = root / doc
        if not path.exists():
            found.append(f"{doc}: the doc itself is not there")
            continue
        for name in sorted(set(NAMED.findall(path.read_text()))):
            if name.startswith(NOT_TRACKED):
                continue
            # A full path must be that file; a bare name may be any tracked file of that name.
            whole = name.lstrip("./")
            if "/" in whole:
                there = whole in tracked or (root / doc).parent.joinpath(name).resolve().exists()
            else:
                there = whole in names
            if not there:
                found.append(f"{doc}: `{name}`")
    return found


def tracked_files(root: Path) -> list[str]:
    out = subprocess.run(["git", "ls-files"], cwd=root, check=True, capture_output=True, text=True)
    return out.stdout.split()


def self_test() -> int:
    """Planted docs: each must be judged as written here, or the check itself is broken."""
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        tracked = ["native/scripts/verify.sh", "docs/engineering/PROGRESS.md", "a.md"]
        cases = [
            ("a path that is there", "Run `native/scripts/verify.sh`.", 0),
            ("a bare name that is there", "Read `PROGRESS.md` first.", 0),
            ("a path that is not there", "Run `native/scripts/gone.sh`.", 1),
            ("a bare name that is not there", "Read `GONE.md` first.", 1),
            ("a right name under a wrong folder", "Run `scripts/verify.sh`.", 1),
            ("a build product", "The log is `native/build/reports/x.json`.", 0),
            ("words, not a file", "Use `cargo test` and `Store::open`.", 0),
        ]
        failed = 0
        for title, text, want in cases:
            (root / "a.md").write_text(text)
            got = len(missing(root, tracked, ["a.md"]))
            if got != want:
                failed += 1
                print(f"SELF-TEST FAILED: {title}: {got} found, {want} expected")
        if len(missing(root, tracked, ["not-there.md"])) != 1:
            failed += 1
            print("SELF-TEST FAILED: a living doc that is gone was not reported")
        if failed:
            return 1
        print(f"check_docs self-test: OK ({len(cases) + 1} planted docs judged)")
        return 0


def main() -> int:
    if "--self-test" in sys.argv[1:]:
        return self_test()
    root = Path(__file__).resolve().parent.parent
    found = missing(root, tracked_files(root), LIVING)
    if found:
        print("check_docs: a doc names a file that is not in the repo:")
        for line in found:
            print(f"  {line}")
        return 1
    print(f"check_docs: OK ({len(LIVING)} docs)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
