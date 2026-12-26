#!/usr/bin/env python3
"""Has GitHub verified this exact revision? Answers from the revision's own check runs, never from
its age and never from another revision's results.

    check_ci_evidence.py nightly (FILE | --fetch OWNER/REPO) --sha SHA
        0: every UI test and the accessibility audit have passed on this revision, so a night
           with no new commit has nothing to add.
        1: they have not (never ran, failed, cancelled, no Mac took them, or only skipped).
    check_ci_evidence.py release (FILE | --fetch OWNER/REPO) --sha SHA
        0: every check a release needs passed on this revision, and none of them is running again.
        1: one is missing, failed, cancelled, skipped or still running. Each is named.
    Either: 2 when the answer could not be worked out (GitHub not reached, a file that is not check
    runs). A caller treats 2 as "not verified".
    check_ci_evidence.py --self-test    the rules against planted check runs

FILE holds check runs as GitHub's API gives them: the whole reply, or one run a line
(`gh api --paginate ".../commits/SHA/check-runs?per_page=100&filter=all" --jq '.check_runs[]'`).
"""
import argparse
import json
import os
import sys
import urllib.request

# A job's name as it shows on a commit. `full (...)` are native-nightly.yml's two halves; they are
# not named `screens` and `audit` alone because native-measure.yml has a `screens` job of its own.
FULL = ["full (screens)", "full (audit)"]
PUSH = ["docs", "backend", "core", "ios (smoke)"]
# A run that says nothing about the code: it was told not to run.
SAYS_NOTHING = {"skipped", "neutral"}


def read_runs(text):
    text = text.strip()
    if not text:
        return []
    try:
        whole = json.loads(text)
        runs = whole["check_runs"] if isinstance(whole, dict) else whole
    except json.JSONDecodeError:
        runs = [json.loads(line) for line in text.splitlines() if line.strip()]
    if not isinstance(runs, list) or any(not isinstance(run, dict) or "name" not in run for run in runs):
        raise ValueError("this is not a list of check runs")
    return runs


def fetch_runs(repo, sha):
    runs, page = [], 1
    while True:
        request = urllib.request.Request(
            f"https://api.github.com/repos/{repo}/commits/{sha}/check-runs?per_page=100&filter=all&page={page}",
            headers={"Accept": "application/vnd.github+json", "User-Agent": "kairo-check-ci-evidence"},
        )
        token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
        if token:
            request.add_header("Authorization", f"Bearer {token}")
        with urllib.request.urlopen(request, timeout=30) as reply:
            batch = json.load(reply)["check_runs"]
        runs += batch
        if len(batch) < 100:
            return runs
        page += 1


def standing(runs, sha, name):
    """Where one check stands on this revision: (word, newest run that says something). Runs of
    another revision are not this revision's evidence and are left out."""
    mine = [run for run in runs if run["name"] == name and run.get("head_sha", sha) == sha]
    said = [run for run in mine if run.get("status") == "completed" and run.get("conclusion") not in SAYS_NOTHING]
    said.sort(key=lambda run: run.get("completed_at") or "")
    running = [run for run in mine if run.get("status") != "completed"]
    if not mine:
        return "has no result for this revision", None, running
    if not said:
        return ("is still running" if running else "was only skipped"), None, running
    last = said[-1]
    word = "passed" if last.get("conclusion") == "success" else f"ended as {last.get('conclusion')}"
    return word, last, running


def nightly_problems(runs, sha):
    """Why tonight's full run is still owed. A run in progress is tonight's own and says nothing."""
    return [f"{name} {word}" for name in FULL for word, _, _ in [standing(runs, sha, name)] if word != "passed"]


def release_problems(runs, sha):
    found = []
    for name in PUSH + FULL:
        word, last, running = standing(runs, sha, name)
        if word != "passed":
            found.append(f"{name} {word}")
        elif any((run.get("started_at") or "") > (last.get("completed_at") or "") for run in running):
            # It passed, and is being run again: the newer answer is the one that counts.
            found.append(f"{name} passed and is running again; wait for that run")
    return found


def self_test():
    sha = "a" * 40

    def run(name, conclusion, at="2026-12-27T09:00:00Z", status="completed", head=sha):
        return {"name": name, "status": status, "conclusion": conclusion, "started_at": at, "completed_at": at if status == "completed" else None, "head_sha": head}

    full = [run(name, "success") for name in FULL]
    push = [run(name, "success") for name in PUSH]
    later = "2026-12-28T09:00:00Z"
    nightly = {
        "both halves passed": (full, False),
        "no check runs at all": ([], True),
        "an old commit that never ran in full": (push, True),
        "a half failed": ([run(FULL[0], "success"), run(FULL[1], "failure")], True),
        "a half was cancelled": ([run(FULL[0], "success"), run(FULL[1], "cancelled")], True),
        "a half timed out": ([run(FULL[0], "success"), run(FULL[1], "timed_out")], True),
        "both halves only skipped": ([run(name, "skipped") for name in FULL], True),
        "passed, then skipped on a later night": (full + [run(name, "skipped", later) for name in FULL], False),
        "passed, then failed when run again": (full + [run(FULL[1], "failure", later)], True),
        "failed, then passed when run again": ([run(FULL[0], "success"), run(FULL[1], "failure"), run(FULL[1], "success", later)], False),
        "a newer failure listed before the older pass": ([run(FULL[0], "success"), run(FULL[1], "failure", later), run(FULL[1], "success")], True),
        "a newer pass listed before the older failure": ([run(FULL[0], "success"), run(FULL[1], "success", later), run(FULL[1], "failure")], False),
        "the passes belong to another revision": ([run(name, "success", head="b" * 40) for name in FULL], True),
        "the screenshots job passed, not the UI tests": ([run("screens", "success"), run("audit", "success")], True),
        "tonight's own run is in progress": (full + [run(name, None, later, status="queued") for name in FULL], False),
        "only tonight's own run, in progress": ([run(name, None, later, status="in_progress") for name in FULL], True),
    }
    release = {
        "everything passed": (push + full, False),
        "the Mac smoke job is queued": ([r for r in push if r["name"] != "ios (smoke)"] + [run("ios (smoke)", None, status="queued")] + full, True),
        "the Mac smoke job failed": ([r for r in push if r["name"] != "ios (smoke)"] + [run("ios (smoke)", "failure")] + full, True),
        "Linux passed and nothing else ran": ([run("core", "success")], True),
        "no full run on this revision": (push, True),
        "a full half was cancelled": (push + [run(FULL[0], "success"), run(FULL[1], "cancelled")], True),
        "everything passed on another revision": ([run(name, "success", head="b" * 40) for name in PUSH + FULL], True),
        "a check passed and is running again": (push + full + [run("core", None, later, status="in_progress")], True),
        "passed, then skipped on a later night": (push + full + [run(name, "skipped", later) for name in FULL], False),
        "a docs-only commit: no core or smoke result": ([r for r in push if r["name"] in ("docs", "backend")] + full, True),
    }
    wrong = []
    for rules, cases in ((nightly_problems, nightly), (release_problems, release)):
        for name, (runs, should_fail) in cases.items():
            problems = rules(runs, sha)
            if bool(problems) != should_fail:
                wrong.append(f"{rules.__name__}, {name}: {'missed' if should_fail else 'flagged'} {problems}")
    for name, text in {"one run a line": "\n".join(json.dumps(r) for r in full), "the whole reply": json.dumps({"total_count": 2, "check_runs": full})}.items():
        if nightly_problems(read_runs(text), sha):
            wrong.append(f"reading {name}: lost the runs")
    try:
        read_runs('{"message": "Not Found"}')
        wrong.append("a reply that is not check runs was read as check runs")
    except (ValueError, KeyError):
        pass
    if wrong:
        raise SystemExit("FAILED self-test:\n  " + "\n  ".join(wrong))
    print(f"PASS: self-test, {len(nightly) + len(release) + 3} planted sets of check runs judged right")


def main(args):
    if args == ["--self-test"]:
        return self_test()
    parser = argparse.ArgumentParser(usage=__doc__)
    parser.add_argument("kind", choices=["nightly", "release"])
    parser.add_argument("file", nargs="?")
    parser.add_argument("--fetch", metavar="OWNER/REPO")
    parser.add_argument("--sha", required=True)
    given = parser.parse_args(args)
    if len(given.sha) != 40:
        parser.error("--sha is the full 40-character revision")
    if bool(given.file) == bool(given.fetch):
        parser.error("give a FILE of check runs or --fetch OWNER/REPO, one of them")
    try:
        runs = fetch_runs(given.fetch, given.sha) if given.fetch else read_runs(open(given.file).read())
    except Exception as error:  # not reached, not check runs: no answer, which is not a yes
        print(f"CANNOT CHECK: {type(error).__name__}: {error}")
        sys.exit(2)
    problems = (nightly_problems if given.kind == "nightly" else release_problems)(runs, given.sha)
    short = given.sha[:7]
    if problems:
        what = "has not passed every UI test and the audit" if given.kind == "nightly" else "is not verified for a release"
        print(f"NOT VERIFIED: {short} {what}:\n  " + "\n  ".join(problems))
        sys.exit(1)
    print(f"VERIFIED: {short} passed {', '.join(FULL if given.kind == 'nightly' else PUSH + FULL)}")


if __name__ == "__main__":
    main(sys.argv[1:])
