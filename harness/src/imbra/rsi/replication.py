"""Audit an RSI training record or repeat collection, SFT and evaluation locally."""

from __future__ import annotations

import hashlib
import json
import re
import secrets

from . import experiment, run_claims
from .vv import Policy, encode

# Timestamped manifests, resource timings and console output are run specific.
# Compare scientific artifacts including every student and the raw teaching decisions.
_FILES = {
    "measured": {
        "windows.npz",
        "activations.npz",
        "tasks.csv",
        "field_table.csv",
        "weights_check.csv",
        "field_results.csv",
        "comparisons.csv",
        "scores.csv",
        "prompts.json",
        "model.json",
    },
    "interventions": {"traces.jsonl", "cases.csv", "comparisons.csv", "histories.csv"},
}
_PREFIX = (
    "measured/states/",
    "measured/emissions/",
    "interventions/fit/",
    "interventions/predict/",
    "interventions/core/",
)


def _load(root, digest):
    manifest = json.loads(run_claims._pinned(root / "manifest.json", digest, 1 << 20))

    def read(name):
        return json.loads(run_claims._pinned(root / name, manifest[name], 1 << 20))

    return manifest, read("protocol.json"), read("vv.json")


def _fingerprints(root, manifest, studies, backend="scicert"):
    required = {f"{k}/{name}" for k in studies for name in _FILES[k]}
    required.update({"observations.json", "Check.lean", "receipts.json" if backend == "public" else "Agreement.sci"})
    for k in studies:
        for prefix in _PREFIX:
            if prefix.startswith(k + "/") and not any(name.startswith(prefix) for name in manifest):
                raise ValueError("Missing training or prediction artifacts.")
    if not required.issubset(manifest):
        raise ValueError("Missing training or prediction artifacts.")
    result = {path: manifest[path] for path in sorted(required)}
    for name, pin in manifest.items():
        if not name.startswith(_PREFIX):
            continue
        if name.startswith(("interventions/fit/", "interventions/predict/")) and name.endswith(".json"):
            data = json.loads(run_claims._pinned(root / name, pin, 16 << 20))
            data.pop("seconds", None)
            pin = hashlib.sha256(encode(data)).hexdigest()
        result[name] = pin
    return result


def _receipt(first, second):
    mismatches = [k for k in sorted(first.keys() | second.keys()) if first.get(k) != second.get(k)]
    return dict(
        artifacts=len(first),
        differences=len(mismatches),
        first_differences=mismatches[:10],
        original=hashlib.sha256(encode(first)).hexdigest(),
        replica=hashlib.sha256(encode(second)).hexdigest(),
    )


def _fact(k, v):
    return dict(label=k, value=str(v))


def inspect(root, digest, store, model_dir, repeat, previous=None):
    """A new repeat can only be requested by an explicit user command."""
    if not root or not digest:
        raise ValueError("Choose a completed RSI job with its original digest.")
    original = run_claims.answer(root, digest, "/results")
    if original["checks"].get("lean") != "passed":
        raise ValueError("Original evidence unavailable or replay failed. No training was started.")
    manifest, plan, gate = _load(root, digest)
    studies = gate["studies"]
    backend = plan.get("backend", "scicert")
    if backend == "scicert" and original["checks"].get("scicert") != "passed":
        raise ValueError("Original evidence unavailable or replay failed. No training was started.")
    evidence = _fingerprints(root, manifest, studies, backend)
    original["expression"] = "Held-out score agreement and original acceptance policy"
    original["summary"] = original.pop("text")
    facts = [
        _fact("Base checkpoint SHA-256", plan["checkpoint"]["model.safetensors"]),
        _fact("Seed", plan["seed"]),
        _fact("Science artifacts compared" if repeat else "Pinned science artifacts", len(evidence)),
    ]
    for k in studies:
        for item in (
            "streams",
            "weight_checks",
            "demonstrations",
            "histories",
            "winning_traces",
            "student_checkpoints",
            "greedy_audits",
        ):
            if item in gate["details"][k]:
                facts.append(_fact(k.capitalize() + " · " + item.replace("_", " "), gate["details"][k][item]))
    audit = dict(
        expression="Training inputs, student updates and prediction freezes",
        checks={"consistent": "passed", "sourced": "passed"},
        facts=facts,
        detail="Verified the recorded base checkpoint identity, training and prediction manifests, student audits and held-out scores.",
        assumptions=[
            "Recorded manifests cannot prove that the original collection process was unbiased or free from external contamination."
        ],
        sources=[dict(label="Approved RSI manifest", sha256=digest, locator="protocol.json and training records")],
    )
    extra = dict(run_digest=digest)
    reports = [original, audit]
    if repeat:
        if previous is not None:
            if (
                not isinstance(previous, dict)
                or previous.get("run_digest") != digest
                or not isinstance(previous.get("replica_id"), str)
                or not re.fullmatch("[0-9a-f]{32}", previous["replica_id"])
                or not isinstance(previous.get("replica_digest"), str)
                or not re.fullmatch("[0-9a-f]{64}", previous["replica_digest"])
            ):
                raise ValueError("A recheck requires the original pair of pinned runs.")
            key = previous["replica_id"]
            target = store / "replicas" / key
            pin = previous["replica_digest"]
        else:
            if not model_dir:
                raise ValueError("Select the original local checkpoint with --model-dir to repeat training.")
            key = secrets.token_hex(16)
            parent = store / "replicas"
            parent.mkdir(exist_ok=True, mode=0o700)
            if parent.resolve() != parent or parent.stat().st_mode & 0o077:
                raise ValueError("Use private local replication storage.")
            target = parent / key
            result = experiment.run(
                target,
                model_dir,
                plan["study"],
                plan["seed"],
                plan["data"],
                plan["quick"],
                Policy(**plan["policy"]),
                lambda _: None,
                backend=backend,
            )
            pin = result["digest"]
        if target.resolve() != target or digest == pin:
            raise ValueError("Expected a separate, freshly generated training run.")
        experiment.verify(target, pin, lambda _: None)
        other, repeat_plan, repeat_gate = _load(target, pin)
        if repeat_plan.get("backend", "scicert") != backend:
            raise ValueError("The replica used another verification method.")
        second = _fingerprints(target, other, repeat_gate["studies"], backend)
        receipt = _receipt(evidence, second)
        config = all(
            plan[k] == repeat_plan[k]
            for k in ("study", "seed", "quick", "data", "histories", "policy", "checkpoint", "revision")
        )
        scores = all(
            gate[k] == repeat_gate[k] for k in ("eligible", "failed_limits", "studies", "verified_rows", "details")
        )
        reproduced = config and scores and receipt["differences"] == 0
        reports.append(
            dict(
                expression="Independent local rerun of collection, training and held-out evaluation",
                checks=dict(reproduced="passed" if reproduced else "failed"),
                detail="Matched the recorded scientific artifacts, scores and decision."
                if reproduced
                else "The rerun differed from the original experiment. Inspect the comparison receipt.",
                facts=[
                    _fact("Same configuration", config),
                    _fact("Same scores and decision", scores),
                    _fact("Files compared", receipt["artifacts"]),
                    _fact("Different files", receipt["differences"]),
                ],
                assumptions=[
                    "A computational rerun with the same model and seed tests repeatability. It is not a new physical experiment.",
                    "File comparisons exclude timings and run-specific logs. Checkpoint and prediction comparisons require exact agreement.",
                ],
                receipt=receipt,
                sources=[dict(label="Independent run", sha256=pin, locator="Private replica " + key)],
            )
        )
        extra.update(replica_id=key, replica_digest=pin)
    return reports, extra
