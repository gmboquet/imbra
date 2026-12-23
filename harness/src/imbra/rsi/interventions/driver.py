"""Offline operator for the original intervention study, using fresh independent histories."""

import csv
import json
import math
import os
import random
import statistics
import subprocess
import sys
import time
from collections.abc import Callable
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path

REVISION = "93efa2f097d58c2a74874c7e644dbc9b0cee75a2"
BASE = "80521b40281d6ce74e35c9282c22539e75aa0ac8578892b2a59955ef78d55da1"
ARMS = {
    "A": "Binary outcome",
    "B": "Specialist imitation",
    "C": "Graded",
    "D": "Graded with repair",
    "Z": "Fixed author",
}


def now():
    return datetime.now(timezone.utc).isoformat()


def digest(path):
    with path.open("rb") as f:
        h = sha256()
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
        return h.hexdigest()


def save(path, value):
    with path.open("x") as f:
        json.dump(value, f, ensure_ascii=False, indent=2, allow_nan=False)
        f.write("\n")


def table(path, rows):
    with path.open("x", newline="") as f:
        w = csv.DictWriter(f, fieldnames=tuple(rows[0]))
        w.writeheader()
        w.writerows(rows)


def workers(out, name, commands, model_dir, update):
    active = []
    env = {
        "HOME": str(Path.home()),
        "PATH": os.defpath,
        "LANG": "C.UTF-8",
        "IMBRA_CHECKPOINT": str(model_dir),
        "HF_HUB_DISABLE_PROGRESS_BARS": "1",
        "OMP_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "MKL_NUM_THREADS": "1",
        "NUMEXPR_NUM_THREADS": "1",
        "VECLIB_MAXIMUM_THREADS": "1",
        "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1",
        "HF_DATASETS_OFFLINE": "1",
        "HF_HUB_DISABLE_TELEMETRY": "1",
        "TOKENIZERS_PARALLELISM": "false",
    }
    try:
        for i, cmd in enumerate(commands):
            path = out / f"{name}-{i}.log"
            with path.open("xb") as f:
                job = subprocess.Popen(
                    [sys.executable, "-IBu", "-m", f"{__package__}.workers.{name}", *map(str, cmd)],
                    cwd=out,
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=f,
                    stderr=subprocess.STDOUT,
                )
            active.append((job, path))
        start = time.monotonic()
        last_update = start
        while active:
            for job, path in active.copy():
                state = job.poll()
                if state is None:
                    continue
                if state:
                    raise ValueError(f"{name} failed ({state}). See {path.name} in the run logs.")
                active.remove((job, path))
                update(f"{name} · {len(commands) - len(active)}/{len(commands)} workers finished")
            if time.monotonic() - start > 3600:
                raise TimeoutError(f"{name} exceeded an hour.")
            if time.monotonic() - last_update > 3:
                update(f"{name} · {int(time.monotonic() - start)} s")
                last_update = time.monotonic()
            time.sleep(0.2)
    finally:
        for job, _ in active:
            if job.poll() is None:
                job.terminate()
                try:
                    job.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    job.kill()
                    job.wait()


def freeze(out, name, files):
    records = {str(p.relative_to(out)): digest(p) for p in sorted(files)}
    save(out / name, dict(time=now(), sha256=records))
    return records


def verify(out, records, expected=None):
    if not isinstance(records, dict) or not records or (expected is not None and set(records) != set(expected)):
        raise ValueError("Incomplete frozen evidence.")
    for name, sha in records.items():
        path = out / name
        if path.resolve() != path or not path.is_relative_to(out) or not path.is_file() or digest(path) != sha:
            raise ValueError("Frozen evidence changed: " + name)


def check_decode(out, ids):
    errors = []
    for h in ids:
        doc = json.loads((out / f"predict/{h}.json").read_text())
        if len(doc["predictions"]) != 90 or len(doc["checks"]) != 10:
            raise ValueError("Incomplete transfer predictions.")
        for item in doc["checks"]:
            if not item["agreement"] or not 0 <= item["max_diff"] < 0.01:
                raise ValueError("Applied weights disagreed with the cached decoder.")
            errors.append(item["max_diff"])
    return {"greedy_audits": len(errors), "max_logit_error": max(errors)}


def backend_pin(backend):
    if backend == "public":
        return {"replay_sha256": digest(Path(__file__).parent / "workers" / "core.py")}
    if backend != "scicert":
        raise ValueError("Unknown intervention replay backend.")
    try:
        from scicert.language.v1 import compiler
    except ImportError as exc:
        raise ValueError("This run requires the separately installed SciCert checker used to create it.") from exc
    return {"compiler_sha256": digest(Path(compiler.__file__))}


def check_backend(protocol, expected=None):
    backend = protocol.get("backend", "scicert")
    if expected is not None and backend != expected:
        raise ValueError("Intervention replay backend differs from the experiment plan.")
    if ("compiler_sha256" in protocol) != (backend == "scicert") or ("replay_sha256" in protocol) != (
        backend == "public"
    ):
        raise ValueError("Inconsistent intervention replay backend.")
    if any(protocol.get(key) != value for key, value in backend_pin(backend).items()):
        raise ValueError("The intervention replay implementation differs from the pinned build.")
    return backend


def check_core(out, ids, backend="public"):
    if backend == "public":
        from .workers.core import SETTINGS, encode, typed

        errors = []
        for h in ids:
            for arm in ARMS:
                for goal in (0, 1):
                    path = out / f"core/{h}{arm}{goal}.json"
                    obj = json.loads(path.read_text())
                    bodies = obj["program"]["bodies"]
                    error = obj["max_err"]
                    if (
                        obj["backend"] != backend
                        or obj["history"] != h
                        or obj["program_id"] != path.stem
                        or obj["test_inputs"] != SETTINGS
                        or not 1 <= obj["unique_inputs"] <= SETTINGS
                        or len(obj["result_sha256"]) != len(bodies)
                        or len(obj["panels"]) != 7
                        or len(obj["tests"]) != 6
                        or len(obj["results"]) != 6
                        or encode(obj["program"]) != encode(typed(bodies))
                        or type(error) not in (float, int)
                        or not math.isfinite(error)
                        or error < 0
                        or path.with_suffix(".sci").exists()
                    ):
                        raise ValueError("Incomplete exact formula evidence.")
                    errors.append(error)
        return dict(
            backend=backend,
            typed_programs=len(errors),
            test_inputs=SETTINGS * len(errors),
            public_replays=len(errors),
            max_numeric_error=max(errors),
        )
    if backend != "scicert":
        raise ValueError("Unknown intervention replay backend.")
    errors = []
    tests = 0
    for h in ids:
        for arm in ARMS:
            for goal in (0, 1):
                path = out / f"core/{h}{arm}{goal}.json"
                obj = json.loads(path.read_text())
                if (
                    obj["source_sha256"] != "sha256:" + digest(path.with_suffix(".sci"))
                    or len(obj["tests"]) != 6
                    or len(obj["results"]) != 6
                ):
                    raise ValueError("Incomplete SciCert evidence")
                errors.append(obj["max_err"])
                tests += len(obj["tests"])
                if obj.get("receipt", {}).get("outcome") != "SUCCESS":
                    raise ValueError("Missing SciCert replay receipt")
    return dict(
        compiled_programs=len(errors), test_inputs=tests, public_replays=len(errors), max_numeric_error=max(errors)
    )


def code_pins():
    base = Path(__file__).resolve().parent
    return {p.relative_to(base).as_posix(): digest(p) for p in sorted((base / "workers").glob("*.py"))}


def history_ids(seed, histories):
    if type(seed) is not int or not 0 <= seed <= 2**53 - 33 or type(histories) is not int or not 1 <= histories <= 32:
        raise ValueError("Expected a nonnegative first history ID and 1 to 32 independent histories.")
    return list(range(seed, seed + histories))


def run(
    out: Path, model_dir: Path, seed: int, histories: int, update: Callable[[str], None], *, backend: str = "public"
) -> dict:
    """Collect fresh synthetic panels, train five teaching arms and grade frozen transfer predictions."""
    implementation = backend_pin(backend)
    start = time.monotonic()
    ids = history_ids(seed, histories)
    if out.is_symlink():
        raise ValueError("Expected a new intervention directory.")
    out.mkdir(parents=True, exist_ok=True)
    out = out.resolve()
    if any(out.iterdir()):
        raise ValueError("Intervention directory must be empty.")
    model_dir = model_dir.resolve(strict=True)
    model_files = {
        p.name: digest(p) for p in model_dir.iterdir() if p.is_file() and p.suffix in (".json", ".safetensors", ".txt")
    }
    if model_files.get("model.safetensors") != BASE:
        raise ValueError("The local checkpoint differs from the study model.")
    protocol = dict(
        started=now(),
        study="Language fields intervention",
        histories=ids,
        arms=ARMS,
        checkpoints=[1, 2, 4],
        model="HuggingFaceTB/SmolLM2-135M",
        revision=REVISION,
        model_files=model_files,
        sources=code_pins(),
        backend=backend,
        **implementation,
        operator_sha256=digest(Path(__file__)),
        development_fields=["Mechanical damping", "Thermal response", "Hydraulic flow", "Mechanical damping"],
        held_fields=["Optical diffraction", "Stellar transit photometry", "Room acoustics"],
        development_per_history_generation=192,
        held_per_history_field=1024,
        settings_per_lab=12,
        goals=["Distinguish two mechanisms", "Confirm a positive effect under the less favorable mechanism"],
        primary_metric="Equal-weight mean expected success per history across the six held field and goal combinations",
        primary_comparison="C versus Z, generation 4 fresh student with matching arm ledger",
        bootstrap=dict(draws=10000, seed=20261222, unit="paired history", interval="percentile 95%"),
        sft=dict(
            module="last MLP down projection",
            rank=8,
            parameters=16896,
            objective="teacher-forced constrained token cross entropy",
            optimizer="AdamW",
            learning_rate=0.0025,
            steps_per_author_update=8,
            steps_per_fresh_student=24,
        ),
    )
    save(out / "protocol.json", protocol)
    for name in ("fit", "predict", "core"):
        (out / name).mkdir()

    def batch(name, parallel=True):
        slots = min(len(ids), 4) if parallel else 1
        prefix = [backend] if name in ("collect", "core") else []
        workers(out, name, [prefix + ids[i::slots] for i in range(slots)], model_dir, update)

    update("Collecting development proposals and fitting author and fresh student adapters")
    batch("train")
    batch("collect", False)
    trained = freeze(
        out,
        "training-freeze.json",
        [*list((out / "fit").iterdir()), out / "protocol.json", out / "traces.jsonl", out / "versions.json"],
    )
    update("Training data and checkpoints frozen. Decoding transfer formulas and matched controls")
    batch("decode")
    audits = check_decode(out, ids)
    verify(out, trained)
    pregrade = freeze(
        out,
        "predictions-freeze.json",
        [out / p for p in trained] + [out / "training-freeze.json", *list((out / "predict").iterdir())],
    )
    verify(out, pregrade)
    update(
        "Predictions frozen. Scoring held fields and checking generated functions with "
        + ("exact arithmetic" if backend == "public" else "SciCert")
    )
    batch("grade", False)
    batch("core")
    audits.update(check_core(out, ids, backend))
    verify(out, pregrade)
    summary = report(out, ids, audits, start)
    freeze(out, "artifacts.json", [p for p in out.rglob("*") if p.is_file()])
    update("All matched arms, checkpoints and replay checks complete")
    return summary


def report(out, ids, audits, start):
    groups = {}
    with (out / "cases.csv").open() as f:
        rows = list(csv.DictReader(f))
    if len(rows) != len(ids) * 5 * 6 * (11 + 11 + 12):
        raise ValueError("Missing paired controls")
    for r in rows:
        key = int(r["h"]), r["arm"], int(r["g"]), r["who"]
        groups.setdefault(key, []).append(r)
    aggregated = []
    by_key = {}
    for key, samples in sorted(groups.items()):
        h, arm, g, who = key
        pairs = {(int(r["d"]), int(r["goal"])) for r in samples}
        if len(samples) != 6 or pairs != {(d, v) for d in (3, 4, 5) for v in (0, 1)}:
            raise ValueError("Missing or duplicated field and goal combination")
        scores = {
            name: statistics.fmean(float(r[name]) for r in samples)
            for name in (
                "success",
                "observed",
                "oracle",
                "random",
                "specialist",
                "optimum",
                "first",
                "novel",
                "constant",
            )
        }
        if not all(0 <= v <= 1 for v in scores.values()):
            raise ValueError("Invalid score")
        by_key[key] = scores
        aggregated.append(dict(history=h, arm=arm, generation=g, role=who, **scores))
    table(out / "histories.csv", aggregated)
    n = len(ids)
    rng = random.Random(20261222)
    draws = [rng.choices(range(n), k=n) for _ in range(10000)]
    comparisons = []
    arms = {}
    for arm in ARMS:

        def series(name, g=4, a=arm, metric="success"):
            return [by_key[h, a, g, name][metric] for h in ids]

        scores = series("student")
        current = statistics.fmean(scores)
        baselines = {
            name: series(name)
            for name in (
                "empty_frozen",
                "frozen",
                "empty_student",
                "teacher",
                "latest",
                "opposite_student",
                "generic_student",
                "wrong_student",
            )
        }
        baselines.update(
            g1_student=series("student", 1),
            g2_student=series("student", 2),
            fixed_author_student=series("student", 4, "Z"),
        )
        arms[arm] = dict(
            student=current,
            observed=statistics.fmean(series("student", metric="observed")),
            **{key: statistics.fmean(vals) for key, vals in baselines.items()},
        )
        for key, vals in baselines.items():
            diff = [100 * (x - y) for x, y in zip(scores, vals)]
            boot = sorted(sum(diff[i] for i in resample) / n for resample in draws)
            comparisons.append(
                dict(
                    arm=arm,
                    control=key,
                    student=current,
                    baseline=statistics.fmean(vals),
                    delta_pp=statistics.fmean(diff),
                    low_pp=boot[249],
                    high_pp=boot[9749],
                    wins=sum(x > 0 for x in diff),
                    ties=sum(x == 0 for x in diff),
                    losses=sum(x < 0 for x in diff),
                )
            )
    table(out / "comparisons.csv", comparisons)
    primary = next(r for r in comparisons if r["arm"] == "C" and r["control"] == "fixed_author_student")
    counts = dict(
        histories=n,
        development_labs=n * 4 * 192,
        proposals=n * 5 * 4 * 2 * 24,
        winning_traces=n * 5 * 4 * 2,
        settings_per_lab=12,
        held_labs=n * 3 * 1024,
        held_goal_pairs=n * 3 * 1024 * 2,
        student_checkpoints=n * 5 * 3,
        mismatch_checkpoints=n * 5 * 2,
        graded_rows=len(rows),
    )
    result = dict(
        model="SmolLM2-135M",
        histories=list(ids),
        counts=counts,
        arms=arms,
        primary=primary,
        audits=audits,
        completed=now(),
        seconds=round(time.monotonic() - start, 2),
    )
    save(out / "summary.json", result)

    md = [
        "# Local intervention experiment",
        "",
        f"Run IDs {ids[0]}–{ids[-1]} ({n} histories). "
        f"The generation 4 graded student (C) scored {primary['student']:.2%} against "
        f"{primary['baseline']:.2%} for its fixed-author control (Z). "
        f"The paired difference was {primary['delta_pp']:+.2f} percentage points "
        f"(95% bootstrap interval {primary['low_pp']:+.2f} to {primary['high_pp']:+.2f}). "
        f"C won {primary['wins']} histories, tied {primary['ties']} and lost {primary['losses']}.",
        "",
        "## Held-field success",
        "",
        "Success is the mean analytical probability of a correct outcome, equally weighted across "
        "three held fields and two goals within each history. Observed success uses sampled outcomes. "
        "The raw model has an empty ledger. Frozen uses the same ledger as the student.",
        "",
        "| Feedback | Raw | Frozen | G1 student | G2 student | G4 author | G4 student | G4 observed |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for a, s in arms.items():
        md.append(
            f"| {a} · {ARMS[a]} | "
            + " | ".join(
                f"{s[key]:.2%}"
                for key in ("empty_frozen", "frozen", "g1_student", "g2_student", "teacher", "student", "observed")
            )
            + " |"
        )
    md.extend(
        [
            "",
            "## Method and checks",
            "",
            f"- The local SmolLM2-135M generator sampled {counts['proposals']:,} three-token formulas across "
            f"{counts['development_labs']:,} fresh simulated development labs. Each lab has 12 settings. "
            f"Arms share the lab panels. The model reads the field, goal and previous formulas. "
            f"The simulator applies the formulas to the readings and scores them.",
            f"- {counts['winning_traces']} winners supplied supervised targets. Each adaptive author took "
            "eight AdamW steps per generation. Each fresh student started from the base weights and took "
            "24 steps on its cumulative ledger. Rank-eight LoRA updates affect the final MLP down projection.",
            f"- Before grading, the driver hashed the checkpoints and decoded predictions. Grading then "
            f"used {counts['held_labs']:,} fresh held labs ({counts['held_goal_pairs']:,} lab-goal pairs). "
            "The held fields are optical diffraction, stellar transit photometry and room acoustics.",
            f"- {audits['greedy_audits']} generation 4 spot checks verified greedy decoding from applied "
            f"weights against cached scores. Maximum logit discrepancy was {audits['max_logit_error']:.3g}.",
            (
                f"- Exact rational replay checked {audits['typed_programs']} typed programs across "
                f"{audits['test_inputs']:,} program and setting pairs. Each program covers all development "
                "and held settings, with repeated input tuples evaluated once. The receipts bind the panel "
                "order and exact results. Scientific interpretation requires separate evidence."
                if audits.get("backend") == "public"
                else f"- SciCert compiled {audits['compiled_programs']} programs and checked {audits['test_inputs']} "
                f"inputs against exact arithmetic. It replayed {audits['public_replays']} receipts "
                f"across all {n} histories."
            ),
            "",
            "## Interpretation",
            "",
            "C and Z use the same graded feedback. Their comparison tests the effect of updating the author. "
            "Student versus frozen with the same ledger tests the effect of updating the student. "
            "The bootstrap resamples paired histories 10,000 times. With few histories the intervals are "
            "descriptive. These tasks use synthetic panels and constrained formulas. Results cannot establish "
            "general reasoning gains or transfer to real observations.",
            "",
            "## Evidence",
            "",
            "protocol.json specifies seeds through history IDs and records model and code hashes. "
            "fit contains development panels, proposals, training losses and checkpoints. "
            "traces.jsonl contains winning training examples. predict contains ungraded formulas and mismatch "
            "adapters. Both freeze manifests record timestamps and file digests. cases.csv, histories.csv and "
            "comparisons.csv retain field scores, history summaries and paired differences. core contains "
            "generated programs and their execution checks. artifacts.json indexes all preceding artifacts.",
            "",
        ]
    )
    if n < 8:
        md[2] = "Small-run diagnostic only. " + md[2]
    (out / "summary.md").write_text("\n".join(md))
    return result


def _manifest(out: Path, name: str, expected: set[str]):
    file = out / name
    if file.is_symlink():
        raise ValueError("A regular manifest is required.")
    doc = json.loads(file.read_text())
    verify(out, doc["sha256"], expected)
    return datetime.fromisoformat(doc["time"])


def evidence(out: Path, *, backend: str | None = None) -> list[dict]:
    """Validate provenance and replay every arm, then emit independent held score pairs."""
    from .workers.audit import validate

    if out.is_symlink():
        raise ValueError("A regular study directory is required.")
    out = out.resolve(strict=True)
    try:
        all_files = {
            f.relative_to(out).as_posix() for f in out.rglob("*") if f.is_file() and f != out / "artifacts.json"
        }
        closed = _manifest(out, "artifacts.json", all_files)
        protocol = json.loads((out / "protocol.json").read_text())
        backend = check_backend(protocol, backend)
        ids = protocol["histories"]
        if ids != history_ids(ids[0], len(ids)) or any(type(h) is not int for h in ids):
            raise ValueError("Missing or overlapping histories.")
        if (
            protocol["model_files"]["model.safetensors"] != BASE
            or protocol["arms"] != ARMS
            or protocol["checkpoints"] != [1, 2, 4]
        ):
            raise ValueError("Invalid intervention protocol.")
        training = {"protocol.json", "versions.json", "traces.jsonl"}
        training.update(f"fit/{h}{s}" for h in ids for s in (".json", ".npz", "-panels.npz"))
        predicted = training | {"training-freeze.json"} | {f"predict/{h}{s}" for h in ids for s in (".json", ".npz")}
        trained = _manifest(out, "training-freeze.json", training)
        decoded = _manifest(out, "predictions-freeze.json", predicted)
        summary = json.loads((out / "summary.json").read_text())
        if (
            not datetime.fromisoformat(protocol["started"])
            <= trained
            <= decoded
            <= datetime.fromisoformat(summary["completed"])
            <= closed
        ):
            raise ValueError("Intervention evidence is out of order.")
        if summary["histories"] != ids or summary["audits"] != {
            **check_decode(out, ids),
            **check_core(out, ids, backend),
        }:
            raise ValueError("Formula or adapter audit does not match the summary.")
        return validate(out, ids, backend)
    except (OSError, KeyError, TypeError, IndexError, AttributeError, OverflowError) as exc:
        raise ValueError("Incomplete or invalid intervention evidence.") from exc
