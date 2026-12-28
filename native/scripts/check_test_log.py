#!/usr/bin/env python3
"""A test run counts only when the tests it was meant to run actually ran.

A green "TEST SUCCEEDED" or "test result: ok" also comes from a run that ran nothing: a filter that
matched no test, a renamed suite, a target left out of the scheme. This reads a run's log and fails
when

  xcode   a UI test declared in the test sources (`func test...`) neither passed nor was an allowed
          skip, any test failed at any point (a pass on a later run does not undo it), a test started
          and never finished, a test ran that was not asked for, a test was skipped that is not on
          the allowed list, or xcodebuild's own verdict is missing or is a failure;
  cargo   any test failed, or fewer tests ran than the floor.

    check_test_log.py xcode LOG SOURCES_DIR [--skip-suite NAME ...] [--only-test SUITE/TEST ...] [--may-skip NAME ...]
    check_test_log.py cargo LOG --at-least N
    check_test_log.py names SOURCES_DIR --only-test SUITE/TEST ...
                                      a hand-written list of tests, judged with no run: exits 0 when
                                      each is declared once, 1 when the list is wrong, 2 or 3 when
                                      it could not be judged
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


def selection_problems(only_tests, every):
    """What is wrong with a hand-written list of tests, before any run: none named, one named twice,
    one the sources do not declare."""
    if not only_tests:
        return ["no test was named"]
    found = [f"{name} is named twice" for name in sorted({n for n in only_tests if only_tests.count(n) > 1})]
    found += [f"{name} was asked for and is not declared in the sources" for name in sorted(set(only_tests) - every)]
    return found


def xcode_problems(log_text, sources, skip_suites, may_skip, only_tests=()):
    if not Path(sources).is_dir():
        return [f"the UI test sources' folder is not there: {sources}"]
    want = declared(sources, skip_suites)
    if not want:
        return [f"no UI tests are declared in {sources}"]
    if only_tests:
        # The run was of these tests alone. Each must be one the sources declare, and must have run.
        wrong = selection_problems(list(only_tests), want)
        if wrong:
            return wrong
        want = set(only_tests)
    # Every result the log holds for a test, in order. The last one alone would let a failure
    # followed by a pass (a test run again) read as a clean pass.
    results, starts = {}, {}
    for suite, test, result in re.findall(r"Test Case '-\[\w+\.(\w+) (test\w*)\]' (started|passed|failed|skipped)", log_text):
        name = f"{suite}/{test}"
        if result == "started":
            starts[name] = starts.get(name, 0) + 1
        else:
            results.setdefault(name, []).append(result)
    found = []
    for name in sorted(want):
        runs = results.get(name, [])
        failures = runs.count("failed")
        if not runs:
            found.append(f"{name} started and never finished" if starts.get(name) else f"{name} never ran")
        elif failures and runs[-1] == "passed":
            found.append(f"{name} failed {failures} time{'s' if failures > 1 else ''} and passed when run again: not a clean pass")
        elif failures:
            found.append(f"{name} failed")
        elif starts.get(name, 0) > len(runs):
            found.append(f"{name} was started again and never finished")
        elif "skipped" in runs and name.split("/")[1] not in may_skip:
            found.append(f"{name} was skipped, and it is not one that may be")
    for name in sorted(set(results) | set(starts)):
        if name not in want and name.split("/")[0] not in skip_suites:
            found.append(f"{name} ran but is not {'one of the tests asked for' if only_tests else 'declared in the sources'}")
    # xcodebuild's own word. One failure anywhere in the log is a failure, whatever is said after it, and
    # a log with no verdict is a run that was cut short.
    if re.search(r"\*\* (?:[A-Z]+ )*(?:FAILED|INTERRUPTED) \*\*", log_text):
        found.append("xcodebuild's own verdict is that something failed")
    elif "** TEST SUCCEEDED **" not in log_text:
        found.append("the log has no verdict from xcodebuild: the run did not finish")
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
    # As xcodebuild prints a test: a line when it starts and a line with how it ended.
    line = "Test Case '-[KairoUITests.DayTests {0}]' started.\nTest Case '-[KairoUITests.DayTests {0}]' {1} (1.0 seconds)."
    good = "\n".join([line.format("testOne", "passed"), line.format("testTwo", "passed"), line.format("testFilmed", "skipped"), "** TEST SUCCEEDED **"])
    cases = {
        "a full run": (good, False),
        "a run of nothing": ("** TEST SUCCEEDED **", True),
        "a test that never ran": ("\n".join([line.format("testOne", "passed"), line.format("testFilmed", "skipped")]), True),
        "a failed test": (good.replace("testTwo]' passed", "testTwo]' failed"), True),
        "a skip not allowed": (good.replace("testTwo]' passed", "testTwo]' skipped"), True),
        # One test run more than once: every result counts, not the last one.
        "a failure and then a pass": (good.replace(line.format("testTwo", "passed"), line.format("testTwo", "failed") + "\n" + line.format("testTwo", "passed")), True),
        "two failures and then a pass": (good.replace(line.format("testTwo", "passed"), "\n".join([line.format("testTwo", "failed")] * 2 + [line.format("testTwo", "passed")])), True),
        "a pass and then a failure": (good.replace(line.format("testTwo", "passed"), line.format("testTwo", "passed") + "\n" + line.format("testTwo", "failed")), True),
        "the same pass twice": (good + "\n" + line.format("testOne", "passed"), False),
        "a test that started and never finished": (good.replace(line.format("testTwo", "passed"), "Test Case '-[KairoUITests.DayTests testTwo]' started."), True),
        "a test that passed, started again and never finished": (good + "\nTest Case '-[KairoUITests.DayTests testTwo]' started.", True),
        "a test under a new name": (good.replace("testTwo]' passed", "testTwoRenamed]' passed"), True),
        "xcodebuild said the run failed": (good.replace("** TEST SUCCEEDED **", "** TEST FAILED **"), True),
        "a build that failed before a test run that passed": ("** BUILD FAILED **\n" + good, True),
        "a run that was interrupted": (good + "\n** BUILD INTERRUPTED **", True),
        "a test nobody declared started and never finished": (good + "\nTest Case '-[KairoUITests.DayTests testStray]' started.", True),
        "a log cut short": (good.replace("\n** TEST SUCCEEDED **", ""), True),
        "an empty log": ("", True),
    }
    wrong = []
    for name, (log, should_fail) in cases.items():
        problems = xcode_problems(log, sources, {"FluidityTests"}, {"testFilmed"})
        if bool(problems) != should_fail:
            wrong.append(f"xcode, {name}: {'missed' if should_fail else 'flagged'} {problems}")
    done = "\n** TEST SUCCEEDED **"
    picked = {
        "the picked test ran": (line.format("testOne", "passed") + done, ["DayTests/testOne"], False),
        "the picked test never ran": (line.format("testTwo", "passed") + done, ["DayTests/testOne"], True),
        "one of two picked never ran": (line.format("testOne", "passed") + done, ["DayTests/testOne", "DayTests/testTwo"], True),
        "a picked test that is not declared": (line.format("testOne", "passed") + done, ["DayTests/testGone"], True),
        "a picked test failed": (line.format("testOne", "failed") + done, ["DayTests/testOne"], True),
        "a picked test named twice": (line.format("testOne", "passed") + done, ["DayTests/testOne", "DayTests/testOne"], True),
        "a picked test failed and then passed": (line.format("testOne", "failed") + "\n" + line.format("testOne", "passed") + done, ["DayTests/testOne"], True),
        "a test nobody picked ran": (line.format("testOne", "passed") + "\n" + line.format("testTwo", "passed") + done, ["DayTests/testOne"], True),
    }
    if not xcode_problems(good, sources + "-gone", set(), {"testFilmed"}):
        wrong.append("xcode, a sources folder that is not there: missed")
    # A list of names on its own, before any run (`names`): 0 is a good list, 1 a bad one.
    lists = {
        "a good list": (["DayTests/testOne", "DayTests/testTwo"], 0),
        "a name that is not a test": (["DayTests/testOne", "DayTests/testGone"], 1),
        "a name twice": (["DayTests/testOne", "DayTests/testOne"], 1),
        "no names": ([], 1),
    }
    for name, (only, code) in lists.items():
        if names_exit(sources, only, quiet=True) != code:
            wrong.append(f"names, {name}: did not exit {code}")
    if names_exit(sources + "-gone", ["DayTests/testOne"], quiet=True) != 2:
        wrong.append("names, a sources folder that is not there: did not exit 2")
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
    print(f"PASS: self-test, {len(cases) + len(picked) + 1 + 4} planted logs and {len(lists) + 1} planted lists judged right")


def names_exit(sources, only_tests, quiet=False):
    """Judges a hand-written list of tests against the sources, with no log. 0: every name is a
    declared test, once. 1: the list is wrong. 2: the sources could not be read, so nothing was judged."""
    say = (lambda *_: None) if quiet else print
    if not Path(sources).is_dir():
        say(f"CANNOT CHECK: the UI test sources' folder is not there: {sources}")
        return 2
    every = declared(sources, set())
    if not every:
        say(f"CANNOT CHECK: no UI tests are declared in {sources}")
        return 2
    wrong = selection_problems(list(only_tests), every)
    if wrong:
        say("INVALID: the list of tests is wrong:\n  " + "\n  ".join(wrong))
        return 1
    say(f"OK: {len(only_tests)} tests named, each declared in the sources")
    return 0


def main(args):
    if args == ["--self-test"]:
        return self_test()
    if args[:1] == ["names"]:
        parser = argparse.ArgumentParser(prog="check_test_log.py names")
        parser.add_argument("sources")
        parser.add_argument("--only-test", action="append", default=[])
        given = parser.parse_args(args[1:])
        try:
            code = names_exit(given.sources, given.only_test)
        except Exception as error:  # a fault in this checker is not a verdict on the list
            print(f"CANNOT CHECK: {type(error).__name__}: {error}")
            code = 3
        sys.exit(code)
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
        # A skip is not a pass, so it is not counted as one: 41 "ran" was 40 passed and one skipped.
        left_out = len(set(re.findall(r"Test Case '-\[\w+\.(\w+ test\w*)\]' skipped", text)))
        print(f"PASS: every UI test this run was for ran ({ran - left_out} passed, {left_out} skipped by design)")
    else:
        problems, ran = cargo_problems(text, given.at_least)
        if problems:
            raise SystemExit("FAILED: " + "; ".join(problems))
        print(f"PASS: cargo test, {ran} tests, none failed")


if __name__ == "__main__":
    main(sys.argv[1:])
