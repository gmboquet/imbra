#!/usr/bin/env python3
"""Check that every version string in the workspace agrees, and optionally set them all.

Check the app workspaces, desktop hosts and iOS release together. The Python
distribution has its own version, checked by the unified package builder.

    python3 tools/check_versions.py             # report; exit 1 on disagreement
    python3 tools/check_versions.py --set 0.2.1 # write the same version everywhere

The iOS build number (`CFBundleVersion` / `CURRENT_PROJECT_VERSION`) is deliberately not touched.
It counts submissions rather than releases, must increase for every upload of the same version, and
tying it to the marketing version would make the second upload of a release impossible.
"""
from __future__ import annotations

import argparse
import json
import plistlib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEMVER = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")

JSON_FILES = [
    ("package.json", ("version",)),
    ("apps/client-contracts/typescript/package.json", ("version",)),
    ("apps/web/package.json", ("version",)),
    ("apps/desktop/package.json", ("version",)),
    ("apps/cli/package.json", ("version",)),
    ("apps/localization/package.json", ("version",)),
    ("gateway/core/package.json", ("version",)),
    ("gateway/server/package.json", ("version",)),
    ("gateway/smartgis/package.json", ("version",)),
    ("apps/desktop/src-tauri/tauri.conf.json", ("version",)),
    ("apps/desktop/packaging/manifest.json", ("version",)),
]
CARGO = "apps/desktop/src-tauri/Cargo.toml"
PLISTS = ("apps/ios/App/Imbra/Info.plist", "apps/desktop/unified/Info.plist")
PBXPROJ = "apps/ios/App/Imbra.xcodeproj/project.pbxproj"

# Anchored to the [package] table: a bare `^version = ` would also rewrite a dependency's pin.
CARGO_VERSION = re.compile(r'(\[package\][^\[]*?\nversion\s*=\s*")([^"]+)(")', re.DOTALL)
MARKETING_VERSION = re.compile(r"(MARKETING_VERSION\s*=\s*)([0-9][^;\s]*)(;)")
# Whitespace between the key and its string is free-form, and the pair is often written on one line.
PLIST_SHORT_VERSION = re.compile(
    r"(<key>CFBundleShortVersionString</key>\s*<string>)([^<]*)(</string>)")


def read_json(path: Path, keys: tuple[str, ...]) -> str | None:
    node = json.loads(path.read_text())
    for key in keys:
        if not isinstance(node, dict) or key not in node:
            return None
        node = node[key]
    return node if isinstance(node, str) else None


def collect() -> tuple[list[tuple[str, str]], list[str]]:
    """Return (where, version) pairs, and the files that should declare one and do not."""
    found: list[tuple[str, str]] = []
    broken: list[str] = []

    for relative, keys in JSON_FILES:
        path = ROOT / relative
        if not path.exists():
            broken.append(f"{relative}: missing")
            continue
        value = read_json(path, keys)
        if value is None:
            broken.append(f"{relative}: no {'.'.join(keys)}")
        else:
            found.append((relative, value))

    cargo = ROOT / CARGO
    if cargo.exists():
        match = CARGO_VERSION.search(cargo.read_text())
        if match:
            found.append((CARGO, match.group(2)))
        else:
            broken.append(f"{CARGO}: no [package] version")

    for relative in PLISTS:
        plist = ROOT / relative
        if not plist.exists():
            broken.append(f"{relative}: missing")
            continue
        with plist.open("rb") as handle:
            value = plistlib.load(handle).get("CFBundleShortVersionString")
        if isinstance(value, str):
            found.append((relative, value))
        else:
            broken.append(f"{relative}: no CFBundleShortVersionString")

    pbx = ROOT / PBXPROJ
    if pbx.exists():
        seen = {m.group(2) for m in MARKETING_VERSION.finditer(pbx.read_text())}
        if not seen:
            broken.append(f"{PBXPROJ}: no MARKETING_VERSION")
        for value in sorted(seen):
            found.append((PBXPROJ, value))

    return found, broken


def write(version: str) -> None:
    """Substitute the version in place, never parse-and-re-serialize.

    Round-tripping these files through their parsers looks tidier and is destructive:
    `plistlib.dump` discards every XML comment and reorders the keys, so setting a version would
    silently delete the note explaining why the iOS bundle scopes App Transport Security to local
    networking. `json.dumps` likewise renormalises whitespace no one asked it to touch.

    A targeted replacement changes one value and leaves the file otherwise byte-identical, which is
    also what makes the resulting diff reviewable.
    """
    for relative, keys in JSON_FILES:
        path = ROOT / relative
        if not path.exists():
            continue
        text = path.read_text()
        key = keys[-1]
        # The leading quote is what keeps this off `"schema_version"`, which contains the word but is
        # a different key with a different meaning.
        pattern = re.compile(r'("%s"\s*:\s*")([^"]*)(")' % re.escape(key))
        replaced, count = pattern.subn(lambda m: f"{m.group(1)}{version}{m.group(3)}", text, count=1)
        if count != 1:
            raise SystemExit(f"{relative}: could not find a single \"{key}\" to set")
        path.write_text(replaced)

    cargo = ROOT / CARGO
    if cargo.exists():
        text, count = CARGO_VERSION.subn(lambda m: f"{m.group(1)}{version}{m.group(3)}", cargo.read_text(), count=1)
        if count != 1:
            raise SystemExit(f"{CARGO}: could not find the [package] version to set")
        cargo.write_text(text)

    for relative in PLISTS:
        plist = ROOT / relative
        if not plist.exists():
            continue
        text, count = PLIST_SHORT_VERSION.subn(lambda m: f"{m.group(1)}{version}{m.group(3)}", plist.read_text(), count=1)
        if count != 1:
            raise SystemExit(f"{relative}: could not find CFBundleShortVersionString to set")
        plist.write_text(text)

    pbx = ROOT / PBXPROJ
    if pbx.exists():
        text, count = MARKETING_VERSION.subn(lambda m: f"{m.group(1)}{version}{m.group(3)}", pbx.read_text())
        if count == 0:
            raise SystemExit(f"{PBXPROJ}: could not find MARKETING_VERSION to set")
        pbx.write_text(text)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--set", metavar="VERSION", help="write this version to every declaration")
    args = parser.parse_args()

    if args.set:
        if not SEMVER.match(args.set):
            print(f"'{args.set}' is not a semantic version", file=sys.stderr)
            return 2
        write(args.set)
        print(f"set every declaration to {args.set}")

    found, broken = collect()
    for line in broken:
        print(f"  BROKEN  {line}", file=sys.stderr)

    versions = {version for _, version in found}
    width = max((len(where) for where, _ in found), default=0)
    for where, version in found:
        print(f"  {where.ljust(width)}  {version}")

    if broken:
        print(f"\n{len(broken)} file(s) do not declare a version where one is expected.", file=sys.stderr)
        return 1
    if len(versions) > 1:
        print(f"\nVersions disagree: {', '.join(sorted(versions))}", file=sys.stderr)
        print("Run `python3 tools/check_versions.py --set <version>` to make them agree.", file=sys.stderr)
        return 1

    only = next(iter(versions), None)
    if only is not None and not SEMVER.match(only):
        print(f"\n'{only}' is not a semantic version.", file=sys.stderr)
        return 1
    print(f"\nOK: {len(found)} declarations, all {only}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
