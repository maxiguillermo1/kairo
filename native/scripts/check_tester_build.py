#!/usr/bin/env python3
"""Is what is made for Maxi's own phone left out of a built app?

    check_tester_build.py APP          0: none of it is in the app. 1: some is, or this check is stale.
    check_tester_build.py APP --owner  the control: 0 when all of it is there, as in his own build
    check_tester_build.py --self-test  against planted apps

It looks for the sentences under the owner's two switches. Not for the switches' names: Swift keeps
fifteen letters or fewer inside its instructions, not as text, so a search for "New Look" found
nothing whether or not the switch was there. A sentence reworded in the source fails the check until
it is reworded here.
"""
import sys
import tempfile
from pathlib import Path

SOURCE = Path(__file__).resolve().parent.parent / "ios/Kairo"
SENTENCES = {
    "New Look": "The redesign being worked on, on your own days.",
    "Prototype Mode": "with a made-up person's days since 2010.",
}


def problems(app, source, owner=False):
    files = [path for path in Path(app).rglob("*") if path.is_file()]
    if not files:
        return [f"there is no app at {app}"]
    code = "".join(path.read_text() for path in Path(source).rglob("*.swift"))
    built = [path.read_bytes() for path in files]
    found = []
    for name, words in SENTENCES.items():
        if words not in code:
            found.append(f"the words under {name} have changed, so this check looks for something that is nowhere")
        there = any(words.encode() in data for data in built)
        if there != owner:
            found.append(f"{name} is {'in' if there else 'not in'} it")
    return found


def self_test():
    root = Path(tempfile.mkdtemp())
    for name, text in {"source/A.swift": "\n".join(SENTENCES.values()), "stale/A.swift": "", "owner/Kairo": "\0".join(SENTENCES.values()),
                       "tester/Kairo": "code", "half/Kairo": SENTENCES["New Look"]}.items():
        (root / name).parent.mkdir(exist_ok=True)
        (root / name).write_text(text)
    cases = [("tester", "source", False, False), ("owner", "source", False, True), ("half", "source", False, True), ("tester", "stale", False, True),
             ("gone", "source", False, True), ("owner", "source", True, False), ("half", "source", True, True), ("tester", "source", True, True)]
    wrong = [case for case in cases if bool(problems(root / case[0], root / case[1], case[2])) != case[3]]
    if wrong:
        raise SystemExit(f"FAILED self-test: {wrong}")
    print(f"PASS: self-test, {len(cases)} planted apps judged right")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    elif len(sys.argv) in (2, 3) and sys.argv[2:] in ([], ["--owner"]):
        owner = sys.argv[2:] == ["--owner"]
        wrong = problems(sys.argv[1], SOURCE, owner)
        if wrong:
            raise SystemExit("FAILED: " + "; ".join(wrong))
        print("PASS: " + (" and ".join(SENTENCES)) + (" are in it" if owner else " are not in it"))
    else:
        raise SystemExit(__doc__)
