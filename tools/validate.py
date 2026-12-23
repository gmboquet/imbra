#!/usr/bin/env python3
"""Dependency-free, hard-capped repository validation."""

from __future__ import annotations

import json
import signal
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import panel_invariants  # noqa: E402  (a sibling tool, not a package)

ROOT = Path(__file__).resolve().parents[1]
DEADLINE_SECONDS = 30


def timeout(_signum: int, _frame: object) -> None:
    raise TimeoutError(f"validation exceeded {DEADLINE_SECONDS} seconds")


SKIP_DIRS = {"node_modules", "dist", ".build", "target", ".swiftpm", "DerivedData", "__pycache__", "site"}


def validate_json() -> int:
    count = 0
    for path in sorted(ROOT.rglob("*.json")):
        # Validate source JSON, skipping generated output and hidden tool directories.
        if any(part in SKIP_DIRS or part.startswith(".") for part in path.relative_to(ROOT).parts[:-1]):
            continue
        json.loads(path.read_text())
        count += 1
    return count


def validate_contract_references() -> int:
    contract_root = ROOT / "contracts/upstream/imbra/v1"
    documents = {
        path.name: json.loads(path.read_text())
        for path in contract_root.glob("*.json")
    }
    references = 0

    def walk(value: object) -> None:
        nonlocal references
        if isinstance(value, dict):
            for key, item in value.items():
                if key == "$ref" and isinstance(item, str):
                    references += 1
                    filename, _, fragment = item.partition("#")
                    if filename:
                        if filename not in documents:
                            raise AssertionError(f"missing contract reference {filename}")
                        target = documents[filename]
                    else:
                        target = current
                    if fragment.startswith("/$defs/"):
                        definition = fragment.removeprefix("/$defs/")
                        if definition not in target.get("$defs", {}):
                            raise AssertionError(f"missing contract definition {item}")
                else:
                    walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)

    for current in documents.values():
        walk(current)
    return references


def validate_tests() -> unittest.result.TestResult:
    suite = unittest.defaultTestLoader.discover(str(ROOT / "tests"))
    result = unittest.TextTestRunner(verbosity=0).run(suite)
    if not result.wasSuccessful():
        raise AssertionError("focused application tests failed")
    return result


def validate_panel_invariants() -> int:
    """
    The three panel invariants, enforced rather than remembered.

    Six adversarial reviews each found these broken, each fix repaired the site it was reported from,
    and the next review found the sibling. `tools/panel_invariants.py` states them once; running it
    here is what stops the seventh round from being the sixth again.
    """
    problems, panels, _sources = panel_invariants.violations()
    if problems:
        raise AssertionError(
            f"{len(problems)} invariant violation(s):\n  " + "\n  ".join(problems))
    return panels


def main() -> int:
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(DEADLINE_SECONDS)
    try:
        json_files = validate_json()
        references = validate_contract_references()
        panels = validate_panel_invariants()
        result = validate_tests()
    finally:
        signal.alarm(0)
    print(
        f"OK: {json_files} JSON files, {references} contract references, "
        f"{panels} panels holding {len(panel_invariants.CHECKS)} invariants, "
        f"{result.testsRun} focused tests"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
