"""Grade frozen program predictions, then aggregate over tasks and streams."""

import numpy as np

from . import require, write
from .engine import ARMS, graded, labels, modelat, predict, split
from .observations import NAMES


def score(j, weights, predictions, windows):
    seed, fold = divmod(j, 8)
    rows = []

    def record(t, label, mode, err, use):
        rows.append(
            dict(
                stream=seed,
                field=NAMES[fold],
                task=int(t),
                label=label,
                decode=mode,
                utility=graded(err).mean(),
                hit=(abs(err) <= 0.2).mean(),
                mae=abs(err).mean(),
                calls=use,
            )
        )

    for k in labels():
        m = modelat(weights, k)
        gen = predictions[k]
        for i, t in enumerate(split(fold)[1]):
            d = windows[t]
            y = predict(m[2], gen[i : i + 1], d[None])[0]
            err = y - d[None, :, 4]
            use = (gen[i, :, 1:] >= 8).any(1)
            record(t, k, "sample", err[:-1], use[:-1].mean())
            record(t, k, "greedy", err[-1], float(use[-1]))
    for t in split(fold)[1]:
        for k, col in [("rough", 5), ("expert", 6)]:
            for mode in ["sample", "greedy"]:
                record(t, k, mode, windows[t][:, col] - windows[t][:, 4], 0.0)
    return rows


KPI = ["utility", "hit", "mae", "calls"]
labels_all = labels() + ["rough", "expert"]
modes = ["sample", "greedy"]


def records(rows, nstreams):
    values = {(m, label): np.full((nstreams, 24, 4), np.nan) for m in modes for label in labels_all}
    for r in rows:
        a = values[r["decode"], r["label"]]
        a[int(r["stream"]), int(r["task"])] = [float(r[s]) for s in KPI]
    require(all(np.isfinite(a).all() for a in values.values()), "Incomplete or non-finite scores.")
    return values


def summarize(root, rows, nstreams):
    data = records(rows, nstreams)
    tables = []
    fields = []
    cols = []
    comparisons = []
    for (mode, k), x in data.items():
        row = dict(label=k, mode=mode, **dict(zip(KPI, x.mean((0, 1)))))
        tables.append(row)

        for f in range(8):
            v = x[:, 3 * f : 3 * f + 3].mean((0, 1))
            fields.append(dict(label=k, mode=mode, field=NAMES[f], **dict(zip(KPI, v))))
    for m in modes:
        for role in "PS":
            for a in ARMS:
                final = a + "8" + role
                for ref in dict.fromkeys(
                    [
                        "Z0" + role,
                        a + "1" + role,
                        a + "4" + role,
                        "C8" + role,
                        "N8" + role,
                        "R8" + role,
                        a + "8V",
                        "Z0P",
                        "expert",
                        "rough",
                        "B8" + role,
                        "A8" + role,
                    ]
                ):
                    if ref == final:
                        continue
                    d = data[m, final] - data[m, ref]
                    streams = d.mean(1)
                    fld = d.reshape(nstreams, 8, 3, 4).mean((0, 2))
                    for j, measure in enumerate(KPI):
                        y = streams[:, j]
                        q = y.mean()
                        r = (2.13145 if nstreams == 16 else 12.7062) * y.std(ddof=1) / np.sqrt(len(y))
                        e = fld[:, j]
                        comp = dict(
                            label=final,
                            ref=ref,
                            mode=m,
                            measure=measure,
                            delta=q,
                            lo=q - r,
                            hi=q + r,
                            positive_streams=(y > 0).sum(),
                            positive_fields=(e > 0).sum(),
                            least=e.min(),
                            most=e.max(),
                        )
                        comparisons.append(comp)

    for f in range(8):
        row = dict(field=NAMES[f])
        for k in ["Z0P", "Z0S", "A8S", "B8S", "C8S", "D1S", "D4S", "D8S", "D8V", "N8S", "R8S", "rough", "expert"]:
            row[k] = data["sample", k][:, 3 * f : 3 * f + 3, 0].mean()
        cols.append(row)
    write(root / "summary.csv", tables)
    write(root / "field_results.csv", fields)
    write(root / "field_table.csv", cols)
    write(root / "comparisons.csv", comparisons)

    sample = {r["label"]: {m: float(r[m]) for m in KPI} for r in tables if r["mode"] == "sample"}
    differences = {
        r["ref"]: {m: float(r[m]) for m in ("delta", "lo", "hi", "positive_streams", "positive_fields")}
        for r in comparisons
        if r["label"] == "D8S" and r["mode"] == "sample" and r["measure"] == "utility"
    }
    return sample, differences, cols
