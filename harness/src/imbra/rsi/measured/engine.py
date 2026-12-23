"""Policy improvement and fresh-student supervision on the last MLP output subspace.

The cache contains the fixed-prefix activations of all operator and argument
questions. Coefficients on the 63 fitting prompts represent an exact dense
weight update. Each student learns from its teacher's demonstrations alone.
"""

import numpy as np

from . import require
from .observations import TASK_IDS

OPS = ("mean", "diff", "sum", "prod", "max", "min", "gap", "ratio")
ARGS = ("a", "b", "c", "d", "zero", "one", "half", "rise")
T = 2.5

ARMS = "ABCDNR"
STEPS = (1, 4, 8)


def split(fold):
    h = TASK_IDS // 3 == fold
    return TASK_IDS[~h], TASK_IDS[h]


def init(words=()):
    a = np.eye(16)
    for op, x, y in words:
        a = np.vstack([a, (a[8 + x] + a[8 + y]) * 0.5])
    return (np.zeros((72, 16)), a[16:], list(words))


def names(words):
    tags = ARGS + tuple(f"w{i + 1}" for i in range(len(words)))
    return [f"lab_{OPS[op]}_{tags[x]}_{tags[y]}_{j + 1}" for j, (op, x, y) in enumerate(words)]


def addword(model, w):
    th, a, words = model
    m = np.vstack([np.eye(16), a])
    return th, np.vstack([a, 0.5 * (m[8 + w[1]] + m[8 + w[2]])]), words + [w]


def apply(op, x, y):
    return np.clip(
        np.choose(
            op,
            [
                (x + y) * 0.5,
                x - y,
                x + y,
                x * y,
                np.maximum(x, y),
                np.minimum(x, y),
                abs(x - y),
                x / np.maximum(0.25, abs(y)),
            ],
        ),
        -2.0,
        2.0,
    )


def predict(words, programs, rows):
    a, b, c, d = rows[:, :, :4].transpose(2, 0, 1)
    atoms = [a, b, c, d, a * 0, a * 0 + 1, a * 0 + 0.5, 2 * a - b]
    for op, x, y in words:
        atoms.append(apply(op, atoms[x], atoms[y]))
    args = np.stack(atoms, axis=1)
    o, x, y = programs.transpose(2, 0, 1)
    t = np.arange(len(rows))[:, None]
    return apply(o[:, :, None], args[t, x], args[t, y])


def state(C, model, tasks):
    th, a, words = model
    ix = (tasks[:, None] * 3 + np.arange(3)).ravel()
    v = C["orig"][ix]
    u = v + C["G"][ix] @ th
    ss = C["nz"][ix, None] + ((u * u).sum(1, keepdims=True) - (v * v).sum(1, keepdims=True)) / 576
    h = (u @ C["R"]) / np.sqrt(ss)
    logits = np.hstack([h, h @ a.T])
    return logits, (ix, u, ss, h)


def probs(logits, explore=0.0):
    out = []
    for j in range(3):
        x = logits[j::3, :8] if j == 0 else logits[j::3, 8:]
        p = np.exp((x - x.max(1, keepdims=True)) / T)
        out.append((1 - explore) * p / p.sum(1, keepdims=True) + explore / x.shape[1])
    return out


def sample(p, r, k):
    return np.stack([(r.random((len(v), k, 1)) > v.cumsum(1)[:, None, :]).sum(2) for v in p], axis=-1)


def credits(p, proposals, reward=None):
    # Aggregate token targets. With centered rewards the constant baseline vanishes.
    adv = (
        np.ones(proposals.shape[:2])
        if reward is None
        else (reward - reward.mean(1, keepdims=True)) / (0.05 + reward.std(1, keepdims=True))
    )
    out = []
    for j, v in enumerate(p):
        out.append(((proposals[:, :, j, None] == np.arange(v.shape[1])) * adv[:, :, None]).mean(1))
    return out


def update(C, model, cache, p, targets, prec, imitate=False):
    ix, u, ss, h = cache
    th, a, words = model
    dl = np.zeros((len(ix), 16 + len(a)))
    for j, v in enumerate(p):
        g = targets[j] - v if imitate else targets[j]
        dl[j::3, slice(None, 8) if j == 0 else slice(8, None)] = g / T
    dh = dl[:, :16] + dl[:, 16:] @ a
    du = (dh @ C["R"].T) / np.sqrt(ss) - u * (dh * h).sum(1, keepdims=True) / (576 * ss)
    dt = prec @ du
    # Bound the RMS logit step on training prompts with a fixed ridge preconditioner.
    norm = np.mean(((C["G"][np.ix_(ix, ix)] @ dt) @ C["R"]) ** 2) ** 0.5
    th = th.copy()
    th[ix] += dt * (0.28 if imitate else 0.42) / (0.06 + norm)
    da = dl[:, 16:].T @ h
    # Tangent step preserves coefficient sum, preventing vocabulary-wide norm drift.
    da -= da.mean(1, keepdims=True)
    a = a + (0.03 if imitate else 0.05) * da / (1 + np.linalg.norm(da, axis=1, keepdims=True))
    return (th, a, words)


def graded(err):
    return 1 / (1 + 4 * err**2)


def feedback(y, rows, arm):
    truth = rows[:, None, :, 4]
    if arm == "A":
        return (abs(y - truth) <= 0.2).mean(2)
    if arm == "B":
        return graded(y - rows[:, None, :, 6]).mean(2)
    quality = graded(y - truth)
    if arm == "C":
        return quality.mean(2)
    center = np.median(y, axis=1, keepdims=True)
    return (quality + 0.12 * np.tanh(3 * (y - center)) * np.sign(truth - center)).mean(2)


def student(C, m, namespace, seed, fold, tasks, prec):
    p = probs(state(C, m, tasks)[0])
    emitted = sample(p, np.random.default_rng([namespace, seed, fold, 310]), 48)
    labels = credits(p, emitted)
    child = init(m[2])
    for _ in range(8):
        logits, z = state(C, child, tasks)
        child = update(C, child, z, probs(logits), labels, prec, True)
    require(np.linalg.norm(child[0]) > 0, "Student weights unchanged.")
    return child, emitted


def place(records, prefix, m):
    records[prefix + "_theta"] = m[0]
    records[prefix + "_lex"] = m[1]
    records[prefix + "_words"] = np.array(m[2], dtype=np.int16).reshape(-1, 3)


def train(C, namespace, jobid, fit):
    seed, fold = divmod(jobid, 8)
    tasks, hold = split(fold)
    require(len(fit) == 21, "Expected exactly 21 training tasks.")
    ix = (tasks[:, None] * 3 + np.arange(3)).ravel()
    prec = np.linalg.inv(C["G"][np.ix_(ix, ix)] + np.eye(len(ix)) * 0.025)
    records = dict(fit=tasks, held=hold)

    def snapshot(key, m):
        child, emitted = student(C, m, namespace, seed, fold, tasks, prec)
        for kind, obj in [("P", m), ("S", child)]:
            require((obj[0].reshape(24, 3, -1)[hold] == 0).all(), "Held-field coefficients changed.")
            place(records, key + kind, obj)
        records[key + "_lesson"] = emitted.astype(np.int8)

    snapshot("Z0", init())
    for arm in ARMS:
        m = init()
        for g in range(1, 9):
            if arm == "R":
                m = init()
            r = np.random.default_rng([namespace, seed, fold, 24, g])
            draws = np.stack([r.integers(len(x), size=24) for x in fit])
            rows = np.stack([x[d] for x, d in zip(fit, draws)])
            logits, cache = state(C, m, tasks)
            p = probs(logits, 0.1)
            proposals = sample(p, r, 12)
            y = predict(m[2], proposals, rows)
            reward = feedback(y, rows, arm)
            new = update(C, m, cache, p, credits(p, proposals, reward), prec)
            require(np.linalg.norm(new[0] - m[0]) > 0, "Policy weights unchanged.")
            if arm != "N":
                gain = reward - reward.mean(1, keepdims=True)
                for j in np.argsort(-gain.ravel(), kind="stable"):
                    w = tuple(proposals.reshape(-1, 3)[j].tolist())
                    if w not in m[2]:
                        break
                require(w not in m[2], "No new definition available.")
                new = addword(new, w)
            m = new
            key = f"{arm}{g}"
            records[key + "_generated"] = proposals.astype(np.int8)
            records[key + "_reward"] = reward
            records["draws" + str(g)] = draws.astype(np.int32)
            if g in STEPS:
                snapshot(key, m)
    return records


def modelat(f, key):
    pre = key[:-1] + "P" if key[-1] == "V" else key
    defs = f[pre + "_words"].tolist()
    if key[-1] == "V":
        return init(defs)
    return f[pre + "_theta"], f[pre + "_lex"], defs


def labels():
    return ["Z0P", "Z0S"] + [f"{a}{g}{r}" for a in ARMS for g in STEPS for r in "PSV"]


def proposals(C, m, namespace, seed, fold):
    tasks = split(fold)[1]
    p = probs(state(C, m, tasks)[0])
    out = sample(p, np.random.default_rng([namespace, seed, fold, 640]), 48)
    gre = np.stack([v.argmax(1) for v in p], axis=-1)
    return np.concatenate([out, gre[:, None]], 1)
