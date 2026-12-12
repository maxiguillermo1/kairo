#!/usr/bin/env python3
"""Gate 4: the built app declares every required reason API category its binary calls.

App Store Connect refuses an upload whose binary references a required reason API with no reason in
the app's privacy manifest. This reads the manifest inside the built .app, the one that ships, and the
undefined symbols of the app's own binaries, and fails when a symbol's category is not declared or a
declared reason is not one Apple lists for that category.

    check_privacy_manifest.py <Kairo.app>             a built app (needs nm, so a Mac)
    check_privacy_manifest.py --self-test             the rules against planted cases (any machine)

A category the manifest declares and no symbol asks for is reported, not failed: Objective-C and
Swift reach some of these APIs by message, which leaves no symbol to find.
"""
import plistlib
import subprocess
import sys
from pathlib import Path

# The C symbols and Objective-C classes Apple lists per category ("Describing use of required
# reason API"). Reason codes per category are the ones that page's keys accept.
CATEGORIES = {
    "NSPrivacyAccessedAPICategoryFileTimestamp": {
        "symbols": {"stat", "fstat", "lstat", "fstatat", "getattrlist", "getattrlistbulk", "fgetattrlist", "getattrlistat"},
        "reasons": {"DDA9.1", "C617.1", "3B52.1", "0A2A.1"},
    },
    "NSPrivacyAccessedAPICategorySystemBootTime": {
        "symbols": {"mach_absolute_time"},
        "reasons": {"35F9.1", "8FFB.1", "3D61.1"},
    },
    "NSPrivacyAccessedAPICategoryDiskSpace": {
        "symbols": {"statfs", "fstatfs", "statvfs", "fstatvfs", "getattrlist", "fgetattrlist", "getattrlistat"},
        "reasons": {"85F4.1", "E174.1", "7D9E.1", "B728.1"},
    },
    "NSPrivacyAccessedAPICategoryUserDefaults": {
        "symbols": {"OBJC_CLASS_$_NSUserDefaults"},
        "reasons": {"CA92.1", "1C8F.1", "C56D.1", "AC6B.1"},
    },
    "NSPrivacyAccessedAPICategoryActiveKeyboards": {
        "symbols": set(),
        "reasons": {"3EC4.1", "54BD.1"},
    },
}
# Reasons only a third-party SDK may give. Kairo's own app may not.
SDK_ONLY = {"0A2A.1", "C56D.1"}


def symbol_name(line):
    """`nm -u` prints one undefined symbol a line, with a leading underscore and sometimes a `$VARIANT`."""
    name = line.strip().split()[-1] if line.strip() else ""
    name = name[1:] if name.startswith("_") else name
    if name.startswith("OBJC_CLASS_$_"):
        return name
    return name.split("$", 1)[0]


def problems(manifest, symbols):
    """Every way the manifest fails to cover the symbols. Empty when it covers them."""
    found = []
    if manifest.get("NSPrivacyTracking") is not False:
        found.append("NSPrivacyTracking is not false")
    declared = {}
    for entry in manifest.get("NSPrivacyAccessedAPITypes", []):
        declared.setdefault(entry.get("NSPrivacyAccessedAPIType"), set()).update(entry.get("NSPrivacyAccessedAPITypeReasons", []))
    for category, reasons in declared.items():
        if category not in CATEGORIES:
            found.append(f"{category} is not a required reason API category")
            continue
        if not reasons:
            found.append(f"{category} is declared with no reason")
        for reason in sorted(reasons - CATEGORIES[category]["reasons"]):
            found.append(f"{reason} is not a reason Apple lists for {category}")
        for reason in sorted(reasons & SDK_ONLY):
            found.append(f"{reason} is a reason only a third-party SDK may give")
    for category, rules in CATEGORIES.items():
        used = sorted(rules["symbols"] & symbols)
        if not used:
            continue
        # getattrlist and its kin read timestamps and disk space alike: either category covers them.
        shared = [name for name in used if sum(name in other["symbols"] for other in CATEGORIES.values()) > 1]
        covered_elsewhere = shared == used and any(
            other in declared for other, other_rules in CATEGORIES.items() if other != category and set(used) <= other_rules["symbols"]
        )
        if category not in declared and not covered_elsewhere:
            found.append(f"the binary calls {', '.join(used)} and {category} is not declared")
    return found


def unused(manifest, symbols):
    declared = [entry.get("NSPrivacyAccessedAPIType") for entry in manifest.get("NSPrivacyAccessedAPITypes", [])]
    return [category for category in declared if category in CATEGORIES and not (CATEGORIES[category]["symbols"] & symbols)]


def app_symbols(app):
    binaries = [app / app.stem] + sorted(app.glob("*.dylib")) + sorted(app.glob("Frameworks/*.framework/*"))
    symbols = set()
    for binary in binaries:
        if not binary.is_file():
            continue
        listed = subprocess.run(["nm", "-u", str(binary)], capture_output=True, text=True)
        if listed.returncode != 0:
            continue
        symbols.update(symbol_name(line) for line in listed.stdout.splitlines())
    return symbols


def self_test():
    full = {
        "NSPrivacyTracking": False,
        "NSPrivacyAccessedAPITypes": [
            {"NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategoryFileTimestamp", "NSPrivacyAccessedAPITypeReasons": ["C617.1", "3B52.1"]},
            {"NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategoryUserDefaults", "NSPrivacyAccessedAPITypeReasons": ["CA92.1"]},
            {"NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategorySystemBootTime", "NSPrivacyAccessedAPITypeReasons": ["35F9.1"]},
            {"NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategoryDiskSpace", "NSPrivacyAccessedAPITypeReasons": ["E174.1"]},
        ],
    }
    lines = ["                 U _fstat", "_stat$INODE64", "_mach_absolute_time", "_fstatfs", "_OBJC_CLASS_$_NSUserDefaults", "_malloc", "_swift_retain", ""]
    symbols = {symbol_name(line) for line in lines}
    assert symbols >= {"fstat", "stat", "mach_absolute_time", "fstatfs", "OBJC_CLASS_$_NSUserDefaults"}, symbols
    assert problems(full, symbols) == [], problems(full, symbols)

    def without(category):
        return {**full, "NSPrivacyAccessedAPITypes": [e for e in full["NSPrivacyAccessedAPITypes"] if e["NSPrivacyAccessedAPIType"] != category]}

    def with_reasons(category, reasons):
        return {
            **full,
            "NSPrivacyAccessedAPITypes": [
                {**e, "NSPrivacyAccessedAPITypeReasons": reasons} if e["NSPrivacyAccessedAPIType"] == category else e
                for e in full["NSPrivacyAccessedAPITypes"]
            ],
        }

    planted = {
        "a category the binary calls is missing": without("NSPrivacyAccessedAPICategoryDiskSpace"),
        "file timestamps missing": without("NSPrivacyAccessedAPICategoryFileTimestamp"),
        "user defaults missing": without("NSPrivacyAccessedAPICategoryUserDefaults"),
        "boot time missing": without("NSPrivacyAccessedAPICategorySystemBootTime"),
        "a reason from another category": with_reasons("NSPrivacyAccessedAPICategoryDiskSpace", ["C617.1"]),
        "a reason only an SDK may give": with_reasons("NSPrivacyAccessedAPICategoryFileTimestamp", ["0A2A.1"]),
        "a category with no reason": with_reasons("NSPrivacyAccessedAPICategoryUserDefaults", []),
        "tracking on": {**full, "NSPrivacyTracking": True},
        "tracking not said": {k: v for k, v in full.items() if k != "NSPrivacyTracking"},
        "a category that does not exist": {**full, "NSPrivacyAccessedAPITypes": full["NSPrivacyAccessedAPITypes"] + [{"NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategoryClock", "NSPrivacyAccessedAPITypeReasons": ["35F9.1"]}]},
    }
    for name, manifest in planted.items():
        assert problems(manifest, symbols), f"missed: {name}"
    # getattrlist reads timestamps and disk space: one of the two declared covers it, neither does not.
    assert problems(without("NSPrivacyAccessedAPICategoryDiskSpace"), {"getattrlist"}) == []
    both_gone = {**full, "NSPrivacyAccessedAPITypes": full["NSPrivacyAccessedAPITypes"][1:3]}
    assert problems(both_gone, {"getattrlist"}), "missed: getattrlist with neither category"
    # A binary that calls none of them needs none, and a declared one nothing calls is only reported.
    assert problems({"NSPrivacyTracking": False}, {"malloc"}) == []
    assert unused(full, {"malloc"}) == [e["NSPrivacyAccessedAPIType"] for e in full["NSPrivacyAccessedAPITypes"]]
    # The manifest in the repo covers what the built app was measured to call (Native run
    # 48961460746), and would not cover a boot time call, which the app does not make.
    repo = Path(__file__).resolve().parent.parent / "ios" / "Kairo" / "PrivacyInfo.xcprivacy"
    with open(repo, "rb") as file:
        shipped = plistlib.load(file)
    measured = {"stat", "fstat", "fstatfs", "OBJC_CLASS_$_NSUserDefaults", "malloc"}
    assert problems(shipped, measured) == [], problems(shipped, measured)
    assert unused(shipped, measured) == []
    assert problems(shipped, measured | {"mach_absolute_time"})
    print(f"check_privacy_manifest: self-test OK ({len(planted) + 1} planted manifests each fail)")


def main(argv):
    if argv == ["--self-test"]:
        self_test()
        return 0
    if len(argv) != 1:
        print(__doc__)
        return 2
    app = Path(argv[0])
    shipped = app / "PrivacyInfo.xcprivacy"
    if not shipped.is_file():
        print(f"FAILED: {app.name} has no PrivacyInfo.xcprivacy inside it")
        return 1
    with open(shipped, "rb") as file:
        manifest = plistlib.load(file)
    symbols = app_symbols(app)
    if not symbols:
        print(f"FAILED: nm read no symbols from {app.name}")
        return 1
    found = problems(manifest, symbols)
    for category in unused(manifest, symbols):
        print(f"note: {category} is declared and no symbol in the binary asks for it")
    if found:
        for problem in found:
            print(f"FAILED: {problem}")
        return 1
    used = sorted(category for category, rules in CATEGORIES.items() if rules["symbols"] & symbols)
    print(f"PASS: privacy manifest covers the required reason APIs the binary calls: {', '.join(used) or 'none'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
