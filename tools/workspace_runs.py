"""Reproducible experiments with private staging and folder-scoped publication."""

from datetime import datetime, timezone
from pathlib import Path
import re
import secrets
import tempfile
import time

from rsi import report
from rsi_capture import COSTS, Recorder, canonical, digest, load_json, require
import rsi_example


def _sensor(directory, update):
    for action in ("collect", "train", "evaluate"):
        update(action)
        require(rsi_example.main([action, "--work", str(directory)]) == 0, "Experiment stopped.")
    metrics = Recorder(directory / "evaluation").events[-1]["data"]["metrics"]
    return {"message": "Collected 32 synthetic decisions, trained for 8 epochs and evaluated 16 held-out cases.",
            "metrics": metrics, "practice": "practice"}


def _cases(text):
    rows = [load_json(line) for line in text.splitlines() if line.strip()]
    require(0 < len(rows) <= 200, "Use 1 to 200 practice decisions.")
    for row in rows:
        require(isinstance(row, dict) and set(row) <= {"id", "episode", "prompt", "allowed", "target", "training_use", "capture"}
                and isinstance(row.get("prompt"), str) and 0 < len(row["prompt"]) <= 10000,
                "Expected a practice prompt, visible choices and a target.")
        choices = row.get("allowed", re.findall(r"(?m)^([a-z][a-z_0-9]*) — ", row["prompt"]))
        require(isinstance(choices, list) and 2 <= len(choices) <= 50
                and all(isinstance(c, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", c) for c in choices)
                and len(set(choices)) == len(choices) and row.get("target") in choices,
                "The correct action must be one of the visible choices.")
        row["allowed"] = choices
    return rows


def _practice(directory, text, ask, update):
    # This is a replay of exposed practice decisions. Never pass the expected
    # response to the model before scoring, or treat these as independent tests.
    cases = _cases(text)
    stamp = datetime.now(timezone.utc).isoformat()
    rights = "Local practice only. No training or redistribution."
    scores = []
    history = []
    for generation, group in enumerate(("baseline", "feedback")):
        run = Recorder(directory / group)
        lineage = dict(parent_run="baseline", teacher="past action feedback", control="baseline") if generation else {}
        run.append("run", family="action-replay", run_id=group, seed=0, origin="local",
                   task="Replay visible research actions", split="development", actor=ask.model,
                   solver="local constrained choice", generation=generation, rights=rights, cutoff=stamp,
                   feedback="outcome", training_use="local_teaching_only", evaluation_group=group,
                   exposed=True, independent=False, budget={"decisions": len(cases)}, **lineage,
                   sources=[dict(id="prompts", rights=rights, available=stamp, training_use="local_teaching_only",
                                 sha256=digest(canonical([c["prompt"] for c in cases])))])
        correct = []
        for step, case in enumerate(cases, 1):
            update(f"{group} · {step}/{len(cases)}")
            request = case["prompt"]
            if generation and history:
                request += "\nEarlier practice feedback, oldest first:\n" + "\n".join(history[-3:])
            started = time.monotonic()
            action = ask.choose(request, case["allowed"])
            elapsed = time.monotonic() - started
            run.append("decision", step=step, learner_input=request, target=action, allowed=case["allowed"],
                       visible_sources=["prompts"], arguments={}, budget_left=len(cases) - step + 1,
                       prediction="Matches the practice reference", falsifier="Different action",
                       artifacts=[run.store(f"answer-{step}", action.encode())])
            hit = action == case["target"]
            if hit:
                correct.append(step)
            if generation:
                history.append(f"Step {step}: {action} was {'correct' if hit else 'incorrect'}. "
                               f"Reference action: {case['target']}.")
            obs = dict(match=hit, reference=case["target"])
            cost = dict.fromkeys(COSTS)
            cost.update(model_calls=1, wall_seconds=elapsed)
            run.append("outcome", step=step, status="completed", observation=obs, cost=cost,
                       evidence=[run.store(f"score-{step}", canonical(obs))])
        metrics = [dict(group=group, name="Exact matches", value=len(correct), unit="decisions"),
                   dict(group=group, name="Match rate", value=len(correct) / len(cases), unit="fraction")]
        run.append("review", reviewer="Local reference comparison", disposition="practice",
                   approved_steps=correct, limitations="Exposed practice replay only. No independent evaluation.",
                   metrics=metrics)
        scores.extend(metrics)
    (directory / "report.json").write_bytes(report([directory / "baseline", directory / "feedback"]))
    return dict(message=f"Replayed {len(cases)} practice decisions with and without earlier feedback.",
                metrics=scores, practice="feedback")


def experiment(args, folder, ask, update, practice=None):
    mode = args.get("study", "files" if args.get("path") else "sensor")
    require(mode in ("sensor", "files", "saved"), "Choose sensor, files or saved practice.")
    out = args.get("output", "runs/" + mode + "-" + secrets.token_hex(5))
    require(isinstance(out, str) and out, "Choose a new output directory.")
    try:
        folder.list(out)
    except FileNotFoundError:
        pass
    else:
        raise ValueError("Choose a new output directory.")
    with tempfile.TemporaryDirectory() as scratch:
        root = Path(scratch).resolve()
        if mode == "sensor":
            result = _sensor(root, update)
        else:
            require(mode != "saved" or practice, "There is no local practice collection.")
            text = practice if mode == "saved" else folder.read(args["path"])
            result = _practice(root, text, ask, update)
        update("Publishing results")
        for path in sorted(root.rglob("*"), key=lambda p: p.name == "report.json"):
            if path.is_file():
                folder.write(f"{out}/{path.relative_to(root)}", path.read_text(encoding="utf-8"))
    return dict(result, output=out, report=f"{out}/report.json", capture=f"{out}/{result['practice']}")
