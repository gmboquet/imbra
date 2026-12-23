import csv
import json
import sys
from pathlib import Path

import numpy as np

from .labs import arg, extend, labs, values

TOK = "P Q N K F G H J L T + - * / min max gap".split()


def read(path):
    return json.loads(Path(path).read_text())


def text(body):
    return " ".join(TOK[i] for i in body)


def writer(path, rows):
    with open(path, "w") as out:
        w = csv.DictWriter(out, list(rows[0]))
        w.writeheader()
        w.writerows(rows)


def grade(lab, goal, b, ledger):
    xs = extend(lab["raw"], ledger)
    v = values(xs, b)
    if not np.isfinite(v).all():
        raise ValueError("Non-finite setting score.")
    idx = arg(v)
    rows = np.arange(len(idx))
    oracle = arg(lab["design"][goal])
    true = lab["exact"][goal]
    novel = np.ptp(v) > 1e-9 and all(np.max(np.abs(v - z)) > 1e-9 for z in xs)
    return dict(
        body=text(b),
        success=true[rows, idx].mean(),
        observed=lab["binary"][goal, rows, idx].mean(),
        null=lab["null"][rows, idx].mean() if goal else "",
        oracle=(true[rows, idx] == true[rows, oracle]).mean(),
        random=true.mean(),
        specialist=true[rows, arg(lab["special"][goal])].mean(),
        optimum=true[rows, oracle].mean(),
        first=true[:, 0].mean(),
        reuse=int(max(b[0], b[2]) >= 4),
        novel=int(novel),
        constant=int(np.ptp(v) < 1e-9),
        first_choice=(idx == 0).mean(),
    )


def evaluate(h, path="predict"):
    labs_by_d = {d: labs(h, d, 1024, True) for d in (3, 4, 5)}
    r = read(f"{path}/{h}.json")
    rows = []
    for p in r["predictions"]:
        lbl = dict(h=h, arm=p["arm"], g=p["g"], goal=p["goal"], d=p["d"])
        for name, b in p["bodies"].items():
            ledger = p["ledger"]
            if name.startswith("empty_"):
                ledger = []
            if name == "latest":
                ledger = ledger[:-1]
            entry = grade(labs_by_d[p["d"]], p["goal"], b, ledger)
            rows.append(dict(**lbl, who=name, **entry))
    return rows


if __name__ == "__main__":
    writer("cases.csv", [r for h in map(int, sys.argv[1:]) for r in evaluate(h)])
