"""Fixed offline pipeline. Training, prediction and grading use distinct snapshots."""

import sys
import time
from pathlib import Path

import numpy as np

if not __package__:
    # Isolated script invocation deliberately omits the caller's current directory.
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from imbra.rsi.measured import WEIGHTS, digest, now, require, save, write
from imbra.rsi.measured.backbone import audit, make_cache
from imbra.rsi.measured.engine import ARMS, STEPS, labels, modelat, proposals, split, train
from imbra.rsi.measured.observations import collect
from imbra.rsi.measured.scoring import score, summarize


def load(path):
    with np.load(path, allow_pickle=False) as records:
        return dict(records)


def run(root, model_dir, seed, data, streams):
    start = time.monotonic()
    jobs = streams * 8
    package = Path(__file__).resolve().parent
    save(
        root / "protocol.json",
        dict(
            started=now(),
            seed_namespace=seed,
            weights=WEIGHTS,
            model="HuggingFaceTB/SmolLM2-135M",
            arms=ARMS,
            streams=streams,
            folds=8,
            held_tasks_per_fold=3,
            data=data,
            checkpoints=STEPS,
            steps_per_student=8,
            lessons_per_task=48,
            source_sha256={p.name: digest(p) for p in [*package.glob("*.py"), package / "sources.R"]},
            primary="D8S minus Z0S, sampled utility, equal weights for tasks and streams",
        ),
    )

    print(">> Collecting", data, "series and building held-field splits")
    windows, inventory = collect(data, seed)
    save(root / "inventory.json", inventory)
    write(root / "tasks.csv", inventory["tasks"])
    np.savez_compressed(root / "windows.npz", **{str(i): v for i, v in enumerate(windows)})
    print(">> Computing local SmolLM2 activations")
    model, tokenizer = make_cache(root, model_dir)
    cache = load(root / "activations.npz")
    (root / "states").mkdir()
    for j in range(jobs):
        if j % 8 == 0:
            print(f">> Improving researchers and fitting fresh students, stream {j // 8 + 1}/{streams}")
        tasks, _ = split(j % 8)
        state = train(cache, seed, j, [windows[i] for i in tasks])
        np.savez_compressed(root / "states" / f"{j:03}.npz", **state)
    del windows
    pinned = [
        "protocol.json",
        "inventory.json",
        "windows.npz",
        "model.json",
        "activations.npz",
        "prompts.json",
        *[f"states/{j:03}.npz" for j in range(jobs)],
    ]
    weights = {p: digest(root / p) for p in pinned}
    save(root / "freeze.json", dict(utc=now(), files=weights))
    print(">> Freezing held-field predictions before grading")
    (root / "emissions").mkdir()
    predictions = {}
    for j in range(jobs):
        stream, fold = divmod(j, 8)
        state = load(root / "states" / f"{j:03}.npz")
        emitted = {k: proposals(cache, modelat(state, k), seed, stream, fold).astype(np.int8) for k in labels()}
        path = f"emissions/{j:03}.npz"
        np.savez_compressed(root / path, **emitted)
        predictions[path] = digest(root / path)
    examples = jobs * (1 + len(ARMS) * len(STEPS)) * 21 * 48
    save(
        root / "predictions-freeze.json",
        dict(utc=now(), freeze=digest(root / "freeze.json"), training_examples=examples, files=predictions),
    )
    print(">> Grading frozen predictions on held-out measurements")
    require(all(digest(root / p) == h for p, h in weights.items()), "Training snapshot changed.")
    raw = load(root / "windows.npz")
    windows = [raw[str(t)] for t in range(24)]
    rows = []
    for j in range(jobs):
        if j % 8 == 0:
            print(f">> Scoring held fields, stream {j // 8 + 1}/{streams}")
        path = f"emissions/{j:03}.npz"
        require(digest(root / path) == predictions[path], "Changed predictions.")
        state = load(root / "states" / f"{j:03}.npz")
        rows.extend(score(j, state, load(root / path), windows))
    require(len(rows) == jobs * 3 * 2 * (len(labels()) + 2), "Incomplete held scores.")
    write(root / "scores.csv", rows)
    sample, differences, fields = summarize(root, rows, streams)
    print(">> Checking dense patches against direct model forwards")
    checks = audit(root, cache, model, tokenizer, jobs)
    result = dict(
        finished=now(),
        seconds=round(time.monotonic() - start, 2),
        seed=seed,
        streams=streams,
        data=data,
        readings=sum(inventory["counts"].values()),
        sources=len(inventory["counts"]),
        windows=sum(r["windows"] for r in inventory["tasks"]),
        tasks=len(inventory["tasks"]),
        extreme_targets=sum(r["extreme"] for r in inventory["tasks"]),
        held_prediction_blocks=jobs * len(labels()),
        training_examples=examples,
        max_logit_error=max(r["max_abs"] for r in checks),
        weight_audits=len(checks),
        sample=sample,
        differences=differences,
        fields=fields,
    )
    save(root / "summary.json", result)


if __name__ == "__main__":
    run(Path.cwd(), Path(sys.argv[1]), int(sys.argv[2]), sys.argv[3], int(sys.argv[4]))
