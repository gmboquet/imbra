#!/usr/bin/env python3
"""Verify or deliberately refresh the pinned Imbra protocol snapshot."""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONTRACT_ROOT = ROOT / "contracts" / "upstream"
MANIFEST_PATH = CONTRACT_ROOT / "manifest.json"


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_manifest() -> dict:
    return json.loads(MANIFEST_PATH.read_text())


def snapshot_identity(records: list[dict]) -> dict:
    """Identify the exact inputs without recording branch names, paths outside the snapshot or local Git state."""
    data = json.dumps(sorted(records, key=lambda row: row["path"]), sort_keys=True, separators=(",", ":"))
    return {
        "project": "imbra",
        "revision_kind": "snapshot_sha256",
        "revision": hashlib.sha256(data.encode("utf-8")).hexdigest(),
    }


def verify_snapshot(manifest: dict) -> list[str]:
    errors: list[str] = []
    if manifest.get("upstream") != snapshot_identity(manifest["files"]):
        errors.append("contract snapshot identity does not match the pinned file list")
    for record in manifest["files"]:
        path = CONTRACT_ROOT / record["path"]
        if not path.is_file():
            errors.append(f"missing pinned contract: {record['path']}")
        elif (actual := digest(path)) != record["sha256"]:
            errors.append(
                f"pinned contract digest changed: {record['path']} "
                f"expected={record['sha256']} actual={actual}"
            )
    return errors


def compare_source(manifest: dict, source: Path) -> list[str]:
    errors: list[str] = []
    for record in manifest["files"]:
        upstream = source / record["upstream_path"]
        if not upstream.is_file():
            errors.append(f"upstream contract is missing: {record['upstream_path']}")
        elif (actual := digest(upstream)) != record["sha256"]:
            errors.append(
                f"upstream contract drift: {record['upstream_path']} "
                f"pinned={record['sha256']} upstream={actual}"
            )
    return errors


def update_snapshot(manifest: dict, source: Path) -> dict:
    for record in manifest["files"]:
        upstream = source / record["upstream_path"]
        if not upstream.is_file():
            raise FileNotFoundError(upstream)
        destination = CONTRACT_ROOT / record["path"]
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(upstream, destination)
        record["sha256"] = digest(destination)
    manifest["upstream"] = snapshot_identity(manifest["files"])
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2, sort_keys=False) + "\n")
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--source",
        type=Path,
        help="optional Imbra platform checkout to compare; never used by production clients",
    )
    parser.add_argument(
        "--update",
        action="store_true",
        help="replace the pinned snapshot from --source and update exact digests",
    )
    args = parser.parse_args()
    if args.update and args.source is None:
        parser.error("--update requires --source")

    manifest = load_manifest()
    if args.update:
        manifest = update_snapshot(manifest, args.source.resolve())

    errors = verify_snapshot(manifest)
    if args.source is not None and not args.update:
        errors.extend(compare_source(manifest, args.source.resolve()))
    if errors:
        for error in errors:
            print(f"ERROR: {error}")
        return 1
    print(
        f"OK: {len(manifest['files'])} pinned contracts match "
        f"{manifest['upstream']['revision']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
