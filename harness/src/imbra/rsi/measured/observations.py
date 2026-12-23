"""Eight disjoint fields, each with three numerical prediction tasks."""

import csv
import hashlib
import io
import os
import shutil
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

from . import require

FIELDS = {
    "solar physics": [
        ("sunspot", "mean", 13, "average activity over a year"),
        ("sunspot", "peak", 13, "peak monthly activity over a year"),
        ("sunspot", "rate", 5, "next monthly change in sunspot count"),
    ],
    "hydrology": [
        ("Manaus", "mean", 13, "average river stage across a year"),
        ("Nile", "rate", 5, "next annual streamflow change"),
        ("Huron", "gap", 5, "missing central lake level"),
    ],
    "atmospheric science": [
        ("NYTemp", "gap", 5, "missing central daily maximum temperature"),
        ("NYOzone", "peak", 7, "weekly peak ozone"),
        ("Nottingham", "mean", 13, "annual average air temperature"),
    ],
    "fracture mechanics": [
        ("Fatigue", "rate", 5, "next increase in metal crack length"),
        ("Fatigue", "gap", 5, "missing crack reading at central cycle"),
        ("Fatigue", "deriv", 5, "interior crack extension rate"),
    ],
    "semiconductor physics": [
        ("Wafer", "deriv", 5, "interior differential conductance"),
        ("Wafer", "inverse", 5, "voltage fraction at a measured current"),
        ("Wafer", "mean", 5, "voltage-averaged device current"),
    ],
    "thermal metrology": [
        ("Forbes", "inverse", 5, "boiling temperature fraction from barometric pressure"),
        ("Mercury", "deriv", 5, "interior slope of vapor pressure versus temperature"),
        ("Steam", "gap", 5, "missing central steam pressure"),
    ],
    "mechanical engineering": [
        ("Cars", "gap", 5, "braking distance at an intermediate speed"),
        ("Ethanol", "peak", 5, "peak nitrogen oxide emission across air fuel ratios"),
        ("House", "deriv", 5, "temperature sensitivity of domestic heating demand"),
    ],
    "precision measurement": [
        ("Lightspeed", "location", 7, "median of three new optical speed readings"),
        ("Newcomb", "spread", 7, "range of three further transit time measurements"),
        ("Gravimeter", "location", 7, "median of three new gravitational acceleration measurements"),
    ],
}
NAMES = list(FIELDS)
TASKS = [(f, *row) for f, g in FIELDS.items() for row in g]
TASK_IDS = np.arange(len(TASKS))
DESCRIBE = {
    "mean": "a is the middle reading above the first, b the final reading above the first, c the middle location fraction, d the final minus middle reading. Estimate the dense trapezoid average above the first.",
    "peak": "a is the middle reading above the first, b the final reading above the first, c the middle location fraction, d the final minus middle reading. Estimate the dense maximum above the first.",
    "gap": "a and b are the adjacent left and right readings above the initial reading, c is the end above the initial, d the missing location fraction between these neighbors. Reconstruct the missing value above the initial.",
    "rate": "a, b and c are the last three changes ordered newest first, d is the future to last spacing ratio. Predict the next signed increment.",
    "deriv": "a and b are the left and right coarse secant rates. c is the full secant and d is the middle position fraction. Infer the secant between hidden inner points.",
    "inverse": "a is the target response as a fraction of the endpoint response span. b and c are response and setting fractions of a separate visible reference. d is one minus a. Infer the unknown setting fraction.",
    "location": "a, b and c are three signed offsets from the first calibration. d is the median offset of all four calibrations. Predict the next triplet median above the original reference.",
    "spread": "a, b and c are three signed offsets from the first calibration. d is the observed range. Estimate the range of the next triplet.",
}


def transform(kind, x, y, j):
    m = len(x) // 2
    xc = (x[m] - x[0]) / (x[-1] - x[0])
    if kind in ("mean", "peak"):
        mid, end = y[m] - y[0], y[-1] - y[0]
        h = max(abs(mid), abs(end), abs(end - mid))
        if h == 0:
            return
        a, b = mid / h, end / h
        pars = [a, b, xc, b - a]
        if kind == "mean":
            truth = np.trapezoid((y - y[0]) / h, x) / (x[-1] - x[0])
            rough = b / 2
            expert = (a * xc + (a + b) * (1 - xc)) / 2
        else:
            truth = (y.max() - y[0]) / h
            rough = max(0, b)
            expert = max(a, b, 0)
    elif kind == "gap":
        h = np.ptp(y[[0, 1, 3, 4]])
        if h == 0:
            return
        a, b, c = (y[[1, 3, 4]] - y[0]) / h
        d = (x[2] - x[1]) / (x[3] - x[1])
        pars = [a, b, c, d]
        truth = (y[2] - y[0]) / h
        rough = a
        expert = (1 - d) * a + d * b
    elif kind == "rate":
        changes = np.diff(y[:4])
        h = max(abs(changes))
        if h == 0:
            return
        a, b, c = changes[::-1] / h
        d = (x[-1] - x[-2]) / (x[-2] - x[-3])
        pars = [a, b, c, d]
        truth = (y[-1] - y[-2]) / h
        rough = a
        expert = d * (0.75 * a + 0.25 * b)
    elif kind == "deriv":
        rates = np.diff(y[::2]) / np.diff(x[::2])
        h = max(abs(rates))
        if h == 0:
            return
        a, b = rates / h
        c = (y[-1] - y[0]) / (x[-1] - x[0]) / h
        pars = [a, b, c, xc]
        truth = (y[3] - y[1]) / (x[3] - x[1]) / h
        rough = c
        expert = (a + b) / 2
    elif kind == "inverse":
        m = 1 + j % 3
        r = 1 + (j + 1) % 3
        if y[4] == y[0]:
            return
        a, b = (y[[m, r]] - y[0]) / (y[4] - y[0])
        c = (x[r] - x[0]) / (x[4] - x[0])
        pars = [a, b, c, 1 - a]
        truth = (x[m] - x[0]) / (x[4] - x[0])
        rough = a
        expert = np.interp(a, [0, b, 1], [0, c, 1]) if 0 < b < 1 else a
    elif kind in ("location", "spread"):
        h = np.ptp(y[:4])
        if h == 0:
            return
        a, b, c = (y[1:4] - y[0]) / h
        if kind == "location":
            d = (np.median(y[:4]) - y[0]) / h
            truth = (np.median(y[4:]) - y[0]) / h
            rough = c
            expert = d
        else:
            d = 1.0
            truth = np.ptp(y[4:]) / h
            rough = d
            expert = 0.8 * d
        pars = [a, b, c, d]
    return [*pars, truth, rough, expert]


def synthetic(seed):
    """Independent series with no measured values or historical results."""
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(("src", "id", "x", "y"))
    for i, source in enumerate(dict.fromkeys(t[1] for t in TASKS)):
        rng = np.random.default_rng([seed, 182, i])
        x = np.linspace(0.1, 4.1, 60)
        noise = rng.normal(0, 0.06, len(x))
        if source in ("Lightspeed", "Newcomb", "Gravimeter"):
            y = 10 + noise
        elif source in ("Forbes", "Wafer"):
            y = np.cumsum(rng.uniform(0.02, 0.1, len(x))) + x * x * 0.15
        elif source in ("Mercury", "Steam", "Cars", "Fatigue"):
            y = x * x + rng.uniform(0.15, 0.7) * x + noise
        elif source == "House":
            y = 5 - 1.1 * x + noise
        else:
            y = 4 + np.sin(x * rng.uniform(2, 6)) + noise
        for a, b in zip(x, y):
            writer.writerow((source, "synthetic", float(a), float(b)))
    return buffer.getvalue().encode()


def collect(data, seed):
    if data == "r":
        rscript = shutil.which("Rscript")
        require(rscript, "Install R and its recommended packages to use the r source.")
        raw = subprocess.check_output(
            [rscript, "--vanilla", str(Path(__file__).with_name("sources.R"))],
            env=dict(os.environ, LC_ALL="C"),
            timeout=90,
        )
    elif data == "synthetic":
        raw = synthetic(seed)
    else:
        raise ValueError("Unsupported source.")
    z = defaultdict(lambda: defaultdict(list))
    for row in csv.DictReader(io.StringIO(raw.decode())):
        z[row["src"], row["id"]][float(row["x"])].append(float(row["y"]) if row["y"] else np.nan)
    windows = []
    meta = []
    counts = Counter()
    for (src, id), d in z.items():
        counts[src] += sum(int(np.isfinite(v)) for v in sum(d.values(), []))
    for task, (field, src, kind, n, title) in enumerate(TASKS):
        rows = []
        skipped = 0
        used = 0
        for (s, id), d in sorted(z.items()):
            if s != src:
                continue
            x = np.array(sorted(d))
            y = np.array([np.mean(d[k]) for k in x])
            count = len(rows)
            for j in range(len(x) - n + 1):
                if not np.isfinite(y[j : j + n]).all():
                    continue
                row = transform(kind, x[j : j + n], y[j : j + n], len(rows) + skipped)
                if row is None:
                    skipped += 1
                    continue
                rows.append(row)
            used += int(len(rows) > count)
        rounded = np.rint(np.asarray(rows) * 10000)
        require(np.isfinite(rounded).all() and (np.abs(rounded) < 2**63).all(), "Invalid normalized data.")
        a = rounded.astype("<i8")
        require(len(a) > 0 and a.shape[1] == 7, "Missing task windows.")
        windows.append(a / 10000)
        meta.append(
            dict(
                task=task,
                field=field,
                source=src,
                kind=kind,
                title=title,
                width=n,
                windows=len(a),
                skipped=skipped,
                series=used,
                extreme=int((abs(a[:, 4]) > 10**12).sum()),
                sha=hashlib.sha256(a.tobytes()).hexdigest(),
            )
        )
    return windows, dict(data=data, extraction=hashlib.sha256(raw).hexdigest(), tasks=meta, counts=dict(counts))
