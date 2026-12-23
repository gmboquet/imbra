"""Evidence gates for held-out scientific experiments. No model-authored verdicts."""

from __future__ import annotations

import hashlib
import json
import math
import statistics
from dataclasses import dataclass

from . import geolean

AGREEMENT = b"""language "1.0";
module imbra.agreement version "1";
input observed: Integer;
input expected: Integer;
input tolerance: Integer;
let result = abs(observed - expected) <= tolerance;
"""


@dataclass(frozen=True)
class Policy:
    mode: str = "enforce"
    min_score: float = 0.0
    min_gain: float = 0.0
    min_win_rate: float = 0.0

    def __post_init__(self):
        if self.mode not in ("enforce", "audit"):
            raise ValueError("Choose enforce or audit")
        for low, value in ((0, self.min_score), (-1, self.min_gain), (0, self.min_win_rate)):
            if type(value) not in (int, float) or not low <= value <= 1:
                raise ValueError(f"Expected a finite threshold between {low} and 1")


def _exact(rows):
    """Check the original numeric values as integers and preserve both bounds for replay."""
    records = []
    for row in rows:
        ratios = {key: row[key].as_integer_ratio() for key in ("observed", "expected", "tolerance")}
        scale = math.lcm(*(d for _, d in ratios.values()))
        terms = {key: n * (scale // d) for key, (n, d) in ratios.items()}
        delta = terms["observed"] - terms["expected"]
        if not -terms["tolerance"] <= delta <= terms["tolerance"]:
            raise ValueError("Exact agreement failed on " + row["id"])
        records.append({
            "schema": "imbra.integer-agreement/v1",
            "id": row["id"],
            "scale": str(scale),
            "inputs": {key: str(value) for key, value in terms.items()},
            "difference": str(delta),
        })
    return records


def _scicert(rows):
    """Use exact common-denominator integers. No rounded displays enter the check."""
    from scicert.language.v1 import compiler

    compiled = compiler.compile_source(AGREEMENT)
    checks = []
    for row in rows:
        ratios = {name: row[name].as_integer_ratio() for name in ("observed", "expected", "tolerance")}
        scale = math.lcm(*(d for n, d in ratios.values()))
        inputs = {name: n * (scale // d) for name, (n, d) in ratios.items()}
        receipt = compiler.run_compiled(AGREEMENT, compiled, inputs=inputs)
        if (
            receipt["outcome"] != "SUCCESS"
            or receipt["value"] != {"kind": "bool", "value": True}
            or receipt != compiler.replay_source(AGREEMENT, receipt, inputs=inputs)
        ):
            raise ValueError("SciCert agreement or receipt replay failed on " + row["id"])
        checks.append({"id": row["id"], "scale": str(scale), "receipt": receipt})
    return checks


def compare(rows, expected_ids, policy: Policy):
    """Each adjacent pair is the student and its matched control for one independent unit."""
    if (
        not expected_ids
        or len(expected_ids) % 2
        or len(set(expected_ids)) != len(expected_ids)
        or [r["id"] for r in rows] != expected_ids
    ):
        raise ValueError("Missing, duplicate or mispaired validation cases")
    for row in rows:
        for k in ("observed", "expected", "tolerance"):
            limit = 1e-10 if k == "tolerance" else 1.0
            if type(row[k]) not in (int, float) or not 0 <= row[k] <= limit:
                raise ValueError("Invalid score or excessive tolerance")
    student = [r["expected"] for r in rows[::2]]
    baseline = [r["expected"] for r in rows[1::2]]
    gains = [x - y for x, y in zip(student, baseline)]
    wins = sum(g > 0 for g in gains)
    stats = dict(
        units=len(gains),
        score=statistics.fmean(student),
        control=statistics.fmean(baseline),
        gain=statistics.fmean(gains),
        wins=wins,
        ties=gains.count(0),
        win_rate=wins / len(gains),
        max_error=max(abs(r["observed"] - r["expected"]) for r in rows),
    )
    failures = [k for k in ("score", "gain", "win_rate") if stats[k] < getattr(policy, "min_" + k)]
    return dict(**stats, failed_limits=failures)


def certify(batches, policy: Policy, *, backend="public"):
    """Batches map names to (observations, expected ordered ids). Reject missing evidence."""
    if not batches:
        raise ValueError("At least one experiment is required")
    measures = {key: compare(rows, ids, policy) for key, (rows, ids) in batches.items()}
    rows = [row for group, _ in batches.values() for row in group]
    if backend == "public":
        receipts = _exact(rows)
    elif backend == "scicert":
        receipts = _scicert(rows)
    else:
        raise ValueError("Unknown agreement checker")
    proof = geolean.check(rows)
    source = proof.pop("proof_source")
    if len(receipts) != len(rows) or proof["checked"] != len(rows) or proof["passed"] != len(rows) or proof["failed"]:
        raise ValueError("Incomplete verification coverage")
    failures = [f"{key}.{limit}" for key, x in measures.items() for limit in x["failed_limits"]]
    gate = dict(
        schema="imbra.vv/v1",
        mode=policy.mode,
        eligible=not failures and policy.mode == "enforce",
        thresholds_passed=not failures,
        failed_limits=failures,
        studies=measures,
        verified_rows=len(rows),
        expected_rows=sum(len(ids) for _, ids in batches.values()),
        geolean=proof,
    )
    if backend == "public":
        gate.update(schema="imbra.vv/v2", backend=backend, exact_replays=len(receipts))
    else:
        gate.update(scicert_replays=len(receipts), scicert_program=hashlib.sha256(AGREEMENT).hexdigest())
    return gate, {
        **({"Agreement.sci": AGREEMENT} if backend == "scicert" else {}),
        "Check.lean": source.encode(),
        "observations.json": encode(rows),
        "receipts.json": encode(receipts),
    }


def encode(obj) -> bytes:
    return (json.dumps(obj, allow_nan=False, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode()
