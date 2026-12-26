#!/usr/bin/env python3
"""A test run counts only when the tests it was meant to run actually ran.

A green "TEST SUCCEEDED" or "test result: ok" also comes from a run that ran nothing: a filter that
matched no test, a renamed suite, a target left out of the scheme. This reads a run's log and fails
when

  xcode   a UI test declared in the test sources (`func test...`) neither passed nor was an allowed
          skip, any test failed, or a test was skipped that is not on the allowed list;
  cargo   any test failed, or fewer tests ran than the floor.

    check_test_log.py xcode LOG SOURCES_DIR [--skip-suite NAME ...] [--only-test SUITE/TEST ...] [--may-skip NAME ...]
    check_test_log.py cargo LOG --at-least N
    check_test_log.py --self-test     the rules against planted logs
"""
import argparse
import re
import sys
import tempfile
from pathlib import Path


def declared(sources, skip_suites):
    """Every `func test...` in the UI test sources, as "Suite/test", leaving out whole suites."""
    found = set()
    for path in sorted(Path(sources).glob("*.swift")):
        suite = None
        for line in path.read_text().splitlines():
            head = re.match(r"\s*(?:final\s+)?class\s+(\w+)\s*:\s*XCTestCase", line)
            if head:
                suite = head.group(1)
            test = re.match(r"\s*func\s+(test\w*)\s*\(", line)
            if test and suite and suite not in skip_suites:
                found.add(f"{suite}/{test.group(1)}")
    return found


def xcode_problems(log_text, sources, skip_suites, may_skip, only_tests=()):
    want = declared(sources, skip_suites)
    if not want:
        return [f"no UI tests are declared in {sources}"]
    if only_tests:
        # The run was of these tests alone. Each must be one the sources declare, and must have run.
        unknown = sorted(set(only_tests) - want)
        if unknown:
            return [f"{name} was asked for and is not declared in the sources" for name in unknown]
        want = set(only_tests)
    outcome = {}
    for suite, test, result in re.findall(r"Test Case '-\[\w+\.(\w+) (test\w*)\]' (passed|failed|skipped)", log_text):
        outcome[f"{suite}/{test}"] = result
    found = []
    for name in sorted(want):
        result = outcome.get(name)
        if result is None:
            found.append(f"{name} never ran")
        elif result == "failed":
            found.append(f"{name} failed")
        elif result == "skipped" and name.split("/")[1] not in may_skip:
            found.append(f"{name} was skipped, and it is not one that may be")
    for name, result in sorted(outcome.items()):
        if name not in want and name.split("/")[0] not in skip_suites:
            found.append(f"{name} ran but is not {'one of the tests asked for' if only_tests else 'declared in the sources'}")
    return found


def cargo_problems(log_text, at_least):
    ran = failed = 0
    for passed, failures in re.findall(r"test result: \w+\. (\d+) passed; (\d+) failed", log_text):
        ran += int(passed)
        failed += int(failures)
    found = []
    if failed:
        found.append(f"{failed} tests failed")
    if ran < at_least:
        found.append(f"{ran} tests passed, fewer than the {at_least} this run must have")
    return found, ran


def self_test():
    sources = tempfile.mkdtemp()
    Path(sources, "DayTests.swift").write_text(
        "final class DayTests: XCTestCase {\n func testOne() {}\n func testTwo() {}\n func testFilmed() {}\n}\n"
        "final class FluidityTests: XCTestCase {\n func testSpeed() {}\n}\n"
    )
    line = "Test Case '-[KairoUITests.DayTests {}]' {} (1.0 seconds)."
    good = "\n".join([line.format("testOne", "passed"), line.format("testTwo", "passed"), line.format("testFilmed", "skipped")])
    cases = {
        "a full run": (good, False),
        "a run of nothing": ("** TEST SUCCEEDED **", True),
        "a test that never ran": ("\n".join([line.format("testOne", "passed"), line.format("testFilmed", "skipped")]), True),
        "a failed test": (good.replace("testTwo]' passed", "testTwo]' failed"), True),
        "a skip not allowed": (good.replace("testTwo]' passed", "testTwo]' skipped"), True),
    }
    wrong = []
    for name, (log, should_fail) in cases.items():
        problems = xcode_problems(log, sources, {"FluidityTests"}, {"testFilmed"})
        if bool(problems) != should_fail:
            wrong.append(f"xcode, {name}: {'missed' if should_fail else 'flagged'} {problems}")
    picked = {
        "the picked test ran": (line.format("testOne", "passed"), ["DayTests/testOne"], False),
        "the picked test never ran": (line.format("testTwo", "passed"), ["DayTests/testOne"], True),
        "one of two picked never ran": (line.format("testOne", "passed"), ["DayTests/testOne", "DayTests/testTwo"], True),
        "a picked test that is not declared": (line.format("testOne", "passed"), ["DayTests/testGone"], True),
        "a picked test failed": (line.format("testOne", "failed"), ["DayTests/testOne"], True),
    }
    for name, (log, only, should_fail) in picked.items():
        problems = xcode_problems(log, sources, set(), {"testFilmed"}, only)
        if bool(problems) != should_fail:
            wrong.append(f"xcode, {name}: {'missed' if should_fail else 'flagged'} {problems}")
    for name, (log, floor, should_fail) in {
        "enough": ("test result: ok. 120 passed; 0 failed\ntest result: ok. 66 passed; 0 failed", 180, False),
        "too few": ("test result: ok. 0 passed; 0 failed", 180, True),
        "a failure": ("test result: FAILED. 185 passed; 1 failed", 180, True),
        "no lines": ("", 1, True),
    }.items():
        problems, _ = cargo_problems(log, floor)
        if bool(problems) != should_fail:
            wrong.append(f"cargo, {name}: {'missed' if should_fail else 'flagged'} {problems}")
    if wrong:
        raise SystemExit("FAILED self-test:\n  " + "\n  ".join(wrong))
    print(f"PASS: self-test, {len(cases) + len(picked) + 4} planted logs judged right")


def main(args):
    if args == ["--self-test"]:
        return self_test()
    parser = argparse.ArgumentParser(usage=__doc__)
    parser.add_argument("kind", choices=["xcode", "cargo"])
    parser.add_argument("log")
    parser.add_argument("sources", nargs="?")
    parser.add_argument("--skip-suite", action="append", default=[])
    parser.add_argument("--may-skip", action="append", default=[])
    parser.add_argument("--only-suite", action="append", default=[], help="the run was of these suites alone")
    parser.add_argument("--only-test", action="append", default=[], help="the run was of these tests alone, as Suite/test")
    parser.add_argument("--at-least", type=int, default=1)
    given = parser.parse_args(args)
    text = Path(given.log).read_text(errors="replace")
    if given.kind == "xcode":
        if not given.sources:
            parser.error("xcode needs the UI test sources' folder")
        skipped = set(given.skip_suite)
        if given.only_suite:
            # Every other suite the sources declare was left out on purpose. A suite added later is
            # left out too, and runs in whichever half does not name its suites.
            every = {name.split("/")[0] for name in declared(given.sources, set())}
            unknown = set(given.only_suite) - every
            if unknown:
                print(f"FAIL: no such suite in {given.sources}: {sorted(unknown)}")
                sys.exit(1)
            skipped |= every - set(given.only_suite)
        problems = xcode_problems(text, given.sources, skipped, set(given.may_skip), given.only_test)
        if problems:
            raise SystemExit("FAILED: the UI test run is not complete:\n  " + "\n  ".join(problems))
        ran = len(given.only_test) if given.only_test else len(declared(given.sources, skipped))
        print(f"PASS: every UI test this run was for ran ({ran})")
    else:
        problems, ran = cargo_problems(text, given.at_least)
        if problems:
            raise SystemExit("FAILED: " + "; ".join(problems))
        print(f"PASS: cargo test, {ran} tests, none failed")


if __name__ == "__main__":
    main(sys.argv[1:])
