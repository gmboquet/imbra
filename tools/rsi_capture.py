"""Append-only local collector for recursive self-improvement experiments."""

import hashlib
import json
import math
import os
import re
import tempfile
from datetime import datetime, timezone
from pathlib import Path

MAX_FILE = 8 * 1024 * 1024
MAX_STEPS = 500
ID = re.compile(r"[a-zA-Z0-9_.-]{1,100}")
COSTS = ("wall_seconds", "cpu_seconds", "accelerator_seconds", "human_seconds",
         "model_calls", "input_tokens", "output_tokens", "tool_calls")


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "Duplicate JSON key")
    return result


def canonical(data):
    return json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"),
                      allow_nan=False).encode()


def load_json(data):
    result = json.loads(data, object_pairs_hook=unique)
    canonical(result)  # Reject non-finite values and unmatched surrogates.
    return result


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_file(root, name, limit=MAX_FILE):
    path = root / name
    require(not root.is_symlink() and not Path(name).is_absolute() and ".." not in Path(name).parts,
            "Expected a relative path in the record")
    for p in path.relative_to(root).parts:
        root = root / p
        require(not root.is_symlink(), "Links are not experiment inputs")
    require(path.is_file() and path.stat().st_size <= limit, "Missing or oversized experiment file")
    with path.open("rb") as handle:
        data = handle.read(limit + 1)
    require(len(data) <= limit, "Experiment file grew while being read")
    return data


def publish(path, data):
    """Atomically create a private record without replacing an existing entry."""
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        os.link(tmp, path)
    finally:
        os.unlink(tmp)


def text(value, limit=256):
    return isinstance(value, str) and bool(value.strip()) and len(value.encode("utf-16-le")) <= limit * 2


def valid_id(value):
    return isinstance(value, str) and ID.fullmatch(value) and value not in {".", ".."}


def fields(data, *required):
    require(isinstance(data, dict) and all(text(data.get(k)) for k in required),
            "Missing or invalid " + ", ".join(required))


def validate(kind, data, events):
    require(isinstance(data, dict), "Expected an event object")
    last = events[-1]["kind"] if events else None
    if kind == "run":
        require(not events, "Duplicate run")
        fields(data, "family", "run_id", "split", "actor", "solver", "task", "rights", "cutoff",
               "feedback", "training_use", "evaluation_group", "origin")
        require(valid_id(data["run_id"]) and valid_id(data["family"]), "Invalid identity")
        require(data["split"] in ("development", "train", "validation", "test", "heldout")
                and data["feedback"] in ("outcome", "imitation", "graded", "diagnostic")
                and data["training_use"] in ("none", "local_teaching_only", "approved_training"),
                "Unknown split, feedback or training permission")
        require(type(data.get("exposed")) is bool and type(data.get("independent")) is bool
                and not (data["exposed"] and data["independent"]), "Inconsistent exposure")
        require(isinstance(data.get("sources"), list) and data["sources"], "Declare input sources")
        identifiers = [item["id"] for item in data["sources"]]
        require(len(set(identifiers)) == len(identifiers), "Duplicate source identifier")
        for source in data["sources"]:
            fields(source, "id", "sha256", "rights", "available")
            require(re.fullmatch("[0-9a-f]{64}", source["sha256"]), "Expected source SHA-256")
            available, cutoff = map(datetime.fromisoformat, (source["available"], data["cutoff"]))
            require(available.tzinfo and cutoff.tzinfo and
                    (source.get("hidden") is True or available <= cutoff), "Input outside cutoff")
        generation = data.get("generation")
        require(type(generation) is int and 0 <= generation <= 10**6 and type(data.get("seed")) is int,
                "Missing generation or seed")
        require(isinstance(data.get("budget"), dict) and data["budget"], "Declare a budget")
        if generation:
            fields(data, "parent_run", "teacher", "control")
            require(valid_id(data["parent_run"]) and data["parent_run"] != data["run_id"], "Invalid parent")
    elif kind == "decision":
        require(last in ("run", "outcome"), "Finish the previous action first")
        step = len(events) // 2 + 1
        require(step <= MAX_STEPS and type(data.get("step")) is int and data["step"] == step, "Unexpected step")
        require(text(data.get("learner_input"), 100000), "Expected visible, pre-decision prompt")
        fields(data, "target", "prediction", "falsifier")
        require(isinstance(data.get("allowed"), list) and all(text(a) for a in data["allowed"])
                and data["target"] in data["allowed"], "Action outside allowed set")
        require(isinstance(data.get("arguments"), dict) and "budget_left" in data, "Missing action context")
        repair = data.get("repair_of", 0)
        require(type(repair) is int and 0 <= repair < step, "Invalid repair link")
        sources = events[0]["data"]["sources"]
        require(isinstance(data.get("visible_sources"), list) and
                set(data["visible_sources"]) <= {s["id"] for s in sources if s.get("hidden", False) is False},
                "Undeclared or hidden visible source")
        require(not any(s["id"] in data["learner_input"] for s in sources if s.get("hidden")),
                "Hidden source identifier in the prompt")
    elif kind == "outcome":
        require(last == "decision" and type(data.get("step")) is int
                and data["step"] == events[-1]["data"]["step"], "Unpaired result")
        fields(data, "status")
        require(data["status"] in ("completed", "failed", "rejected", "cancelled"), "Unknown outcome")
        require("observation" in data and (data["status"] == "completed" or data.get("first_error")),
                "Missing observation or failure")
        cost = data.get("cost")
        require(isinstance(cost, dict) and all(k in cost and (cost[k] is None or
                type(cost[k]) in (float, int) and math.isfinite(cost[k]) and cost[k] >= 0)
                for k in COSTS), "Record each cost or mark it unknown with null")
        require(isinstance(data.get("evidence"), list), "Expected evidence references")
        for ref in data["evidence"]:
            fields(ref, "id", "sha256")
            require(re.fullmatch("[0-9a-f]{64}", ref["sha256"]), "Expected evidence SHA-256")
    elif kind == "review":
        require(last == "outcome", "A review requires closed actions")
        fields(data, "reviewer", "disposition", "limitations")
        require(data["disposition"] in ("exclude", "practice", "approved"), "Unknown disposition")
        approved = data.get("approved_steps")
        require(isinstance(approved, list) and all(type(n) is int and 1 <= n <= len(events)//2
                for n in approved) and len(set(approved)) == len(approved), "Invalid reviewed steps")
        require(data["disposition"] != "exclude" or not approved, "Excluded data cannot be approved")
        require(isinstance(data.get("metrics"), list) and len(data["metrics"]) <= 480, "Invalid metrics")
        feedback = data.get("reviewed_feedback", {})
        require(isinstance(feedback, dict) and set(feedback) <= {str(n) for n in approved},
                "Feedback is only allowed on reviewed steps")
        for values in feedback.values():
            require(isinstance(values, dict) and set(values) <= {"outcome", "graded", "diagnostic"},
                    "Unknown training feedback")
            if "outcome" in values:
                require(type(values["outcome"]) is bool, "Use a binary outcome")
            if "graded" in values:
                require(type(values["graded"]) in (int, float) and 0 <= values["graded"] <= 1,
                        "Use a score between 0 and 1")
            if "diagnostic" in values:
                require(text(values["diagnostic"], 4096), "Invalid reviewed diagnostic")
        for m in data["metrics"]:
            fields(m, "name", "unit", "group")
            require(type(m.get("value")) in (int, float) and math.isfinite(m["value"]), "Invalid score")
    else:
        raise ValueError("Unknown event type")


class Recorder:
    """A private directory per run. Reopen the same directory to resume or inspect it."""

    def __init__(self, directory):
        self.path = Path(directory)
        self.path.mkdir(mode=0o700, parents=True, exist_ok=True)
        require(not self.path.is_symlink() and self.path.stat().st_uid == os.getuid()
                and self.path.stat().st_mode & 0o077 == 0,
                "Use a private run directory (mode 0700)")
        self.events = []
        self.previous = None
        total = 0
        for n, f in enumerate(sorted(self.path.glob("*.json")), 1):
            require(f.name == f"{n:05}.json" and n <= MAX_STEPS * 2 + 2, "Unexpected event file")
            raw = read_file(self.path, f.name)
            total += len(raw)
            require(total <= 64 * 1024 * 1024, "Run exceeds 64 MiB")
            event = load_json(raw)
            require(event["schema"] == "imbra.rsi.event/v1" and event["sequence"] == n
                    and event["previous"] == self.previous, "Broken event chain")
            self._apply(event)
        self.size = total

    def _apply(self, event):
        timestamp = datetime.fromisoformat(event["recorded_utc"])
        require(timestamp.tzinfo and (not self.events or timestamp >= datetime.fromisoformat(
            self.events[-1]["recorded_utc"])), "Event time moved backwards")
        validate(event["kind"], event["data"], self.events)
        self.events.append(event)
        self.previous = digest(canonical(event))

    def append(self, kind, **data):
        n = len(self.events) + 1
        event = dict(schema="imbra.rsi.event/v1", sequence=n, previous=self.previous,
                     recorded_utc=datetime.now(timezone.utc).isoformat(), kind=kind, data=data)
        raw = canonical(event) + b"\n"
        require(len(raw) <= MAX_FILE and len(raw) + self.size <= 64 * 1024 * 1024, "Run too large")
        event = load_json(raw)
        validate(kind, event["data"], self.events)
        publish(self.path / f"{n:05}.json", raw)
        self._apply(event)
        self.size += len(raw)
        return self.previous

    def store(self, identifier, raw):
        """Preserve exact request, response, tool or evidence bytes apart from the training view."""
        require(text(identifier) and isinstance(raw, bytes) and len(raw) <= MAX_FILE, "Invalid artifact")
        directory = self.path / "objects"
        directory.mkdir(mode=0o700, exist_ok=True)
        require(not directory.is_symlink(), "Unexpected artifact directory")
        key = digest(raw)
        try:
            publish(directory / key, raw)
        except FileExistsError:
            require(read_file(directory, key) == raw, "Stored artifact changed")
        return dict(id=identifier, sha256=key, bytes=len(raw), stored=True)

    def verify_objects(self):
        for event in self.events:
            data = event["data"]
            for name in ("sources", "evidence", "artifacts"):
                for ref in data.get(name, []):
                    if ref.get("stored") is True:
                        key = ref["sha256"]
                        require(re.fullmatch("[0-9a-f]{64}", key), "Invalid artifact reference")
                        raw = read_file(self.path, "objects/" + key)
                        require(len(raw) == ref["bytes"] and digest(raw) == key, "Artifact changed")

    def rows(self, practice=False, view="imitation"):
        """Keep reviewed feedback in the label, never in the learner input."""
        self.verify_objects()
        require(view in ("imitation", "outcome", "graded", "diagnostic"), "Invalid feedback view")
        require(self.events and self.events[-1]["kind"] == "review", "Run still awaiting review")
        run, review = self.events[0]["data"], self.events[-1]["data"]
        if practice:
            require(run["training_use"] == "local_teaching_only" and run["split"] == "development"
                    and review["disposition"] == "practice", "Not approved for practice")
        else:
            require(run["training_use"] == "approved_training" and run["split"] == "train"
                    and not run["exposed"] and review["disposition"] == "approved"
                    and review["reviewer"] != run["actor"], "Not independently approved for training")
        require(all(s.get("training_use") == run["training_use"] for s in run["sources"]),
                "Source training permission missing")
        for n in review["approved_steps"]:
            action, outcome = (self.events[i]["data"] for i in (2*n-1, 2*n))
            require(outcome["evidence"], "Missing evidence for training")
            row = dict(id=f'{run["run_id"]}-{n}', episode=run["family"],
                       prompt=action["learner_input"], target=action["target"])
            if view == "imitation":
                require(outcome["status"] == "completed", "Cannot imitate an unsuccessful action")
            else:
                labels = review.get("reviewed_feedback", {}).get(str(n), {})
                require(view in labels, "Missing explicit feedback approval for this view")
                row.update(view=view, feedback=labels[view])
            yield row

if __name__ == "__main__":
    import argparse
    import sys

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("event", choices=("run", "decision", "outcome", "review", "verify"))
    args = parser.parse_args()
    try:
        recorder = Recorder(args.directory)
        if args.event == "verify":
            require(recorder.events, "Empty capture")
            recorder.verify_objects()
            print(len(recorder.events), recorder.events[-1]["kind"], recorder.previous)
        else:
            raw = sys.stdin.buffer.read(MAX_FILE + 1)
            require(len(raw) <= MAX_FILE, "Event exceeds 8 MiB")
            print(recorder.append(args.event, **load_json(raw)))
    except (ValueError, KeyError, OSError, TypeError, AttributeError, RecursionError) as exc:
        parser.exit(1, f"Invalid capture: {exc}\n")
