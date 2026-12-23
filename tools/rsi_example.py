"""Collect, learn and evaluate a local choice between two estimators on synthetic readings."""

import argparse
import math
import os
import random
import statistics
import sys
from datetime import datetime, timezone
from pathlib import Path

from rsi import export, report
from rsi_capture import COSTS, Recorder, canonical, digest, load_json, publish, read_file, require

METHODS = {"mean": statistics.mean, "median": statistics.median}
EPOCHS = 8
PRACTICE = (11, 32)
HELD_OUT = (73, 16)
SCHEMA = "imbra.example.estimator/v1"


def samples(seed, count):
    """Balanced synthetic sensor batches with and without an outlying reading."""
    rng = random.Random(seed)
    for index in range(count):
        truth, scale = rng.randrange(1000, 9000), rng.randint(1, 2)
        offsets = [-2, -1, 0, 1, rng.randint(20, 30)] if index % 2 else [-2, -1, -1, 1, 3]
        readings = [truth + scale * v for v in offsets]
        rng.shuffle(readings)
        yield readings, truth


def feature(values):
    return (max(values) - min(values)) / 20


def capture(work, model=None):
    held = model is not None
    name = "evaluation" if held else "practice"
    seed, total = HELD_OUT if held else PRACTICE
    rights = "Synthetic example generated locally"
    use = "none" if held else "local_teaching_only"
    cases = list(samples(seed, total))
    now = datetime.now(timezone.utc).isoformat()
    source = dict(id="readings", rights=rights, available=now, training_use=use,
                  sha256=digest(canonical([values for values, _ in cases])))
    run = Recorder(work / name)
    require(not run.events, "Choose a fresh directory for each experiment")
    lineage = {}
    if held:
        lineage = dict(parent_run="practice", teacher="range rule", control="Always use the mean",
                       model_sha256=digest(canonical(model)))
    run.append("run", family="sensor-estimation", run_id=name, seed=seed, origin="synthetic",
               task=f"Estimate the sensor reference · {name}", split="heldout" if held else "development",
               actor="linear classifier" if held else "range rule", solver="mean or median",
               generation=int(held), rights=rights, cutoff=now, feedback="outcome", training_use=use,
               evaluation_group=name, exposed=not held, independent=False, sources=[source],
               budget={"decisions": total}, **lineage)
    correct, baseline, errors = [], 0, []
    for step, (values, truth) in enumerate(cases, 1):
        spread = feature(values)
        use_median = model["bias"] + model["weight"] * spread >= 0 if held else spread > 0.8
        method = "median" if use_median else "mean"
        run.append("decision", step=step, learner_input=canonical(values).decode(), target=method,
                   allowed=list(METHODS), visible_sources=["readings"], arguments={},
                   budget_left=total - step + 1, prediction="Absolute error below half a unit",
                   falsifier="Absolute error at least half a unit")
        estimate = METHODS[method](values)
        error = abs(estimate - truth)
        errors.append(error)
        baseline += int(abs(statistics.mean(values) - truth) < 0.5)
        if error < 0.5:
            correct.append(step)
        observation = dict(reference=truth, estimate=estimate, absolute_error=error)
        run.append("outcome", step=step, status="completed", observation=observation,
                   cost={key: None for key in COSTS},
                   evidence=[run.store(f"observation-{step}", canonical(observation))])
    scores = [("Successful estimates", len(correct), "cases"), ("Cases", total, "cases"),
              ("Success rate", len(correct) / total, "fraction"),
              ("Always mean success rate", baseline / total, "fraction"),
              ("Mean absolute error", statistics.mean(errors), "sensor units")]
    run.append("review", reviewer="Automatic synthetic reference check",
               disposition="exclude" if held else "practice", approved_steps=[] if held else correct,
               limitations="Synthetic demonstration only. No independent review or real-world validation.",
               metrics=[dict(name=k, value=v, unit=u, group=name) for k, v, u in scores])


def training_rows(work):
    data = read_file(work, "practice.jsonl")
    require(data == export([work / "practice"], practice=True), "Practice export changed")
    rows = [load_json(line) for line in data.splitlines()]
    require([row["prompt"] for row in rows] == [canonical(v).decode() for v, _ in samples(*PRACTICE)]
            and all(row["target"] in METHODS for row in rows), "Expected the synthetic practice set")
    return data


def state(work, name, data):
    obj = load_json(read_file(work, name))
    require(obj["schema"] == SCHEMA and obj["practice_sha256"] == digest(data)
            and type(obj["epoch"]) is int and 0 < obj["epoch"] <= EPOCHS
            and all(type(obj[k]) in (float, int) and abs(obj[k]) < 100 for k in ("weight", "bias")),
            "Incompatible model or practice rows")
    return obj


def train(work, resume, pause):
    require(not (work / "model.json").exists(), "Training has already finished")
    data = training_rows(work)
    model = (state(work, "checkpoint.json", data) if resume else
             dict(schema=SCHEMA, practice_sha256=digest(data), epoch=0, bias=0.0, weight=0.0))
    rows = [load_json(line) for line in data.splitlines()]
    require(rows and (resume or not (work / "checkpoint.json").exists()), "Resume the checkpoint")
    for epoch in range(model["epoch"] + 1, EPOCHS + 1):
        # Online logistic regression using only the visible readings and reviewed action.
        for row in rows:
            x = feature(load_json(row["prompt"]))
            p = 1 / (1 + math.exp(-(model["bias"] + model["weight"] * x)))
            update = 0.2 * ((row["target"] == "median") - p)
            model["bias"] += update
            model["weight"] += update * x
        model["epoch"] = epoch
        if epoch == pause:
            publish(work / "checkpoint.json", canonical(model))
            print("Checkpoint saved. Resume training to finish.")
            return 75
    publish(work / "model.json", canonical(model))
    return 0


def setup(work, pause):
    def command(action):
        return [sys.executable, "-B", str(Path(__file__).resolve()), action, "--work", str(work)]

    jobs = []
    for kind, title in (("collect", "Collect synthetic sensor decisions"),
                        ("train", "Train an estimator selector"), ("evaluate", "Score held-out readings")):
        job = dict(id=kind, title=title, kind=kind, cwd=str(work), argv=command(kind), once=True)
        if jobs:
            job["requires"] = [jobs[-1]["id"]]
        if kind == "train":
            job.update(resume_argv=command("resume"), checkpoints=["checkpoint.json"])
            if pause:
                job["argv"] += ["--pause-after", str(pause)]
        jobs.append(job)
    publish(work / "jobs.json", canonical({"jobs": jobs}))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("setup", "collect", "train", "resume", "evaluate"))
    parser.add_argument("--work", type=Path, required=True, help="Private directory outside the repository")
    parser.add_argument("--pause-after", type=int, choices=range(1, EPOCHS))
    args = parser.parse_args(argv)
    work = args.work.resolve()
    require(not args.work.is_symlink() and not work.is_relative_to(Path(__file__).resolve().parents[1]),
            "Choose a private directory outside the repository")
    require(not args.pause_after or args.action in ("setup", "train"), "Only training can pause")
    work.mkdir(mode=0o700, exist_ok=True)
    require(work.stat().st_uid == os.getuid() and not work.stat().st_mode & 0o077,
            "Use a private working directory (0700)")
    if args.action == "setup":
        setup(work, args.pause_after)
    elif args.action == "collect":
        capture(work)
        publish(work / "practice.jsonl", export([work / "practice"], practice=True))
    elif args.action == "evaluate":
        model = state(work, "model.json", training_rows(work))
        require(model["epoch"] == EPOCHS, "Training incomplete")
        capture(work, model)
        publish(work / "report.json", report([work / "practice", work / "evaluation"]))
    else:
        return train(work, args.action == "resume", args.pause_after)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError, KeyError) as error:
        sys.exit(str(error))
