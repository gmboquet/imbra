#!/usr/bin/env python3
"""Prepare local RSI reports and reviewed examples. No imported file is executed."""

import argparse
import math
from pathlib import Path
import sys

from rsi_capture import (COSTS, MAX_FILE, Recorder, canonical, digest, fields, load_json,
                         publish, read_file, require, text, valid_id)


def fact(label, value):
    return dict(label=label, value=str(value))


def metric(name, value, unit, group):
    return dict(name=name, value=value, unit=unit, group=group)


def card(key, title, kind, facts, steps=(), warnings=(), metrics=(), partial=False):
    return dict(id=key, title=title, kind=kind, facts=facts, steps=list(steps), warnings=list(warnings),
                metrics=list(metrics), status="partial" if partial else "recorded")


def checked_file(root, ref, expected):
    require(ref["file"] == expected, "Unexpected artifact location")
    raw = read_file(root, expected)
    require(ref["bytes"] == len(raw) and ref["sha256"] == digest(raw), "Artifact checksum mismatch")
    return raw


def read_step(root, folder, entry=None):
    before_name, after_name = folder + "/before.json", folder + "/after.json"
    raw = (checked_file(root, entry["after"], after_name) if entry else read_file(root, after_name))
    after = load_json(raw)
    if entry:
        require(entry["before"] == after["before"], "Decision reference mismatch")
    before = load_json(checked_file(root, after["before"], before_name))
    for stream in ["stdout", "stderr"]:
        checked_file(root, after[stream], folder + "/" + stream)
    fields(before, "id", "target")
    require(before["id"] == after["id"] and before["policy"] == after["policy"]
            and type(after["success"]) is bool and after["success"] == (after["exit_code"] == 0),
            "Decision and outcome disagree")
    if entry:
        require(entry["id"] == before["id"] and entry["action"] == before["target"]
                and entry["success"] == after["success"], "Index disagrees with action")
    step = dict(step=before["step"], action=before["target"],
                status=after["feedback"]["status"] if after["success"] else "failed", repair_of=0)
    return before, after, step


def indexed_runs(root, export=False):
    index = load_json(read_file(root, "index.json"))
    checked_file(root, index["run"], "run.json")
    cards, rows, seen = [], [], set()
    policy = index["policy"]
    if export:
        require(policy["split"] == "development" and policy["training_use"] == "local_teaching_only"
                and policy["production_training"] is False and policy["exposed"] is True
                and policy["feedback"] == "practice_only" and policy["independent"] is False
                and policy["release"] == "none", "Expected a local teaching run")
    require(1 <= len(index["episodes"]) <= 64, "Invalid episode count")
    for episode, details in index["episodes"].items():
        require(valid_id(episode) and len(episode) <= 88, "Invalid episode")
        steps = []
        require(len(details["entries"]) == details["attempts"] <= 500, "Invalid decision count")
        for i, entry in enumerate(details["entries"], 1):
            before, after, step = read_step(root, f"{episode}/{i:02}", entry)
            require(before["episode"] == episode and before["family"] == index["family"]
                    and step["step"] == i and before["id"] not in seen and before["policy"] == policy,
                    "Episode mismatch or duplicate action")
            seen.add(before["id"])
            steps.append(step)
            if export and after["permissions"].get("include_action_demo") is True and after["success"]:
                require(after["permissions"]["release"] == "none" and text(before["prompt"], 100000)
                        and before["target"] in before["allowed_tools"], "Unapproved training row")
                rows.append(dict(id=before["id"], episode=episode, prompt=before["prompt"], target=before["target"]))
        cards.append(card(f"episode-{episode}", episode, "collection",
                          [fact("Family", index["family"]), fact("Split", policy["split"]),
                           fact("Training use", policy["training_use"]), fact("Budget", details["budget"]),
                           fact("Exposure", policy["exposed"]), fact("Independent", policy["independent"])],
                          steps, ["Scripted teaching actions. Do not treat them as independent evaluation."]))
    if export:
        # Prove the prepared rows match the pre-action inputs and the declared teaching targets.
        prior = [load_json(line) for line in read_file(root, "train.jsonl").splitlines()]
        require(len(rows) == index["rows"] and rows == prior, "Training examples disagree with decisions")
    return cards, rows


def harness_cards(root):
    folder = root / "Harness" if (root / "Harness").is_dir() else root
    require(not folder.is_symlink(), "Unexpected collection link")
    cards = []
    run = folder / "Run" if (folder / "Run").is_dir() else folder
    if (run / "index.json").is_file() and (run / "run.json").is_file():
        cards.extend(indexed_runs(run)[0])
    for name, title in [("Policy", "Learned tool policy"), ("Qwen", "Model-selected actions")]:
        source = folder / name if (folder / name).is_dir() else folder
        if not (source / "summary.json").is_file():
            continue
        doc = load_json(read_file(source, "summary.json"))
        key = "steps" if name == "Policy" else "history"
        if "policy" not in doc or key not in doc:
            continue
        steps, scores = [], []
        require(1 <= len(doc[key]) <= 500, "Unexpected action count")
        for i, row in enumerate(doc[key], 1):
            before, after, step = read_step(source, f"{i:02}")
            require(step["step"] == i and before["policy"] == doc["policy"]
                    and row.get("tool", row.get("action")) == step["action"], "Mismatched action")
            steps.append(step)
            if name == "Policy":
                scores.append(metric("Choice probability", row["probability"], "fraction",
                                     f'{i} · {step["action"]} · without history {row["no_history_choice"]}'))
        cards.append(card("actions-" + name, title, "collection",
                          [fact("Split", doc["policy"]["split"]), fact("Independent", doc["policy"]["independent"]),
                           fact("Training use", doc["policy"]["training_use"])],
                          steps, ["A dispatched action can return a negative scientific result."], scores))
    source = folder / "Training" if (folder / "Training").is_dir() else folder
    if (source / "report.json").is_file():
        doc = load_json(read_file(source, "report.json"))
        if "target_counts" in doc:
            scores = [metric(k, v, unit, stage) for stage in ("before", "after") for k, unit in
                      [("cross_entropy_nats", "nats"), ("correct", "decisions"), ("mean_target_probability", "fraction")]
                      for v in [doc[stage][k]]]
            cards.append(card("selector", "Tool selector training", "training",
                              [fact(k, doc[k]) for k in ("model", "examples", "held_out_examples", "steps",
                                                        "seed", "trainable_parameters", "frozen_parameters")],
                              metrics=scores, warnings=[] if doc["held_out_examples"] else
                              ["No held-out examples. These scores measure fit to the teaching data."]))
    return cards


def capture_card(run):
    run.verify_objects()
    data = run.events[0]["data"]
    review = run.events[-1]["data"] if run.events[-1]["kind"] == "review" else None
    steps, scores = [], []
    outcomes = [e["data"] for e in run.events if e["kind"] == "outcome"]
    for e in run.events:
        if e["kind"] == "decision":
            action = e["data"]
            n = action["step"]
            status = outcomes[n-1]["status"] if n <= len(outcomes) else "pending"
            steps.append(dict(step=n, action=action["target"], status=status, repair_of=action.get("repair_of", 0)))
    for k in COSTS:
        values = [o["cost"][k] for o in outcomes]
        if values and None not in values:
            scores.append(metric(k, sum(values), "seconds" if k.endswith("seconds") else "count", "Resources"))
    facts = [fact(k, data[k]) for k in ("family", "task", "origin", "generation", "parent_run", "teacher",
             "actor", "solver", "seed", "control", "evaluation_group", "split", "independent", "exposed",
             "feedback", "cutoff", "rights", "training_use") if k in data]
    facts += [fact("Final event SHA-256", run.previous), fact("Review", review["disposition"] if review else "Pending")]
    return card(data["run_id"], data["task"], "collection", facts, steps,
                [review["limitations"]] if review else ["Unreviewed run. Export is disabled."],
                scores + (review["metrics"] if review else []), not review)


def read_cards(root):
    require(root.is_dir() and not root.is_symlink(), "Select a local experiment directory")
    if (root / "00001.json").is_file():
        return [capture_card(Recorder(root))]
    from rsi_tables import discovery_cards
    from rsi_history import history_cards
    cards = discovery_cards(root)
    if not cards:
        cards = harness_cards(root) + history_cards(root)
    require(cards, "No supported experiment records found")
    return cards


def report(roots):
    cards = [c for root in roots for c in read_cards(root)]
    return encode_report(cards)


def encode_report(cards):
    require(isinstance(cards, list) and all(
        isinstance(c, dict) and set(c) == {"id", "title", "kind", "status", "facts", "warnings", "steps", "metrics"}
        and c["kind"] in ("experiment", "collection", "training") and c["status"] in ("partial", "recorded")
        and all(isinstance(c[k], list) for k in ("facts", "warnings", "steps", "metrics")) for c in cards),
        "Unexpected report fields")
    require(1 <= len(cards) <= 128 and len({c["id"] for c in cards}) == len(cards),
            "Too many experiments or duplicate run identifiers")
    for c in cards:
        require(valid_id(c["id"]) and text(c["title"]) and len(c["facts"]) <= 40 and len(c["metrics"]) <= 500
                and len(c["steps"]) <= 500 and len(c["warnings"]) <= 20 and all(map(text, c["warnings"])),
                "Invalid summary size or name")
        for f in c["facts"]:
            fields(f, "label", "value")
            require(set(f) == {"label", "value"}, "Unexpected fact fields")
        for m in c["metrics"]:
            fields(m, "group", "name", "unit")
            require(set(m) == {"group", "name", "unit", "value"}, "Unexpected metric fields")
            require(type(m["value"]) in (float, int) and math.isfinite(m["value"])
                    and abs(m["value"]) <= 2**53-1, "Invalid measurement")
        for n, step in enumerate(c["steps"], 1):
            fields(step, "action", "status")
            require(set(step) == {"step", "action", "status", "repair_of"} and type(step["step"]) is int
                    and type(step["repair_of"]) is int, "Invalid decision fields")
            require(step["step"] == n and 0 <= step["repair_of"] < n, "Invalid repair order")
    raw = canonical(dict(schema="imbra.rsi.report/v1", cards=cards)) + b"\n"
    require(len(raw) <= MAX_FILE, "Report exceeds 8 MiB")
    return raw


def export(roots, practice, view="imitation"):
    ids, rows, groups = set(), [], set()
    size = 0
    for root in roots:
        require(root.is_dir() and not root.is_symlink(), "Choose the original capture directory")
        if (root / "index.json").is_file():
            require(practice and view == "imitation", "Teaching examples require --practice and imitation")
            data = indexed_runs(root, export=True)[1]
        else:
            require((root / "00001.json").is_file(), "Expected a capture directory")
            run = Recorder(root)
            data = list(run.rows(practice, view))
            groups.add(run.events[0]["data"]["evaluation_group"])
        require(data, "No approved steps")
        for row in data:
            require(row["id"] not in ids, "Repeated training example")
            ids.add(row["id"])
            raw = canonical(row) + b"\n"
            size += len(raw)
            require(size <= 64 * 1024 * 1024, "Export exceeds 64 MiB")
            rows.append(raw)
    require(len(groups) <= 1, "Keep evaluation cohorts in separate exports")
    return b"".join(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["report", "export"])
    parser.add_argument("roots", nargs="+", type=Path)
    parser.add_argument("--view", choices=("imitation", "outcome", "graded", "diagnostic"), default="imitation")
    parser.add_argument("--practice", action="store_true", help="Only local teaching examples")
    parser.add_argument("-o", "--output", type=Path, required=True, help="New private file outside the web root")
    args = parser.parse_args()
    try:
        require(len(args.roots) <= 64, "Choose up to 64 input directories")
        if args.action == "report":
            require(not args.practice and args.view == "imitation", "Feedback options apply only to export")
            data = report(args.roots)
        else:
            data = export(args.roots, args.practice, args.view)
        publish(args.output, data)
        print(f"Wrote {len(load_json(data)['cards'])} experiment summaries" if args.action == "report"
              else f"Wrote {len(data.splitlines())} {'local practice' if args.practice else 'training'} examples")
    except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError, RecursionError, OverflowError) as exc:
        parser.exit(1, f"Cannot prepare RSI {args.action}: {exc}\n")


if __name__ == "__main__":
    main()
