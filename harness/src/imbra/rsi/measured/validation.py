"""Verify the measured split, weight and prediction records before attesting utilities."""

import hashlib
import json
from statistics import fmean

import numpy as np

from . import WEIGHTS, digest, require, table
from .engine import ARMS, labels, modelat, proposals
from .observations import NAMES, TASKS
from .scoring import records

PRIMARY = ("D8S", "Z0S")
EPSILON = 1e-10


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def _archive(path):
    with np.load(path, allow_pickle=False) as data:
        return dict(data)


def _freeze(root, filename, required):
    doc = _read(root / filename)
    require(set(doc["files"]) == set(required), "Incomplete measured freeze.")
    for name, expected in doc["files"].items():
        p = root / name
        require(p.is_file() and p.resolve() == p and digest(p) == expected, "Changed measured artifact " + name)
    return doc


def _apply(atoms, body):
    """Independent, one-formula implementation of the eight allowed operations."""
    op, left, right = map(int, body)
    require(0 <= left < len(atoms) and 0 <= right < len(atoms), "Invalid measured operand.")
    x, y = atoms[left], atoms[right]
    if op == 0:
        predicted = (x + y) / 2
    elif op == 1:
        predicted = x - y
    elif op == 2:
        predicted = x + y
    elif op == 3:
        predicted = x * y
    elif op == 4:
        predicted = np.maximum(x, y)
    elif op == 5:
        predicted = np.minimum(x, y)
    elif op == 6:
        predicted = np.abs(x - y)
    elif op == 7:
        predicted = x / np.maximum(0.25, np.abs(y))
    else:
        raise ValueError("Invalid measured operation.")
    return np.clip(predicted, -2, 2)


def _utility(window, definitions, programs):
    a, b, c, d, truth = window.T[:5]
    atoms = [a, b, c, d, np.zeros_like(a), np.ones_like(a), np.full_like(a, 0.5), 2 * a - b]
    for body in definitions:
        atoms.append(_apply(atoms, body))
    err = np.array([_apply(atoms, body) for body in programs]) - truth
    return float(np.mean(1 / (1 + 4 * err * err)))


def _check_state(state, fold):
    held = np.arange(3 * fold, 3 * fold + 3)
    fit = np.delete(np.arange(24), held)
    require(np.array_equal(state["fit"], fit) and np.array_equal(state["held"], held), "Wrong tasks for held field.")
    require(not {TASKS[t][1] for t in held}.intersection(TASKS[t][1] for t in fit), "Training source overlap.")
    for key in labels():
        if key.endswith("V"):
            continue
        theta = state[key + "_theta"]
        lex = state[key + "_lex"]
        require(
            theta.shape == (72, 16) and np.isfinite(theta).all() and np.isfinite(lex).all(), "Invalid model weights."
        )
        require(not theta.reshape(24, 3, -1)[held].any(), "Held field supplied training weights.")
        if key.endswith("S"):
            require(state[key[:-1] + "_lesson"].shape == (21, 48, 3), "Missing student demonstrations.")
            require(theta.any() and not np.array_equal(theta, state[key[:-1] + "P_theta"]), "Missing student update.")


def verify(root):
    root = root.resolve(strict=True)
    protocol = _read(root / "protocol.json")
    streams = protocol["streams"]
    require(
        type(streams) is int and streams in (2, 16) and protocol["folds"] == 8 and protocol["arms"] == ARMS,
        "Unsupported measured protocol.",
    )
    jobs = 8 * streams
    _freeze(
        root,
        "freeze.json",
        [
            "protocol.json",
            "inventory.json",
            "windows.npz",
            "model.json",
            "activations.npz",
            "prompts.json",
            *[f"states/{j:03}.npz" for j in range(jobs)],
        ],
    )
    prediction_doc = _freeze(root, "predictions-freeze.json", [f"emissions/{j:03}.npz" for j in range(jobs)])
    require(prediction_doc["freeze"] == digest(root / "freeze.json"), "Changed measured training manifest.")
    require(_read(root / "model.json")["hashes"]["model.safetensors"] == protocol["weights"] == WEIGHTS, "Wrong model.")
    checks = table(root / "weights_check.csv")
    expected = {(j, name) for j in (0, jobs - 1) for name in ["Z0S", *[a + "8" + r for a in ARMS for r in "PS"]]}
    require(
        len(checks) == len(expected)
        and {(int(c["job"]), c["label"]) for c in checks} == expected
        and all(
            int(c["changed"]) > 0 and 0 < float(c["delta_norm"]) < float("inf") and 0 <= float(c["max_abs"]) < 0.0005
            for c in checks
        ),
        "Missing or failed dense model audit.",
    )
    inventory = _read(root / "inventory.json")
    windows = _archive(root / "windows.npz")
    require(
        len(windows) == len(inventory["tasks"]) == 24 and inventory["data"] == protocol["data"], "Wrong task count."
    )
    for t, row in enumerate(inventory["tasks"]):
        arrays = windows[str(t)]
        require(
            row["task"] == t
            and (row["field"], row["source"], row["kind"]) == TASKS[t][:3]
            and arrays.shape == (row["windows"], 7)
            and len(arrays) > 0
            and np.isfinite(arrays).all()
            and hashlib.sha256(np.rint(arrays * 10000).astype("<i8").tobytes()).hexdigest() == row["sha"],
            "Changed measured task.",
        )
    scores = table(root / "scores.csv")
    require(
        len(scores) == jobs * 3 * 2 * (len(labels()) + 2)
        and all(
            0 <= int(r["stream"]) < streams and 0 <= int(r["task"]) < 24 and r["field"] == NAMES[int(r["task"]) // 3]
            for r in scores
        ),
        "Incomplete measured score grid.",
    )
    data = records(scores, streams)
    cache = _archive(root / "activations.npz")
    values = {(f, k): [] for f in range(8) for k in PRIMARY}
    for j in range(jobs):
        stream, fold = divmod(j, 8)
        state = _archive(root / "states" / f"{j:03}.npz")
        predictions = _archive(root / "emissions" / f"{j:03}.npz")
        _check_state(state, fold)
        require(set(predictions) == set(labels()), "Incomplete measured predictions.")
        for key in PRIMARY:
            emitted = predictions[key]
            model = modelat(state, key)
            require(
                emitted.shape == (3, 49, 3)
                and emitted.dtype == np.int8
                and np.array_equal(emitted, proposals(cache, model, protocol["seed_namespace"], stream, fold)),
                "Frozen emissions disagree with trained model.",
            )
            for i, task in enumerate(state["held"]):
                # Column 49 is greedy. The primary metric uses just the first 48 samples.
                expected = _utility(windows[str(task)], model[2], emitted[i, :48])
                require(abs(expected - data["sample", key][stream, task, 0]) <= EPSILON, "Incorrect measured score.")
                values[fold, key].append(expected)
    summary = _read(root / "summary.json")
    require(
        summary["seed"] == protocol["seed_namespace"]
        and summary["data"] == inventory["data"]
        and summary["streams"] == streams
        and summary["tasks"] == 24
        and len(summary["fields"]) == 8,
        "Wrong measured summary.",
    )
    for key in PRIMARY:
        require(
            abs(data["sample", key][:, :, 0].mean() - summary["sample"][key]["utility"]) <= EPSILON,
            "Incorrect measured average.",
        )
    delta = summary["sample"]["D8S"]["utility"] - summary["sample"]["Z0S"]["utility"]
    require(abs(delta - summary["differences"]["Z0S"]["delta"]) <= EPSILON, "Incorrect measured contrast.")
    result = []
    for (fold, key), items in values.items():
        field = summary["fields"][fold]
        require(field["field"] == NAMES[fold] and len(items) == streams * 3, "Incomplete field verification.")
        result.append(
            dict(id=f"measured-{fold}-{key}", observed=float(field[key]), expected=fmean(items), tolerance=EPSILON)
        )
    return result
