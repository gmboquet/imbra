"""Check a nonempty finite batch of numerical agreements with GeoLean.

Each observation is an exact dyadic rational, recovered from its binary value.
A row uses one common positive denominator, so the two directed inequalities
in Lean are exact integer comparisons. Identifiers enter proof text only as
SHA-256 integers. This proves agreement on the supplied rows. The caller owns
the choice of independent reference values, coverage and tolerance policy.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import subprocess
import tempfile
from pathlib import Path

VERSION = "4.24.0"
MODULE_SHA256 = "45936c2309a18a45beba773a29a7e950c256de9fc9a30c7598675f33d0f5c754"
MAX_ROWS = 256
_AXIOMS = "'rowAgreement' depends on axioms: [propext, Quot.sound]"
_THEORY = """import GeoLean.Finite
open GeoLean
set_option maxRecDepth 8192

structure Sample where
  key : Nat
  denominator : Nat
  observed : Nat
  expected : Nat
  tolerance : Nat

def upper (_ : Unit) (s : Sample) : Bool :=
  decide (0 < s.denominator ∧ s.observed ≤ s.expected + s.tolerance)
def lower (_ : Unit) (s : Sample) : Bool :=
  decide (s.expected ≤ s.observed + s.tolerance)

def rows : List Sample := [
  {sample_rows}
]

def batch : Experiment Unit Sample :=
  ⟨fun _ => rows, {count}, by decide, fun _ => rfl⟩

def certified : Derivation batch (fun _ => True)
    (fun w s => upper w s && lower w s) 0 :=
  .conjunction (a := 0) (b := 0)
    (.statistical (by rintro ⟨⟩ _; decide +kernel))
    (.statistical (by rintro ⟨⟩ _; decide +kernel))

theorem rowAgreement : Valid batch (fun _ => True)
    (fun w s => upper w s && lower w s) 0 :=
  certified.sound

#print axioms rowAgreement
"""


def _compiler() -> Path:
    """Use an installed compiler directly. Never ask a toolchain manager to fetch one."""
    selected = os.environ.get("IMBRA_LEAN")
    if selected is not None:
        candidates = [Path(selected)]
    else:
        elan = Path(os.environ.get("ELAN_HOME", Path.home() / ".elan"))
        candidates = [elan / "toolchains" / ("leanprover--lean4---v" + VERSION) / "bin" / "lean"]
        candidates.extend(Path(d) / "lean" for d in os.get_exec_path() if os.path.isabs(d))
    for path in candidates:
        if path.is_absolute() and path.is_file() and os.access(path, os.X_OK):
            resolved = path.resolve()
            manager = path.with_name("elan")
            if resolved.name not in {"elan", "elan-init"} and not (manager.is_file() and path.samefile(manager)):
                return resolved
    raise ValueError(f"Install Lean {VERSION} and set IMBRA_LEAN to its absolute compiler path.")


def _run(compiler: Path, root: Path, *args: str) -> str:
    # Neither local Lake imports nor user-controlled LEAN_PATH apply to this process.
    env = {"PATH": os.defpath, "HOME": str(root), "TMPDIR": str(root), "LEAN_PATH": ".", "LANG": "C"}
    try:
        result = subprocess.run(
            [str(compiler), *args], env=env, cwd=root, stdin=subprocess.DEVNULL,
            capture_output=True, timeout=60, encoding="utf-8", errors="replace",
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError("GeoLean compiler unavailable or timed out.") from exc
    if result.returncode or result.stderr:
        raise ValueError("GeoLean proof failed. Check error tolerances and the Lean installation.")
    return result.stdout.strip()


def _ratio(value: object) -> tuple[int, int]:
    if type(value) is float and math.isfinite(value) and value >= 0:
        return value.as_integer_ratio()
    if type(value) is int and 0 <= value and value.bit_length() <= 1024:
        return value, 1
    raise ValueError("GeoLean requires finite nonnegative scores and tolerances.")


def _samples(rows: list[dict]) -> tuple[str, str, int]:
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_ROWS:
        raise ValueError(f"Supply 1 to {MAX_ROWS} GeoLean observations.")
    ids = set()
    samples = []
    canonical = []
    failures = 0
    for row in rows:
        key = row.get("id") if isinstance(row, dict) else None
        if type(key) is not str or not key.strip() or len(key) > 1024 or key in ids:
            raise ValueError("GeoLean requires distinct nonempty observation IDs.")
        ids.add(key)
        fields = ("observed", "expected", "tolerance")
        ratios = [_ratio(row.get(name)) for name in fields]
        # Every denominator is a power of two, so the largest is their LCM.
        scale = max(d for _, d in ratios)
        obs, ref, tol = (n * (scale // d) for n, d in ratios)
        failures += abs(obs - ref) > tol
        tag = int(hashlib.sha256(key.encode("utf-8")).hexdigest(), 16)
        samples.append(f"⟨{tag}, {scale}, {obs}, {ref}, {tol}⟩")
        canonical.append([key, scale, obs, ref, tol])
    payload = json.dumps(canonical, separators=(",", ":")).encode("ascii")
    return ",\n  ".join(samples), hashlib.sha256(payload).hexdigest(), failures

def check(rows: list[dict]) -> dict:
    """Return replayable proof evidence. Any missing or unproved check fails closed."""
    samples, rows_sha256, failures = _samples(rows)
    proof = _THEORY.format(sample_rows=samples, count=len(rows))
    try:
        source = Path(__file__).with_name("lean").joinpath("Finite.lean").read_bytes()
    except OSError as exc:
        raise ValueError("Missing GeoLean.Finite source.") from exc
    if hashlib.sha256(source).hexdigest() != MODULE_SHA256:
        raise ValueError("GeoLean.Finite source hash mismatch.")

    compiler = _compiler()
    with tempfile.TemporaryDirectory(prefix="imbra-proof-") as work:
        root = Path(work).resolve()
        version = _run(compiler, root, "--version")
        if not re.fullmatch(r"Lean \(version " + re.escape(VERSION) + r", [^()\n]+\)", version):
            raise ValueError(f"GeoLean requires Lean {VERSION}.")
        module = root / "GeoLean"
        module.mkdir()
        (module / "Finite.lean").write_bytes(source)
        (root / "Check.lean").write_bytes(proof.encode("utf-8"))
        flags = ("-j1", "-M=1024", "-T=1000000")
        if _run(compiler, root, *flags, "-o", "GeoLean/Finite.olean", "GeoLean/Finite.lean"):
            raise ValueError("Unexpected diagnostics from GeoLean.Finite.")
        try:
            output = _run(compiler, root, *flags, "Check.lean")
        except ValueError as exc:
            if failures:
                raise ValueError(f"GeoLean rejected {failures} of {len(rows)} rows outside tolerance.") from exc
            raise
        # Reject extra warnings, an unverified result, sorryAx, or native evaluation axioms.
        if output != _AXIOMS or failures:
            raise ValueError("GeoLean returned unexpected proof evidence.")
    return {
        "module": "GeoLean.Finite", "module_sha256": MODULE_SHA256, "lean_version": VERSION,
        "theorem": "rowAgreement", "axioms": ["propext", "Quot.sound"],
        "checked": len(rows), "passed": len(rows), "failed": 0, "rows_sha256": rows_sha256,
        "proof_sha256": hashlib.sha256(proof.encode("utf-8")).hexdigest(), "proof_source": proof,
    }
