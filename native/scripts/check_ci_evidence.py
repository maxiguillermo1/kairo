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

FILE holds check runs, the whole reply or one run a line, each with a `workflow` (the file that
ran it), which GitHub's reply does not carry: --fetch adds it from each job's own run. FILE is for
planted runs; a run with no `workflow`, or no `head_sha`, is not evidence.
"""
import argparse
import json
import os
import re
import sys
import urllib.request

# A job's name as it shows on a commit. `full (...)` are native-nightly.yml's two halves; they are
# not named `screens` and `audit` alone because native-measure.yml has a `screens` job of its own.
FULL = ["full (screens)", "full (audit)"]
PUSH = ["docs", "backend", "core", "ios (smoke)"]
# The workflow each check comes from. A check of the same name from any other workflow is not it.
WORKFLOW = {
    "docs": ".github/workflows/repo.yml",
    "backend": ".github/workflows/repo.yml",
    "core": ".github/workflows/native.yml",
    "ios (smoke)": ".github/workflows/native.yml",
    "full (screens)": ".github/workflows/native-nightly.yml",
    "full (audit)": ".github/workflows/native-nightly.yml",
}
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


def ask_github(url):
    request = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "kairo-check-ci-evidence"})
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(request, timeout=30) as reply:
        return json.load(reply)


def fetch_runs(repo, sha):
    """This commit's check runs, each with the workflow file that ran it. A check run names its job
    and not its workflow, so the workflow is read from the run the job belongs to; a job whose run
    is of another commit is left without one, and so is not evidence."""
    runs, page = [], 1
    while True:
        batch = ask_github(f"https://api.github.com/repos/{repo}/commits/{sha}/check-runs?per_page=100&filter=all&page={page}")["check_runs"]
        runs += batch
        if len(batch) < 100:
            break
        page += 1
    seen = {}
    for run in runs:
        if run["name"] not in WORKFLOW:
            continue
        found = re.search(r"/actions/runs/(\d+)/", run.get("details_url") or "")
        if not found:
            continue
        number = found.group(1)
        if number not in seen:
            seen[number] = ask_github(f"https://api.github.com/repos/{repo}/actions/runs/{number}")
        if seen[number].get("head_sha") == sha:
            run["workflow"] = seen[number].get("path")
    return runs


def standing(runs, sha, name):
    """Where one check stands on this commit: (word, newest finished run that says something, runs
    not finished). A run is this commit's evidence only when it says so itself: its `head_sha` is
    this commit in full and its workflow is the one this check comes from. A run that leaves either
    out is not evidence, the same as a run of another commit."""
    mine = [run for run in runs if run.get("name") == name and run.get("head_sha") == sha and run.get("workflow") == WORKFLOW[name]]
    said = [run for run in mine if run.get("status") == "completed" and run.get("conclusion") not in SAYS_NOTHING]
    # Newest last. GitHub numbers check runs as it makes them, which orders two with one timestamp.
    said.sort(key=lambda run: (run.get("completed_at") or "", run.get("id") or 0))
    unfinished = [run for run in mine if run.get("status") != "completed"]
    # One of this commit's own that cannot be placed. It may be the newest and a failure, so nothing
    # else is taken as the last word: a finished run with no finish time, one with no number, or one
    # whose workflow is not known.
    named = [run for run in runs if run.get("name") == name and run.get("head_sha") == sha]
    if any(not run.get("workflow") for run in named):
        return "has a run whose workflow is not known", None, unfinished
    if any(not run.get("completed_at") or not run.get("id") for run in said):
        return "has a finished run that does not say when or which it was", None, unfinished
    if not mine:
        return "has no result for this commit", None, unfinished
    if not said:
        return ("is queued or running" if unfinished else "was only skipped"), None, unfinished
    last = said[-1]
    word = "passed" if last.get("conclusion") == "success" else f"ended as {last.get('conclusion')}"
    return word, last, unfinished


def nightly_problems(runs, sha):
    """Why tonight's full run is still owed. A run not finished is tonight's own and says nothing."""
    return [f"{name} {word}" for name in FULL for word, _, _ in [standing(runs, sha, name)] if word != "passed"]


def release_problems(runs, sha):
    """Why this commit may not be released. Stricter than the nightly's question: a check that is
    queued, waiting or running is not a yes, whenever it started and whatever passed before it."""
    found = []
    for name in PUSH + FULL:
        word, _, unfinished = standing(runs, sha, name)
        if unfinished:
            found.append(f"{name} is queued or running ({len(unfinished)} not finished); wait for it")
        elif word != "passed":
            found.append(f"{name} {word}")
    return found


def self_test():
    sha = "a" * 40

    made = iter(range(1, 10_000))

    def run(name, conclusion, at="2026-12-27T09:00:00Z", status="completed", head=sha, **more):
        one = {"id": next(made), "name": name, "status": status, "conclusion": conclusion, "started_at": at,
               "completed_at": at if status == "completed" else None, "head_sha": head, "workflow": WORKFLOW.get(name)}
        one.update(more)
        return one

    def without(runs, name, key):
        return [{k: v for k, v in r.items() if not (r["name"] == name and k == key)} for r in runs]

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
        "a pass that does not say which commit it is for": (without(full, FULL[1], "head_sha"), True),
        "a pass from another workflow under the same name": ([run(FULL[0], "success"), run(FULL[1], "success", workflow=".github/workflows/native-measure.yml")], True),
    }
    lost = {"workflow": None}
    release = {
        # A run that cannot be placed may be the newest one, and a failure.
        "a pass with no finish time": (push + [run(FULL[0], "success"), run(FULL[1], "success", completed_at=None)], True),
        "passed, then failed with no finish time": (push + full + [run(FULL[1], "failure", completed_at=None)], True),
        "a pass with no number": (push + [run(FULL[0], "success"), run(FULL[1], "success", id=None)], True),
        "passed, then running under a workflow not known": (push + full + [run(FULL[1], None, later, status="in_progress", **lost)], True),
        "passed, then failed under a workflow not known": (push + full + [run(FULL[1], "failure", later, **lost)], True),
        "another workflow's job of the same name failed": (push + full + [run("core", "failure", later, workflow=".github/workflows/native-measure.yml")], False),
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
        # Whose result it is must be said, not assumed.
        "a pass that does not say which commit it is for": (without(push + full, FULL[1], "head_sha"), True),
        "a pass whose commit is null": (push + [run(FULL[0], "success"), run(FULL[1], "success", head=None)], True),
        "a pass whose commit is empty": (push + [run(FULL[0], "success"), run(FULL[1], "success", head="")], True),
        "a pass whose commit is cut short": (push + [run(FULL[0], "success"), run(FULL[1], "success", head=sha[:7])], True),
        "a pass that does not say which workflow ran it": (without(push + full, FULL[1], "workflow"), True),
        "a pass from another workflow under the same name": (push + [run(FULL[0], "success"), run(FULL[1], "success", workflow=".github/workflows/native-measure.yml")], True),
        # Anything not finished is not a yes, with or without a start time.
        "passed, then queued with no start time": (push + full + [run(FULL[1], None, None, status="queued")], True),
        "passed, then running with no start time": (push + full + [run(FULL[1], None, None, status="in_progress")], True),
        "passed, then waiting": (push + full + [run("core", None, None, status="waiting")], True),
        "passed, then failed when run again": (push + full + [run(FULL[1], "failure", later)], True),
        "passed, then cancelled when run again": (push + full + [run(FULL[1], "cancelled", later)], True),
        "no Mac took it, then it passed": (push + [run(FULL[0], "success"), run(FULL[1], "cancelled"), run(FULL[1], "success", later)], False),
        "two runs at once, the newer one failed, same times": (push + [run(FULL[0], "success"), run(FULL[1], "success"), run(FULL[1], "failure")], True),
        "two runs with one time, the newer one failed, listed newest first": (push + [run(FULL[0], "success")] + [run(FULL[1], "success"), run(FULL[1], "failure")][::-1], True),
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
    if not re.fullmatch(r"[0-9a-f]{40}", given.sha):
        parser.error("--sha is the commit's full name: 40 characters, 0-9 and a-f")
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
