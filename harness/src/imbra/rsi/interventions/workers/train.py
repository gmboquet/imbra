import json
import sys
import time
from pathlib import Path

import numpy as np

from .decoder import LM, Adapt, phrase
from .labs import SUBJECTS, labs, proposal

ARMS = "ABCDZ"


def fit(model, h):
    start = time.time()
    weights = {}
    records = []
    for arm in ARMS:
        a = Adapt(112456 + h)
        ledger = [[], []]
        examples = []
        for t in range(4):
            lab = labs(h, t, 192)
            rec = dict(arm=arm, g=t + 1, goals=[])
            for goal in (0, 1):
                subj = SUBJECTS[t % 3]
                bank = model.prefix(subj, goal, ledger[goal])
                b, draws = proposal(
                    model,
                    a,
                    bank,
                    lab,
                    goal,
                    ledger[goal],
                    arm,
                    np.random.default_rng(4590234 + h * 100 + t * 10 + goal),
                )
                examples.append(model.trace(bank, b))
                ledger[goal].append(b)
                rec["goals"].append(dict(winner=b, text=phrase(b), draws=draws))
            rec["loss"] = model.train(a, examples, 8) if arm != "Z" else []
            weights[f"{arm}{t + 1}teacher"] = a.flat()
            if t + 1 in (1, 2, 4):
                fresh = Adapt(492012 + h)
                rec["studentloss"] = model.train(fresh, examples, 24)
                weights[f"{arm}{t + 1}student"] = fresh.flat()
            if t == 3:
                rec["audit"] = []
                for goal in (0, 1):
                    b = ledger[goal][-1]
                    sub = ledger[goal][:-1]
                    obs, argmax = model.actual(a, subj, goal, sub, b)
                    est = model.logits(a, examples[-2 + goal][0]).detach()
                    diff = float((obs - est).abs().max())
                    rec["audit"].append(dict(diff=diff, full_vocab_top=argmax.tolist()))
                    if not diff < 0.01:
                        raise ValueError("Author adapter forward-pass mismatch.")
            records.append(rec)
        print("fit", h, arm, round(time.time() - start, 2), flush=True)
    np.savez(f"fit/{h}.npz", **weights)
    Path(f"fit/{h}.json").write_text(
        json.dumps(dict(seconds=time.time() - start, records=records, unique=len(model.seen)), separators=(",", ":"))
    )
    model.seen.clear()


if __name__ == "__main__":
    model = LM()
    for h in map(int, sys.argv[1:]):
        fit(model, h)
