from itertools import product

import numpy as np
from scipy.special import ndtr

SUBJECTS = [
    "Mechanical damping",
    "Thermal response",
    "Hydraulic flow",
    "Optical diffraction",
    "Stellar transit photometry",
    "Room acoustics",
]


def labs(h, t, m, held=False):
    d = t if held else t % 3
    if d not in (range(3, 6) if held else range(3)):
        raise ValueError("Invalid development or transfer field.")
    r = np.random.default_rng(24519999 + 1000 * h + t + 100 * held)
    x = np.sort(r.uniform(0.02, 1.0, (m, 12)), axis=1)
    a, b, c, s = r.uniform(0.5, 1.5, (4, m, 1))
    # Dimensionless-response surrogates, scaled into detector ticks.
    if d == 0:
        p = np.exp(-3 * b * x)
        q = 1 / (1 + 3 * c * x)
    if d == 1:
        p = 1 - np.exp(-3 * b * x)
        q = 1 - np.exp(-3 * c * x**2)
    if d == 2:
        p = b * x
        q = c * np.sqrt(x)
    if d == 3:
        p = np.sinc(3 * b * x) ** 2
        q = np.sinc(2 * c * x) ** 2 * np.cos(5 * np.pi * b * x) ** 2
    if d == 4:
        p = np.maximum(0, 1 - ((x - 0.5) * 3 / b) ** 2) ** 0.5
        q = (1 + np.cos(2 * np.pi * (x - 0.5) * c)) / 2
    if d == 5:
        p = (1 + 0.8 * np.cos(7 * np.pi * b * x)) / 2
        q = 1 / (1 + (3 * c * x) ** 2)
    offset = r.uniform(0.04, 0.5, (m, 1))
    p, q = [np.rint(a * 9 * (y - offset)) for y in (p, q)]
    n = np.ceil(s * (0.6 + 5 * x) * r.uniform(0.45, 1.65, x.shape))
    k = r.integers(1, 5, x.shape).astype(float)
    z = r.standard_normal((3,) + x.shape)
    dist = np.abs(p - q)
    low = np.minimum(p, q)
    d0 = dist * k / (2 * n)
    d1 = low * k / n - 1.6448536269514722
    return dict(
        raw=[p, q, n, k],
        exact=np.stack([ndtr(d0), ndtr(d1)]),
        binary=np.stack([z[0] < d0, z[1] < d1]),
        null=z[2] > 1.6448536269514722,
        special=[dist, low],
        design=[d0, d1],
    )


def values(xs, body):
    i, j, k = body
    x, y = xs[i], xs[k]
    if j == 10:
        return x + y
    if j == 11:
        return x - y
    if j == 12:
        return x * y
    if j == 13:
        return x / np.maximum(1, np.abs(y))
    if j == 14:
        return np.minimum(x, y)
    if j == 15:
        return np.maximum(x, y)
    if j == 16:
        return np.abs(x - y)
    raise ValueError(body)


def extend(raw, ledger):
    xs = list(raw)
    for b in ledger:
        xs.append(values(xs, b))
    return xs


def arg(x):
    # Deterministic first setting for nearest 10^-10 score ties.
    return np.round(x, 10).argmax(1)


def proposal(model, a, bank, lab, goal, ledger, arm, r):
    k = bank[1]
    bodies = list(product(range(k), range(10, 17), range(k)))
    prob = model.distribution(a, bank)
    xs = extend(lab["raw"], ledger)
    specialist = arg(lab["special"][goal])
    rows = np.arange(len(specialist))
    outcome = lab["binary" if arm == "A" else "exact"][goal]
    log = []

    def batch(n, p):
        for i in r.choice(len(prob), n, p=p / p.sum(), replace=False):
            prob[i] = 0
            body = bodies[i]
            value = values(xs, body)
            valid = np.ptp(value) > 1e-9 and all(np.max(np.abs(value - z)) > 1e-9 for z in xs)
            idx = arg(value)
            score = (idx == specialist).mean() if arm == "B" else outcome[rows, idx].mean()
            log.append(dict(body=body, score=float(score), valid=bool(valid)))

    def win():
        return max(log, key=lambda x: x["score"] if x["valid"] else -1)

    batch(16, prob)
    p = prob
    if arm == "D":
        center = win()["body"]
        mask = (np.asarray(bodies) != center).sum(1) == 1
        p = prob * mask
        if (p > 0).sum() < 8:
            p = prob * (mask + 1e-8)
    batch(8, p)
    if not win()["valid"]:
        raise ValueError("No admissible proposal.")
    return win()["body"], log
