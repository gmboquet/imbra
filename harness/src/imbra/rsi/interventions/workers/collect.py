import importlib.metadata
import json
import sys
from pathlib import Path

import numpy as np

from .decoder import phrase, request
from .labs import SUBJECTS, labs


def collect(ids, backend="public"):
    if backend not in ("public", "scicert"):
        raise ValueError("Invalid intervention replay backend.")
    dependencies = ["torch", "transformers", "scipy", "numpy"]
    if backend == "scicert":
        dependencies.append("scicert")
    Path("versions.json").write_text(json.dumps({p: importlib.metadata.version(p) for p in dependencies}))
    with open("traces.jsonl", "x") as stream:
        for h in ids:
            records = json.loads(Path(f"fit/{h}.json").read_text())["records"]
            if not (len(records) == 20):
                raise ValueError(f"Training invariant failed in history {h}.")
            with np.load(f"fit/{h}.npz", allow_pickle=False) as archive:
                weights = dict(archive)
            panels = {}
            for t in range(4):
                lab = labs(h, t, 192)
                for key in ("raw", "binary", "exact"):
                    panels[f"generation_{t + 1}_{key}"] = np.array(lab[key])
            np.savez_compressed(f"fit/{h}-panels.npz", **panels)
            for arm in "ABCDZ":
                ledger = [[], []]
                for t, r in enumerate(item for item in records if item["arm"] == arm):
                    if not (r["g"] == t + 1 and len(r["goals"]) == 2):
                        raise ValueError(f"Training invariant failed in history {h}.")
                    if not (len(r["loss"]) == (0 if arm == "Z" else 8)):
                        raise ValueError(f"Training invariant failed in history {h}.")
                    for role in ["teacher", "student"] if t + 1 in (1, 2, 4) else ["teacher"]:
                        w = weights[f"{arm}{t + 1}{role}"]
                        if not (np.isfinite(w).all() and w.shape == (16896,)):
                            raise ValueError(f"Training invariant failed in history {h}.")
                        changed = bool(np.any(w[12288:]))
                        if not (changed == (arm != "Z" or role == "student")):
                            raise ValueError(f"Training invariant failed in history {h}.")
                        if role == "student":
                            if not (len(r["studentloss"]) == 24):
                                raise ValueError(f"Training invariant failed in history {h}.")
                    if t == 3:
                        if not (len(r["audit"]) == 2 and all(0 <= a["diff"] < 0.01 for a in r["audit"])):
                            raise ValueError(f"Training invariant failed in history {h}.")
                    for goal, g in enumerate(r["goals"]):
                        if not (len(g["draws"]) == 24):
                            raise ValueError(f"Training invariant failed in history {h}.")
                        winner = max((d for d in g["draws"] if d["valid"]), key=lambda d: d["score"])
                        if not (g["winner"] == winner["body"] and g["text"] == phrase(g["winner"])):
                            raise ValueError(f"Training invariant failed in history {h}.")
                        prompt = request(SUBJECTS[t % 3], goal, ledger[goal])
                        row = dict(
                            history=h,
                            arm=arm,
                            generation=t + 1,
                            goal=goal,
                            field=SUBJECTS[t % 3],
                            split="development",
                            panel_seed=24519999 + 1000 * h + t,
                            proposal_seed=4590234 + h * 100 + t * 10 + goal,
                            prompt=prompt,
                            response=g["text"],
                            score=winner["score"],
                            draws=24,
                            valid=sum(d["valid"] for d in g["draws"]),
                        )
                        stream.write(json.dumps(row, allow_nan=False) + "\n")
                        ledger[goal].append(g["winner"])


if __name__ == "__main__":
    collect(map(int, sys.argv[2:]), sys.argv[1])
