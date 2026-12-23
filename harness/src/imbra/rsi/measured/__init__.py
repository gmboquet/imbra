"""Held-field transfer with a local SmolLM2 checkpoint and projected student SFT."""

import csv
import hashlib
import json
import os
import subprocess
import sys
import time
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

WEIGHTS = "80521b40281d6ce74e35c9282c22539e75aa0ac8578892b2a59955ef78d55da1"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def now():
    return datetime.now(timezone.utc).isoformat()


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def save(path, obj):
    with path.open("x", encoding="utf-8") as file:
        json.dump(obj, file, allow_nan=False, sort_keys=True, indent=2)
        file.write("\n")


def write(path, rows):
    with path.open("x", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def table(path):
    with path.open(encoding="utf-8", newline="") as file:
        return list(csv.DictReader(file))


def run(out: Path, model_dir: Path, seed: int, data: str, quick: bool, update: Callable[[str], None]) -> dict:
    """Run in an isolated interpreter so thread limits and model state cannot affect the host."""
    require(data in ("synthetic", "r"), "Choose synthetic or r as the data source.")
    require(type(seed) is int and seed >= 0, "Use a nonnegative integer seed.")
    require(type(quick) is bool, "Select either quick or full mode.")
    out.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(not out.is_symlink() and not any(out.iterdir()), "Use a fresh measured run directory.")
    model_dir = model_dir.resolve(strict=True)
    require(digest(model_dir / "model.safetensors") == WEIGHTS, "Expected the SmolLM2-135M checkpoint.")
    out = out.resolve()
    env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG", "TMPDIR", "LC_ALL") if k in os.environ}
    env.update(
        HF_HUB_OFFLINE="1",
        HF_HUB_DISABLE_TELEMETRY="1",
        HF_HUB_DISABLE_PROGRESS_BARS="1",
        TOKENIZERS_PARALLELISM="false",
        TRANSFORMERS_OFFLINE="1",
        OPENBLAS_NUM_THREADS="1",
        MKL_NUM_THREADS="1",
        OMP_NUM_THREADS="1",
        VECLIB_MAXIMUM_THREADS="1",
        NUMEXPR_NUM_THREADS="1",
    )
    worker = Path(__file__).resolve().with_name("worker.py")
    update("Preparing measured field transfer")
    log = out / "measured.log"
    with log.open("xb") as stream:
        proc = subprocess.Popen(
            [sys.executable, "-IBu", str(worker), str(model_dir), str(seed), data, "2" if quick else "16"],
            cwd=out,
            env=env,
            stdout=stream,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
        )
        start = time.monotonic()
        try:
            while proc.poll() is None:
                elapsed = int(time.monotonic() - start)
                if elapsed > 1800:
                    raise TimeoutError("Measured study timed out.")
                messages = log.read_text(encoding="utf-8", errors="replace").splitlines()
                label = next((s[3:] for s in reversed(messages) if s.startswith(">> ")), "Preparing field transfer")
                update(f"{label} · {elapsed}s")
                try:
                    proc.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    pass
            require(proc.returncode == 0, "Measured study stopped. Inspect measured.log in the run directory.")
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
    return json.loads((out / "summary.json").read_text(encoding="utf-8"))


def evidence(out: Path) -> list[dict]:
    """Check frozen artifacts and independently score the two primary arms."""
    from .validation import verify

    return verify(out)
