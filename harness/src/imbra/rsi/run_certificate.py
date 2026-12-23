"""Construct a portable certificate of row agreement and acceptance for one pinned RSI run."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import asdict
from pathlib import Path

from . import claims, experiment, geolean, vv
from .quantitative import _join
from .run_claims import _pinned


def _scaled(rows, stats, policy):
    """Recover the exact dyadic values consumed by V&V, including the binary thresholds."""
    metrics = {k: stats[k] for k in ("score", "control", "gain", "win_rate")}
    metrics.update({k: v for k, v in asdict(policy).items() if k != "mode"})
    values = [row["expected"] for row in rows]
    scale = max(x.as_integer_ratio()[1] for x in (*metrics.values(), *values))

    def integer(value):
        n, d = value.as_integer_ratio()
        return n * (scale // d)

    return dict(
        scale=scale,
        units=stats["units"],
        wins=stats["wins"],
        student=[integer(x) for x in values[::2]],
        baseline=[integer(x) for x in values[1::2]],
        **{name: integer(value) for name, value in metrics.items()},
    )


def _proposition(study, *, lean):
    """Generate only integer terms from replayed data. Each pair is one independent unit."""
    n, wins, scale = study["units"], study["wins"], study["scale"]
    student, baseline = study["student"], study["baseline"]
    total = _join([str(x) for x in student], "+")
    control = _join([str(x) for x in baseline], "+")
    won = _join([f"(if {a} > {b} then 1 else 0)" for a, b in zip(student, baseline, strict=True)], "+")
    # Check both the actual binary metrics used for admission and the exact
    # aggregates. A favorable rounding discrepancy cannot grant a certificate.
    checks = [
        (n, ">", 0),
        (scale, ">", 0),
        (won, "==", wins),
        (f"{wins} * {scale}", "==", f"{n} * {study['win_rate']}"),
        (total, ">=", f"{n} * ({study['min_score']})"),
        (f"{total} - {control}", ">=", f"{n} * ({study['min_gain']})"),
        (f"{wins} * {scale}", ">=", f"{n} * ({study['min_win_rate']})"),
    ]
    checks.extend((study[k], ">=", study["min_" + k]) for k in ("score", "gain", "win_rate"))
    if lean:
        operators = {"==": "=", ">=": "≥", ">": ">"}
        return _join([f"(({x} : Int) {operators[op]} ({y}))" for x, op, y in checks], "∧")
    return _join([f"(({x}) {op} ({y}))" for x, op, y in checks], "and")


def _policy(studies, *, backend="scicert"):
    # Names are taken exclusively from the fixed registry, never from user text.
    names = [k for k in experiment.STUDIES if k in studies]
    if not names or set(names) != set(studies):
        raise ValueError("Missing or unknown study.")
    program = 'language "1.0";\nmodule imbra.policy version "1";\n'
    proof = "import Std\n\n"
    for name in names:
        program += f"let {name} = {_proposition(studies[name], lean=False)};\n"
        proof += f"abbrev {name}Policy : Prop :=\n  {_proposition(studies[name], lean=True)}\n\n"
    program += "let result = " + " and ".join(names) + ";\n"
    proof += "theorem arithmeticClaim : " + " ∧ ".join(f"{name}Policy" for name in names)
    proof += " := by decide +kernel\n#print axioms arithmeticClaim\n"
    if backend == "public":
        if claims._lean(proof) != "passed":
            raise ValueError("Lean could not prove the exact acceptance policy.")
        return {"Policy.lean": proof.encode()}
    status, receipt = claims._scicert(program, True)
    if status != "passed" or not receipt:
        raise ValueError("SciCert could not confirm and replay the exact acceptance policy.")
    if claims._lean(proof) != "passed":
        raise ValueError("Lean could not prove the exact acceptance policy.")
    return {"Policy.sci": program.encode(), "Policy.lean": proof.encode(), "Policy.receipt.json": vv.encode(receipt)}


def build(root: Path, digest: str) -> dict[str, bytes]:
    """Recompute the complete run, then prove each required threshold on the original pairs."""
    if root is None or not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError("Select a completed run with its original digest.")
    root = Path(root).resolve(strict=True)
    # verify reconstructs each artifact below from the underlying evidence and
    # requires byte equality. Pin again when collecting the reconstructed files.
    result = experiment.verify(root, digest, lambda _: None)
    if (
        result["digest"] != digest
        or result["mode"] != "enforce"
        or result["eligible"] is not True
        or result["failures"]
    ):
        raise ValueError("Only an eligible run in enforce mode can receive an acceptance certificate.")
    manifest = json.loads(_pinned(root / "manifest.json", digest, 1 << 20))

    def load(name):
        return _pinned(root / name, manifest[name], 1 << 20)

    plan = json.loads(load("protocol.json"))
    backend = experiment.backend_for(plan)
    files = {
        name: load(name)
        for name in ("Check.lean", "observations.json", "receipts.json", "report.json", "vv.json")
    }
    if backend == "scicert":
        files["Agreement.sci"] = load("Agreement.sci")
    gate = json.loads(files["vv.json"])
    rows = json.loads(files["observations.json"])
    policy = vv.Policy(**plan["policy"])
    if (
        policy.mode != "enforce"
        or gate["policy"] != plan["policy"]
        or gate["protocol_sha256"] != manifest["protocol.json"]
        or gate["eligible"] is not True
        or gate["studies"] != result["studies"]
        or len(rows) != result["verified_rows"]
    ):
        raise ValueError("Policy and run evidence disagree.")
    studies = {}
    offset = 0
    for name in experiment.STUDIES:
        if name not in gate["studies"]:
            continue
        ids = experiment.ids(name, plan)
        group = rows[offset : offset + len(ids)]
        offset += len(ids)
        stats = vv.compare(group, ids, policy)
        if stats["failed_limits"] or stats != gate["studies"][name]:
            raise ValueError("The paired observations do not support the acceptance decision.")
        studies[name] = _scaled(group, stats, policy)
    if offset != len(rows) or set(studies) != set(gate["studies"]):
        raise ValueError("Missing or unexpected held-out scores.")
    files.update(_policy(studies, backend=backend))
    files["Policy.json"] = vv.encode(
        dict(
            schema="imbra.rsi.policy-proof/v1",
            **({"backend": "public"} if backend == "public" else {}),
            run_sha256=digest,
            protocol_sha256=manifest["protocol.json"],
            observations_sha256=manifest["observations.json"],
            model_revision=plan["revision"],
            model_sha256=plan["checkpoint"]["model.safetensors"],
            harness_version=plan["version"],
            seed=plan["seed"],
            data=plan["data"],
            quick=plan["quick"],
            policy=asdict(policy),
            studies=studies,
            theorem="arithmeticClaim",
            method=(
                "Divide each integer except scale, units and wins by its study scale. "
                "Each student and baseline entry comes from the independently recomputed expected score. "
                "Both the reported binary metrics and the exact paired aggregates meet the inclusive thresholds. "
                "A win requires strict improvement. This certificate covers only the recorded run."
            ),
        )
    )
    for name in ("Finite.lean", "LICENSE", "NOTICE"):
        files["GeoLean/" + name] = Path(__file__).with_name("lean").joinpath(name).read_bytes()
    if hashlib.sha256(files["GeoLean/Finite.lean"]).hexdigest() != geolean.MODULE_SHA256:
        raise ValueError("GeoLean source changed during certification.")
    if experiment.sha(root / "manifest.json") != digest or experiment.inventory(root) != manifest:
        raise ValueError("The run changed during certification.")
    return files
