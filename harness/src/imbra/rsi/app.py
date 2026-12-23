"""Create a private one-shot Research job for the public Imbra App host.

The browser controls only job start. The installed harness replays the completed
run against its original digest before publishing its small, local study report.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

from .geolean import _compiler
from .vv import Policy

_LIMIT = 8 << 20


def setup(args: argparse.Namespace) -> int:
    """Write fixed, shell-free arguments with the interpreter of this installation."""
    model = Path(args.model_dir).expanduser().resolve(strict=True)
    if not model.is_dir():
        raise ValueError("Choose a model directory.")
    if args.study not in ("full", "measured", "interventions") or args.data not in ("synthetic", "r"):
        raise ValueError("Unknown study or data source.")
    if type(args.seed) is not int or args.seed < 0:
        raise ValueError("Choose a nonnegative seed.")
    Policy(args.policy, args.min_score, args.min_gain, args.min_win_rate)
    # Preserve the virtual environment's executable path, including its symlink.
    command = [sys.executable, "-I", "-m", "imbra.rsi.app", "--policy", args.policy]
    # The App host drops environment overrides. Capture only the selected compiler.
    if "IMBRA_LEAN" in os.environ or "ELAN_HOME" in os.environ:
        command.extend(("--lean", str(_compiler())))
    command.extend((
        "--model-dir", str(model), "--study", args.study, "--seed", str(args.seed), "--data", args.data,
        "--min-score", str(args.min_score), f"--min-gain={args.min_gain}", "--min-win-rate", str(args.min_win_rate),
    ))
    if args.quick:
        command.append("--quick")
    root = Path(args.out).expanduser()
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    root = root.resolve(strict=True)
    job = {
        "id": "evaluate", "kind": "evaluate", "once": True,
        "title": f"Local RSI · {args.study} · {args.policy}",
        "cwd": str(root), "argv": command,
    }
    config = root / "jobs.json"
    with os.fdopen(os.open(config, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w", encoding="utf-8") as f:
        json.dump({"jobs": [job]}, f, indent=2)
        f.write("\n")
    print(json.dumps({"jobs": str(config), "state": str(root / "state"), "report": str(root / "report.json")}))
    return 0


def _invoke(env: dict[str, str], *args: str) -> dict:
    completed = subprocess.run(
        [sys.executable, "-I", "-m", "imbra", "rsi", *args],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, env=env,
    )
    if completed.returncode not in (0, 1) or not completed.stdout:
        raise ValueError(f"RSI {args[0]} stopped without a usable receipt.")
    receipt = json.loads(completed.stdout)
    digest = receipt.get("digest") if isinstance(receipt, dict) else None
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("Missing RSI digest.")
    # A completed experiment that missed its thresholds also returns status 1.
    # Only this specific failure can proceed to independent verification.
    if completed.returncode != int(_blocked(receipt)):
        raise ValueError("Unexpected RSI exit status for this decision.")
    return receipt


def _blocked(receipt):
    return (receipt.get("mode") == "enforce" and receipt.get("eligible") is False
            and isinstance(receipt.get("failures"), list) and bool(receipt["failures"]))


def _publish(root, target, raw):
    # Link all bytes atomically without replacing an existing target.
    with tempfile.NamedTemporaryFile(dir=root) as f:
        f.write(raw)
        f.flush()
        os.fsync(f.fileno())
        os.link(f.name, target)


def _read_report(path: Path) -> bytes:
    if path.resolve(strict=True) != path:
        raise ValueError("Unexpected report path.")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
        info = os.fstat(f.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid():
            raise ValueError("Invalid report file.")
        raw = f.read(_LIMIT + 1)
    if len(raw) > _LIMIT:
        raise ValueError("Oversized study report.")
    doc = json.loads(raw)
    if (not isinstance(doc, dict) or set(doc) != {"schema", "cards"} or doc["schema"] != "imbra.rsi.report/v1"
            or not isinstance(doc["cards"], list) or not 1 <= len(doc["cards"]) <= 128):
        raise ValueError("Invalid study report.")
    return raw


def _execute(root: Path, policy: str, lean: str | None, options: list[str]) -> None:
    if root.stat().st_uid != os.getuid() or root.stat().st_mode & 0o077:
        raise ValueError("The job directory must be private.")
    results, target = root / "results", root / "report.json"
    pin = root / "verified-receipt.json"
    if any(p.exists() or p.is_symlink() for p in (results, target, pin)):
        raise ValueError("Expected a fresh job directory.")
    env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG", "TMPDIR") if k in os.environ}
    if lean:
        env["IMBRA_LEAN"] = lean
    first = _invoke(env, "run", "--out", str(results), "--policy", policy, *options)
    if first.get("mode", policy) != policy or first.get("eligible") is not (policy == "enforce" and not _blocked(first)):
        raise ValueError("Unexpected RSI eligibility for this policy.")
    source = results / "report.json"
    raw = _read_report(source)
    replay = _invoke(env, "verify", str(results), "--digest", first["digest"])
    if replay != first or replay.get("eligible") is not first["eligible"] or raw != _read_report(source):
        raise ValueError("RSI verification disagreed with the original run.")
    _publish(root, pin, json.dumps(first, allow_nan=False).encode())
    if _blocked(first):
        raise ValueError("Validation blocked publication. Open Verified chat to inspect the failed limits.")
    _publish(root, target, raw)
    print(json.dumps(first))


def _main(argv=None) -> int:
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("--policy", choices=["enforce", "audit"], required=True)
    parser.add_argument("--lean")
    args, options = parser.parse_known_args(argv)
    try:
        _execute(Path.cwd(), args.policy, args.lean, options)
    except (OSError, ValueError) as exc:
        print(f"RSI job stopped. {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(_main())
