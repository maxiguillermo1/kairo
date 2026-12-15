#!/usr/bin/env python3
"""Every entitlement Kairo asks for is one the signing profile Xcode makes by itself can hold.

`phone.sh` and `testflight.sh` sign with Xcode's automatic profile. An entitlement that profile
can't carry fails the phone build, which CI never sees because the Simulator build isn't signed.
That happened with `com.apple.developer.default-data-protection` set to "complete unless open"
(2026-12-14): the automatic profile carries only "complete". This check fails in CI instead.

Run with --self-test to check the rules against planted files.
"""
import plistlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = [ROOT / "ios/Kairo/Kairo.entitlements", ROOT / "ios/KairoWidgets/KairoWidgets.entitlements"]

# Keys the automatic profile has carried on Maxi's team, each with the values it accepted.
ALLOWED = {
    "com.apple.developer.healthkit": lambda v: v is True,
    "com.apple.developer.healthkit.access": lambda v: v == [],
    "com.apple.security.application-groups": lambda v: v == ["group.com.maxiguillermo.kairo.native"],
}


def problems(entitlements: dict) -> list[str]:
    found = []
    for key, value in entitlements.items():
        rule = ALLOWED.get(key)
        if rule is None:
            found.append(f"{key} is not one the automatic profile is known to carry")
        elif not rule(value):
            found.append(f"{key} has {value!r}, which the automatic profile is not known to carry")
    return found


def self_test() -> int:
    cases = [
        ({"com.apple.security.application-groups": ["group.com.maxiguillermo.kairo.native"]}, 0),
        ({"com.apple.developer.healthkit": True, "com.apple.developer.healthkit.access": []}, 0),
        ({"com.apple.developer.default-data-protection": "NSFileProtectionCompleteUnlessOpen"}, 1),
        ({"com.apple.security.application-groups": ["group.someone.else"]}, 1),
        ({"com.apple.developer.healthkit": False}, 1),
    ]
    failed = 0
    for entitlements, want in cases:
        got = len(problems(entitlements))
        if got != want:
            failed += 1
            print(f"self-test: {entitlements} gave {got} problems, wanted {want}")
    print("self-test passed" if not failed else f"self-test: {failed} case(s) wrong")
    return 1 if failed else 0


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()
    bad = 0
    for path in FILES:
        with path.open("rb") as handle:
            for problem in problems(plistlib.load(handle)):
                bad += 1
                print(f"{path.relative_to(ROOT)}: {problem}")
    if bad:
        print("Add the key to ALLOWED only after phone.sh has signed a build with it.")
        return 1
    print(f"entitlements: {len(FILES)} files, every key signable by the automatic profile")
    return 0


if __name__ == "__main__":
    sys.exit(main())
