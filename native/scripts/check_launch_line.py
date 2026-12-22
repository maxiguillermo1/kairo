#!/usr/bin/env python3
"""Judges one line of the app's launch log (LaunchLog.swift): Today became usable, and the launch
read everything once before it did. `--self-test` judges planted lines, among them the one run
51174573319 wrote before the fix."""
import json
import sys


def problems(text):
    try:
        line = json.loads(text)
    except ValueError:
        return ["the line is not JSON"]
    found = []
    if not isinstance(line.get("usableMs"), int):
        found.append("no usableMs: Today never showed its day")
    if line.get("refreshes") != 1:
        found.append(f"{line.get('refreshes')} reads of everything began before Today was usable, not 1")
    return found


def self_test():
    cases = [
        ('{"v":2,"sinceProcessStartMs":982,"usableMs":1300,"refreshes":1}', True),
        # Run 51174573319, revision ee960e3, as it wrote it.
        ('{"v":2,"at":1797976983410,"app":"native","revision":"ee960e3","sinceProcessStartMs":1828,"usableMs":3478,"refreshes":2}', False),
        ('{"v":1,"sinceProcessStartMs":1333}', False),
        ('{"v":2,"sinceProcessStartMs":982,"usableMs":1300}', False),
        ("not json", False),
    ]
    wrong = [text for text, good in cases if (not problems(text)) != good]
    for text in wrong:
        print(f"check_launch_line self-test: judged wrongly: {text}")
    if wrong:
        return 1
    print(f"check_launch_line self-test: {len(cases)} planted lines judged right")
    return 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        sys.exit(self_test())
    found = problems(sys.argv[1] if len(sys.argv) > 1 else "")
    for problem in found:
        print(f"check_launch_line: {problem}")
    sys.exit(1 if found else 0)
