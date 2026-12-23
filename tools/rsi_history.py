"""Read archived experiment summaries and private, hash-linked collection events."""

from __future__ import annotations

import os
import re
import stat
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path

if __package__:
    from .rsi_capture import canonical, digest, load_json, require
    from .rsi_tables import _directory
else:
    from rsi_capture import canonical, digest, load_json, require
    from rsi_tables import _directory


def _read(folder, name, budget):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(fd)
        limit = min(256 * 1024, budget["bytes"])
        require(stat.S_ISREG(info.st_mode) and info.st_size <= limit, "Invalid history file")
        data = file.read(limit + 1)
    require(len(data) <= limit, "Oversized history")
    budget["bytes"] -= len(data)
    return load_json(data)


def _card(kind, title, key):
    return dict(id=f"{kind}-{key[:24]}", title=title, kind=kind, status="recorded",
                facts=[], metrics=[], steps=[], warnings=[])


def _fact(card, label, value):
    card["facts"].append(dict(label=label, value=str(value)))


def _token(value):
    require(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,35}", value),
            "Invalid group label")
    return value


def _number(value):
    if isinstance(value, str):
        require(len(value) <= 48 and re.fullmatch(r"[+-]?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?", value),
                "Invalid numeric field")
        value = float(value)
    require(type(value) in (float, int) and abs(value) <= 2**53 - 1, "Invalid metric")
    return value


def _count(value):
    number = _number(value)
    require(number >= 0 and int(number) == number, "Expected a count")
    return int(number)


def _metric(card, group, name, value, unit):
    number = _number(value)
    if unit in ("fraction", "%"):
        require(0 <= number <= (1 if unit == "fraction" else 100), "Invalid rate")
    require(len(card["metrics"]) < 500, "Too many metrics")
    card["metrics"].append(dict(group=group, name=name, value=number, unit=unit))


def _rows(data, name):
    rows = data[name]
    require(isinstance(rows, list) and 0 < len(rows) <= 500 and all(isinstance(v, dict) for v in rows),
            "Expected summary rows")
    return rows


def _hits(card, group, hits, total):
    n, passed = _count(total), _count(hits)
    require(0 < n and passed <= n, "Invalid denominator")
    _metric(card, group, "Passed", passed, "cases")
    _metric(card, group, "Total", n, "cases")
    _metric(card, group, "Pass rate", 100 * passed / n, "%")


def _retention(card, data):
    card["title"] = "Which edits were retained?"
    _fact(card, "Feedback arm", _token(data["arm"]))
    _fact(card, "Checkpoints", len(_rows(data, "checkpoints")))
    _fact(card, "Edit generation", _count(data["event"]["g"]))
    for row in _rows(data, "held"):
        group = f"Held · {_token(row['a'])} · G{_count(row['g'])} · shift {_count(row['shift'])}"
        _metric(card, group, "Hit rate", row["hit"], "fraction")
        _metric(card, group, "Calls", _count(row["calls"]), "calls")
    for row in _rows(data, "paired_history_summary"):
        group = f"Paired · {_token(row['a'])} · {_token(row['contrast'])}"
        counts = [_count(row[k]) for k in ("pos", "tie", "neg")]
        require(sum(counts) > 0, "Missing paired histories")
        for label, n in zip(("Positive", "Ties", "Negative", "Total"), [*counts, sum(counts)]):
            _metric(card, group, label, n, "histories")
        for k, name in (("mean", "Difference"), ("lo95", "95% lower"), ("hi95", "95% upper"),
                        ("lo983", "98.3% lower"), ("hi983", "98.3% upper")):
            _metric(card, group, name, row[k], "percentage points")


def _descendants(card, data):
    card["title"] = "Teaching successive generations"
    _fact(card, "Lineage", "Teacher, child and grandchild")
    models = data["models"]
    require(isinstance(models, dict) and models, "Missing models")
    for model, row in models.items():
        group = "Held · " + _token(model)
        _hits(card, group, row["held_correct"], data["held_equations"])
        kept, n = _count(row["retained_labels"]), _count(row["n_labels"])
        require(kept <= n, "Invalid label count")
        _metric(card, group, "Retained labels", kept, "labels")
        _metric(card, group, "Total labels", n, "labels")
    paired = {}
    for row in _rows(data, "all_histories"):
        group = " · ".join(_token(row[k]) for k in ("regime", "stage", "course", "arm", "age"))
        author = _token(row["author"])
        title = group + " · " + {"r": "evolving", "f": "fixed"}.get(author, author)
        _metric(card, title, "Pass rate", row["rate"], "%")
        _metric(card, title, "Standard deviation", row["sd"], "percentage points")
        rates = paired.setdefault(group, {})
        require(author not in rates, "Duplicate author")
        rates[author] = _number(row["rate"])
    for group, rates in paired.items():
        if "r" in rates and "f" in rates:
            _metric(card, group, "Evolving − fixed", rates["r"] - rates["f"], "percentage points")
        else:
            card["status"] = "partial"
    if card["status"] == "partial":
        card["warnings"].append("At least one author comparison is missing its paired control.")


def _transfer(card, data):
    card["title"] = "Transferring a learned vocabulary"
    errors = {}
    for target in ("student", "direct"):
        columns, values = data[target + "_columns"], data[target]
        require(isinstance(columns, list) and isinstance(values, list) and
                len(columns) == len(set(columns)) == len(values), "Invalid comparison columns")
        for column, name in (("test_error", "Test error"), ("selection_error", "Selection error")):
            value = _number(values[columns.index(column)])
            errors[target, name] = value
            _metric(card, target, name, value, "error")
    for name in ("Test error", "Selection error"):
        _metric(card, "Student − direct", name, errors["student", name] - errors["direct", name], "error")
    for key, label in (("history_totals", "One history"), ("all_histories", "All histories"),
                       ("all_pulsar_cases", "Pulsar cases")):
        for row in _rows(data, key):
            group = " · ".join([label] + [_token(row[k]) for k in ("panel", "mode", "key")])
            if key == "all_pulsar_cases":
                _metric(card, group, "Pass rate", row["rate"], "%")
                continue
            _hits(card, group, row["hits"], row["n"])
            require(abs(_number(row["rate"]) - 100 * _count(row["hits"]) / _count(row["n"])) <= 0.01,
                    "Rate disagrees with case count")


def _solar(card, data):
    card["title"] = "Solar activity prediction"
    _fact(card, "Student", _token(data["student"]))
    _metric(card, "Evaluation", "Windows", _count(data["task"]["windows"]), "windows")
    _metric(card, "Evaluation", "Skipped", _count(data["task"]["skipped"]), "windows")
    weights = data["weights_check"]
    _hits(card, "Greedy check", weights["greedy_hits"], weights["greedy_total"])
    _metric(card, "Greedy check", "Tokens", _count(weights["tokens"]), "tokens")
    paired = {}
    for row in _rows(data, "scores"):
        key = f"Task {_count(row['task'])} · {_token(row['decode'])}"
        if "stream" in row:
            key = f"Stream {_count(row['stream'])} · {key}"
        label = _token(row["label"])
        group = f"{key} · {label}"
        scores = paired.setdefault(key, {})
        require(label not in scores, "Duplicate score")
        scores[label] = _number(row["utility"])
        for key, name, unit in (("utility", "Utility", "score"), ("hit", "Hit rate", "fraction"),
                                ("mae", "Mean absolute error", "error"), ("calls", "Mean calls", "calls")):
            _metric(card, group, name, row[key], unit)
    student = data["student"]
    for group, scores in paired.items():
        if student in scores:
            for control, utility in scores.items():
                if control != student:
                    _metric(card, group, f"Utility · {student} − {control}", scores[student] - utility, "score")


def _experiment(data):
    # Read only the summary fields specific to one of the supported result formats.
    if not isinstance(data, dict):
        return None
    readers = [reader for keys, reader in (
        ({"paired_history_summary", "held"}, _retention),
        ({"held_equations", "models"}, _descendants),
        ({"all_pulsar_cases", "student_columns"}, _transfer),
        ({"weights_check", "scores"}, _solar),
    ) if keys <= data.keys()]
    if not readers:
        return None
    require(len(readers) == 1, "Ambiguous results")
    card = _card("experiment", "", digest(canonical(data)))
    _fact(card, "Split", "Held evaluation")
    _fact(card, "Exposure", "Unknown")
    _fact(card, "Rights", "No training or distribution permission inferred")
    _fact(card, "Recorded job" if "job" in data else "History", _count(data.get("job", data.get("history"))))
    readers[0](card, data)
    return card


_COSTS = ("elapsed_s", "cpu_s", "accelerator_s", "human_s", "model_calls", "input_tokens", "output_tokens")
_FIELDS = {
    "plan": "run_id topic_id opportunity_id family_id split origin source_manifest rights question rival "
            "cutoff_utc editor_version solver_start parent_run generation feedback_view tool_versions seed "
            "budget fixed_score hidden_reference_id",
    "action": "step actor_version decision_utc request visible_inputs allowed_actions budget_left "
              "proposed_change prediction falsifier proposed_check action repair_of",
    "result": "step status raw_output_ref observation first_error assistance cost_note " + " ".join(_COSTS),
    "review": "reviewer reference_ref checked_steps failed_steps outcome limitations disposition next_test",
}
_NEXT = {None: ("plan",), "plan": ("action",), "action": ("result",), "result": ("action", "review"), "review": ()}


def _utc(value):
    stamp = datetime.fromisoformat(value)
    require(stamp.utcoffset() == timedelta(0), "Expected UTC time")
    return stamp


def _form(kind, data):
    require(isinstance(data, dict) and set(data) == set(_FIELDS[kind].split()), "Unexpected fields")
    for key, value in data.items():
        if key in ("generation", "step", "repair_of"):
            require(type(value) is int and 0 <= value <= 10**6, "Expected a nonnegative integer")
        elif key == "visible_inputs":
            require(isinstance(value, list), "Expected an input list")
        elif key in _COSTS:
            if value is not None:
                require(type(value) in (int, float) and 0 <= value <= 2**53 - 1, "Invalid cost")
                require(key.endswith("_s") or type(value) is int, "Expected integer cost")
        else:
            require(isinstance(value, str) and value.strip(), "Missing text field")


def _collection(folder, names, budget):
    previous = kind = decision = None
    steps, totals, known = [], Counter(), Counter()
    disposition = "Pending review"
    for seq, name in enumerate(sorted(names), 1):
        event = _read(folder, name, budget)
        require(isinstance(event, dict) and set(event) ==
                {"kind", "seq", "previous", "data", "recorded_utc", "release"}, "Invalid event")
        require(event["kind"] in _NEXT[kind] and name == f"{seq:05}-{event['kind']}.json"
                and type(event["seq"]) is int and event["seq"] == seq and event["previous"] == previous
                and event["release"] == "none", "Broken event chain")
        _utc(event["recorded_utc"])
        previous = digest(canonical(event))
        kind, data = event["kind"], event["data"]
        _form(kind, data)
        if kind == "plan":
            plan = data
            cutoff = _utc(plan["cutoff_utc"])
            require(plan["split"] in ("development", "training_candidate", "selection", "assessment", "transfer")
                    and plan["feedback_view"] in ("outcome", "imitation", "graded", "diagnostic", "control", "practice"),
                    "Invalid collection settings")
            require(not plan["generation"] or plan["parent_run"].lower() != "none"
                    and plan["parent_run"] != plan["run_id"], "Missing lineage")
        elif kind == "action":
            n, repair = data["step"], data["repair_of"]
            require(n == len(steps) + 1 and n <= 500 and repair < n, "Invalid step or repair")
            when = _utc(data["decision_utc"])
            require(decision is None or decision <= when, "Out-of-order decision")
            decision = when
            for item in data["visible_inputs"]:
                require(isinstance(item, dict) and set(item) == {"asset_id", "span", "available_utc"}
                        and all(isinstance(v, str) and v.strip() for v in item.values())
                        and item["asset_id"] != plan["hidden_reference_id"]
                        and _utc(item["available_utc"]) <= min(cutoff, when), "Input outside scope")
            action = f"Repair of step {repair}" if repair else f"Decision {n}"
            steps.append(dict(step=n, action=action, repair_of=repair, status="pending"))
        elif kind == "result":
            require(data["step"] == len(steps) and data["status"] in
                    ("completed", "failed", "timeout", "abstained", "no_change", "unavailable"), "Invalid result")
            steps[-1]["status"] = data["status"]
            for field in _COSTS:
                if data[field] is not None:
                    totals[field] += data[field]
                    known[field] += 1
        else:
            disposition = data["disposition"]
            require(disposition in ("hold", "exclude", "candidate_steps", "practice_only")
                    and not (disposition == "candidate_steps" and plan["split"] in ("selection", "assessment", "transfer")),
                    "Invalid review disposition")

    title = "Reviewed collection" if kind == "review" else "Open collection"
    card = _card("collection", f"{title} · {len(steps)} decisions", previous)
    card["steps"] = steps
    if kind != "review":
        card["status"] = "partial"
        card["warnings"].append("The event chain has no final review.")
    practice = plan["feedback_view"] == "practice" or disposition == "practice_only"
    _fact(card, "Split", plan["split"])
    _fact(card, "Feedback", plan["feedback_view"])
    _fact(card, "Rights", "Practice only" if practice else "Release not authorized")
    _fact(card, "Exposure", "Practice material" if practice else "Unknown")
    _fact(card, "Release", "None")
    _fact(card, "Final event SHA-256", previous)
    _fact(card, "Review", disposition)
    _fact(card, "Generation", plan["generation"])
    _fact(card, "Parent", "None" if plan["parent_run"].lower() == "none" else
          digest(plan["parent_run"].encode())[:16])
    _fact(card, "Run", digest(plan["run_id"].encode())[:16])
    _fact(card, "Event chain", f"{len(names)} events checked")
    _metric(card, "History", "Repairs", sum(s["repair_of"] > 0 for s in steps), "actions")
    _metric(card, "History", "Failures", sum(s["status"] == "failed" for s in steps), "actions")
    for field in _COSTS:
        if known[field]:
            _metric(card, f"Known costs · {known[field]} of {len(steps)} steps", field.removesuffix("_s").replace("_", " "),
                    totals[field], "seconds" if field.endswith("_s") else "tokens" if "tokens" in field else "calls")
    if any(known[k] < len(steps) for k in _COSTS):
        card["warnings"].append("Some costs are unknown. Totals include only recorded values.")
    return card


def history_cards(root: Path) -> list[dict]:
    """Find results and event histories directly or inside a two-level archive."""
    cards = []
    budget = {"bytes": 32 * 1024 * 1024, "entries": 32768}

    def visit(fd, depth):
        children, names = [], []
        with os.scandir(fd) as entries:
            for entry in entries:
                budget["entries"] -= 1
                require(budget["entries"] >= 0, "Too many directory entries")
                if entry.name.startswith("."):
                    continue
                if entry.name.endswith(".json"):
                    names.append(entry.name)
                if depth < 2 or (depth == 2 and entry.name == "events"):
                    if entry.is_dir(follow_symlinks=False):
                        children.append(entry.name)
        if "results.json" in names:
            card = _experiment(_read(fd, "results.json", budget))
            if card is not None:
                cards.append(card)
        if any(re.fullmatch(r"\d{5}-(plan|action|result|review)\.json", name) for name in names):
            require(len(names) <= 1002, "Too many events")
            cards.append(_collection(fd, names, budget))
        require(len(cards) <= 32, "Too many history records")
        for name in sorted(children):
            with _directory(Path(name), fd) as child:
                visit(child, depth + 1)

    try:
        with _directory(root.absolute()) as directory:
            visit(directory, 0)
    except (OSError, TypeError, KeyError, OverflowError, IndexError, RecursionError, ValueError):
        raise ValueError("Invalid archived experiment or event chain") from None
    return cards
