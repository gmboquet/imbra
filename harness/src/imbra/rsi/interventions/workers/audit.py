"""Independent regrading of fresh held panels. Never load an executable from a study directory."""

import csv
import json
from collections import defaultdict
from itertools import product
from math import erfc, sqrt
from statistics import fmean

import numpy as np

from .core import recheck


def require(ok, *where):
    if not ok:
        raise ValueError("Check failed: " + " ".join(map(str, where)))


def read(path):
    return json.loads(path.read_text())


def rows(path):
    with path.open(newline="") as f:
        yield from csv.DictReader(f)


def close(x, y, *where):
    require(abs(float(x) - float(y)) < 1e-11, *where, x, y)


def panel(history, field, held):
    """Independent regeneration. All lab arrays are local to one history and mechanism."""
    count = 1024 if held else 192
    seed = 24519999 + history * 1000 + field + (100 if held else 0)
    rng = np.random.default_rng(seed)
    x = np.sort(rng.uniform(0.02, 1, (count, 12)), axis=-1)
    scale, b, c, s = rng.uniform(0.5, 1.5, (4, count, 1))
    if held:
        if field == 3:
            p, q = np.sinc(3 * b * x) ** 2, np.sinc(2 * c * x) ** 2 * np.cos(5 * np.pi * b * x) ** 2
        elif field == 4:
            p, q = np.sqrt(np.maximum(0, 1 - ((x - 0.5) * 3 / b) ** 2)), 0.5 * (1 + np.cos(2 * np.pi * (x - 0.5) * c))
        else:
            p, q = (0.8 * np.cos(7 * np.pi * b * x) + 1) * 0.5, 1 / (1 + (3 * c * x) ** 2)
    else:
        if field % 3 == 0:
            p, q = np.exp(-3 * b * x), 1 / (1 + 3 * c * x)
        elif field % 3 == 1:
            p, q = 1 - np.exp(-3 * b * x), 1 - np.exp(-3 * c * x**2)
        else:
            p, q = b * x, c * np.sqrt(x)
    shift = rng.uniform(0.04, 0.5, (count, 1))
    p, q = [np.rint(9 * scale * (y - shift)) for y in (p, q)]
    n = np.ceil(s * (0.6 + 5 * x) * rng.uniform(0.45, 1.65, x.shape))
    k = rng.integers(1, 5, x.shape).astype(float)
    z = rng.standard_normal((3, count, 12))
    spec = np.stack([np.abs(p - q), np.minimum(p, q)])
    margin = spec * k / n
    margin[0] /= 2
    margin[1] -= 1.6448536269514722
    exact = np.fromiter((0.5 * erfc(-x / sqrt(2)) for x in margin.flat), dtype=float, count=margin.size).reshape(
        margin.shape
    )
    return [p, q, n, k], exact, z[:2] < margin, spec.argmax(axis=-1)


TOKENS = "P Q N K F G H J L T + - * / min max gap".split()
OPS = [
    np.add,
    np.subtract,
    np.multiply,
    lambda a, b: a / np.maximum(1, abs(b)),
    np.minimum,
    np.maximum,
    lambda a, b: abs(a - b),
]


def execute(xs, body):
    left, op, right = body
    require(
        all(type(i) is int for i in body) and 0 <= left < len(xs) and 0 <= right < len(xs) and 10 <= op <= 16,
        "illegal formula",
        body,
    )
    return OPS[op - 10](xs[left], xs[right])


def lora_norm(w):
    require(w.shape == (16896,) and np.isfinite(w).all(), "invalid LoRA shape")
    u, v = w[:12288].astype(float).reshape(1536, 8), w[12288:].astype(float).reshape(8, 576)
    # Frobenius norm squared, via the two small Gram matrices
    return sqrt(float(np.trace((u.T @ u) @ (v @ v.T))))


def fit_check(root, h):
    records = read(root / "fit" / f"{h}.json")["records"]
    require(len(records) == 20, "fit coverage", h)
    history = {k: [] for k in product("ABCDZ", (0, 1))}
    norms = []
    with np.load(root / "fit" / f"{h}.npz", allow_pickle=False) as w:
        for rec in records:
            g, a = rec["g"], rec["arm"]
            require((lora_norm(w[f"{a}{g}teacher"]) > 0) == (a != "Z"), "teacher", h, a, g)
            if g in (1, 2, 4):
                norm = lora_norm(w[f"{a}{g}student"])
                require(norm > 0, "empty student", h, a, g)
                norms.append(norm)
                loss = rec["studentloss"]
                require(len(loss) == 24 and np.isfinite(loss).all(), "student steps", h, a, g)

            for goal, item in enumerate(rec["goals"]):
                require(g == 1 + len(history[a, goal]), "ledger", h, a, g)
                history[a, goal].append(item["winner"])
    dev = [panel(h, t, False) for t in range(4)]
    with np.load(root / "fit" / f"{h}-panels.npz", allow_pickle=False) as captured:
        for i, (raw, exact, binary, _) in enumerate(dev, 1):
            for field, values in [("raw", raw), ("exact", exact), ("binary", binary)]:
                require(
                    np.allclose(captured[f"generation_{i}_{field}"], values, rtol=0, atol=1e-12),
                    "development panel",
                    h,
                    i,
                    field,
                )
    for rec in records:
        a, g = rec["arm"], rec["g"]
        raw, exact, binary, spec = dev[g - 1]
        for goal, item in enumerate(rec["goals"]):
            xs = list(raw)
            for b in history[a, goal][: g - 1]:
                xs.append(execute(xs, b))
            draws = item["draws"]
            require(len(set(tuple(x["body"]) for x in draws)) == 24, "draw count", h, a, g, goal)
            for x in draws:
                v = execute(xs, x["body"])
                valid = np.ptp(v) > 1e-9 and all(np.max(np.abs(v - u)) > 1e-9 for u in xs)
                require(valid == x["valid"], "candidate validity", h, a, g, goal)
                best = np.round(v, 10).argmax(-1)
                if a == "B":
                    score = (best == spec[goal]).mean()
                else:
                    score = (binary if a == "A" else exact)[goal, np.arange(192), best].mean()
                close(score, x["score"], "training feedback", h, a, g, goal)
            winner = max((x for x in draws if x["valid"]), key=lambda x: x["score"])
            require(item["winner"] == winner["body"], "wrong winner", h, a, g, goal)
    require(len(norms) == 15 and all(len(v) == 4 for v in history.values()), "checkpoint coverage", h)
    with np.load(root / "predict" / f"{h}.npz", allow_pickle=False) as mismatch:
        require(all(lora_norm(mismatch[f"{a}{g}"]) > 0 for a, g in product("ABCDZ", (0, 1))), "wrong-goal control", h)
    return history


ROLES = {
    "teacher",
    "student",
    "latest",
    "frozen",
    "empty_frozen",
    "empty_teacher",
    "empty_student",
    "opposite_teacher",
    "opposite_student",
    "generic_teacher",
    "generic_student",
}


def validate(root, ids, backend="public"):
    """Check all five arms and all control rows before returning paired fourth-generation student measurements."""
    cases = {}
    for r in rows(root / "cases.csv"):
        key = int(r["h"]), r["arm"], int(r["g"]), int(r["goal"]), int(r["d"]), r["who"]
        require(key not in cases, "duplicate result", key)
        cases[key] = r
    summary = read(root / "summary.json")
    scores = defaultdict(list)
    measurements = []
    for h in ids:
        ledger = fit_check(root, h)
        held = {d: panel(h, d, True) for d in (3, 4, 5)}
        coverage = set(product("ABCDZ", (1, 2, 4), (0, 1), (3, 4, 5)))
        samples = defaultdict(list)
        for p in read(root / "predict" / f"{h}.json")["predictions"]:
            a, g, goal, d = p["arm"], p["g"], p["goal"], p["d"]
            require((a, g, goal, d) in coverage, "unexpected prediction", h, a, g, goal, d)
            coverage.remove((a, g, goal, d))
            raw, exact, binary, _ = held[d]
            xs = list(raw)
            require(p["ledger"] == ledger[a, goal][:g], "ledger mismatch", h, a, g, goal, d)
            for b in p["ledger"]:
                xs.append(execute(xs, b))
            roles = ROLES | ({"wrong_student"} if g == 4 else set())
            require(set(p["bodies"]) == roles, "policy roles", h)
            for role, formula in p["bodies"].items():
                key = h, a, g, goal, d, role
                require(key in cases, "missing result", key)
                row = cases.pop(key)
                inputs = raw if role.startswith("empty_") else xs[:-1] if role == "latest" else xs
                idx = np.round(execute(inputs, formula), 10).argmax(axis=-1)
                require(row["body"] == " ".join(TOKENS[i] for i in formula), "formula", key)
                y = float(exact[goal, np.arange(len(idx)), idx].mean())
                z = float(binary[goal, np.arange(len(idx)), idx].mean())
                close(y, row["success"], "held success", key)
                close(z, row["observed"], "held observed", key)
                scores[h, a, g, role].append((y, z))
                if a in ("C", "Z") and (g, role) == (4, "student"):
                    samples[a].append((float(row["success"]), y))
        require(not coverage, "prediction coverage", h)
        recheck(root, h, backend)
        for a in ("C", "Z"):
            require(len(samples[a]) == 6, "three held fields and two goals required", h, a)
            values, expected = zip(*samples[a])
            measurements.append(
                dict(id=f"intervention-{h}-{a}4", observed=fmean(values), expected=fmean(expected), tolerance=1e-10)
            )
    require(not cases, "unmatched grades")
    seen = set()
    for row in rows(root / "histories.csv"):
        key = int(row["history"]), row["arm"], int(row["generation"]), row["role"]
        require(key not in seen and len(scores[key]) == 6, "aggregated coverage", key)
        seen.add(key)
        for metric, measurements_for_key in zip(("success", "observed"), zip(*scores[key])):
            close(fmean(measurements_for_key), row[metric], "aggregate", key)
    require(seen == set(scores), "missing aggregate")

    def student(arm):
        return fmean(y for h in ids for y, _ in scores[h, arm, 4, "student"])

    for a in "ABCDZ":
        close(student(a), summary["arms"][a]["student"], "student total", a)
    close(student("C"), summary["primary"]["student"], "primary score")
    close(student("Z"), summary["primary"]["baseline"], "control score")
    close(100 * (student("C") - student("Z")), summary["primary"]["delta_pp"], "primary difference")
    return measurements
