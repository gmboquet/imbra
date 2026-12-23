import json
import sys
import time
from pathlib import Path

import numpy as np

from .decoder import LM, Adapt
from .labs import SUBJECTS


def evaluate(model, h):
    start = time.time()
    records = json.loads(Path(f"fit/{h}.json").read_text())["records"]
    with np.load(f"fit/{h}.npz", allow_pickle=False) as archive:
        weights = dict(archive)
    frozen = Adapt(112456 + h)
    out = []
    audit = []
    extra = {}
    losses = {}
    for arm in "ABCDZ":
        selected = [r for r in records if r["arm"] == arm]
        books = [[r["goals"][g]["winner"] for r in selected] for g in (0, 1)]
        # Independent mismatch students only at G4, trained solely on other objective
        wrong = []
        for goal in (0, 1):
            history = books[1 - goal]
            traces = [
                model.trace(model.prefix(SUBJECTS[t % 3], 1 - goal, history[:t]), b) for t, b in enumerate(history)
            ]
            w = Adapt(492012 + h)
            losses[f"{arm}{goal}"] = model.train(w, traces, 24)
            extra[f"{arm}{goal}"] = w.flat()
            wrong.append(w)
        for g in (1, 2, 4):
            a, s = [Adapt.restore(weights[f"{arm}{g}{who}"]) for who in ("teacher", "student")]
            for goal in (0, 1):
                ledger = books[goal][:g]
                generic = model.prefix("General instrumentation", goal, ledger)
                for d in (3, 4, 5):
                    subj = SUBJECTS[d]
                    normal = model.prefix(subj, goal, ledger)
                    empty = model.prefix(subj, goal, [])
                    swapped = model.prefix(subj, 1 - goal, ledger)
                    bodies = {
                        "latest": ledger[-1],
                        "frozen": model.choose(frozen, normal),
                        "empty_frozen": model.choose(frozen, empty),
                    }
                    for who, agent in (("teacher", a), ("student", s)):
                        for lab, bank in (
                            ("", normal),
                            ("empty_", empty),
                            ("opposite_", swapped),
                            ("generic_", generic),
                        ):
                            b = model.choose(agent, bank)
                            bodies[lab + who] = b
                            if d == 3 and goal == 0 and lab == "" and g == 4:
                                exact, argmax = model.actual(agent, subj, goal, ledger, b)
                                x, y, valid = model.trace(bank, b)
                                agree = bool((exact.masked_fill(~valid, float("-inf")).argmax(-1) == y).all())
                                delta = float((exact - model.logits(agent, x).detach()).abs().max())
                                audit.append(
                                    dict(
                                        arm=arm,
                                        kind=who,
                                        agreement=agree,
                                        max_diff=delta,
                                        unconstrained=argmax.tolist(),
                                        target=[model.ids[v] for v in b],
                                    )
                                )
                                if not agree or not delta < 0.01:
                                    raise ValueError("Student or author decoding mismatch.")
                    if g == 4:
                        bodies["wrong_student"] = model.choose(wrong[goal], normal)
                    out.append(dict(arm=arm, g=g, goal=goal, d=d, ledger=ledger, bodies=bodies))
    np.savez(f"predict/{h}.npz", **extra)
    dt = time.time() - start
    Path(f"predict/{h}.json").write_text(
        json.dumps(
            dict(seconds=dt, unique=len(model.seen), predictions=out, checks=audit, losses=losses),
            separators=(",", ":"),
        )
    )
    print("decode", h, len(model.seen), round(dt, 3))
    model.seen.clear()


if __name__ == "__main__":
    model = LM()
    for h in map(int, sys.argv[1:]):
        evaluate(model, h)
