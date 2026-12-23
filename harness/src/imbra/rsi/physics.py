"""Storage conservation and a bounded manufactured heat-equation experiment.

Input consists solely of finite measurements, counts, and tolerances. All
stencils, reference solutions, and proof predicates are generated here.
"""

from __future__ import annotations

import math
from fractions import Fraction
from itertools import accumulate

from . import quantitative as q

_FIELDS = {
    "balance": {"storage", "influx", "outflux"},
    "diffusion": {"cells", "diffusivity", "time"},
}
KINDS = frozenset(_FIELDS)


def _balance(c, tol):
    storage = q._series(c["storage"], 2)
    incoming = q._series(c["influx"])
    outgoing = q._series(c["outflux"])
    if len(incoming) != len(outgoing) or len(storage) != len(incoming) + 1:
        raise ValueError("Provide one more storage reading than the number of flow intervals.")
    if min(*storage, *incoming, *outgoing) < 0:
        raise ValueError("Supply nonnegative stored amounts and separate influx and outflux magnitudes.")

    # Bind each prefix sum to the preceding value, beginning with zero. This
    # retains all source measurements in the proof without quadratic expansion.
    scale = q._scale([*storage, *incoming, *outgoing, tol])
    limit = int(tol * scale)
    rows = []
    local = []
    drift = []
    total = 0
    cumulative = zip(accumulate(incoming), accumulate(outgoing), strict=True)
    initial = int(storage[0] * scale)
    for i, (inc, out) in enumerate(zip(incoming, outgoing, strict=True)):
        delta = f"({int(inc * scale)} - {int(out * scale)})"
        prior, current = int(storage[i] * scale), int(storage[i + 1] * scale)
        following = total + int((inc - out) * scale)
        rows.extend(
            [
                q._bound(f"{current} - {prior} - {delta}", 0, limit),
                q._bound(f"({total}) + {delta}", following, 0),
                q._bound(f"{current} - {initial}", following, limit),
            ]
        )
        total = following
        local.append(abs(storage[i + 1] - storage[i] - inc + out))
        gained, lost = next(cumulative)
        drift.append(abs(storage[i + 1] - storage[0] - gained + lost))
    worst = max(max(local), max(drift))
    # Decide each row separately to avoid Lean's instance synthesis limit
    # on a single proposition with up to 189 conjuncts.
    program = q._join([row[0] for row in rows], "and")
    theorem = q._join([f"(decide {row[1]})" for row in rows], "&&") + " = true"
    return q._result(
        f"Every interval and cumulative |Δstorage − influx + outflux| ≤ {tol}",
        "Each storage difference is checked against its interval flows. Each prefix is also checked against "
        "the accumulated net flow, so small persistent losses cannot hide within per-step bounds.",
        {
            "Intervals": len(local),
            "Integer scale": scale,
            "Net flow": Fraction(total, scale),
            "Storage change": storage[-1] - storage[0],
            "Worst interval residual": max(local),
            "Worst interval (1-based)": local.index(max(local)) + 1,
            "Worst cumulative residual": max(drift),
            "Worst prefix length": drift.index(max(drift)) + 1,
        },
        [
            "Influx and outflux are totals integrated over each interval. The amounts must share units and timing.",
            "Assumes all sources and sinks were counted. Measurement quality and completeness are unverified.",
        ],
        [(program, theorem)],
        worst <= tol,
    )


def _advance(u, r):
    """Explicit forward Euler, centered second difference, fixed zero endpoints."""
    return [0.0] + [r * u[j - 1] + (1 - 2 * r) * u[j] + r * u[j + 1] for j in range(1, len(u) - 1)] + [0.0]


def _integrate(cells, steps, tau):
    r = float(tau * cells * cells / steps)
    mode = [0.0] + [math.sin(math.pi * j / cells) for j in range(1, cells)] + [0.0]
    u = mode
    # A second implementation evolves the discrete Laplacian eigenmode.
    multiplier = 1 - 4 * r * math.sin(math.pi / (2 * cells)) ** 2
    amplitude = 1.0
    residual = 0.0
    boundary = 0.0
    repeat = 0.0
    for _ in range(steps):
        v = _advance(u, r)
        if len(v) != cells + 1 or not all(map(math.isfinite, v)):
            raise ValueError("Incomplete or non-finite heat solver trajectory.")
        residual = max(residual, max(abs(v[j] - u[j] - r * (u[j - 1] - 2 * u[j] + u[j + 1])) for j in range(1, cells)))
        boundary = max(boundary, abs(v[0]), abs(v[-1]))
        u = v
        amplitude *= multiplier
        repeat = max(repeat, max(abs(x - amplitude * y) for x, y in zip(u, mode, strict=True)))
    reference = math.exp(-(math.pi**2) * float(tau))
    error = max(abs(x - reference * y) for x, y in zip(u, mode, strict=True))
    return tuple(Fraction(str(x)) for x in (error, repeat, residual, boundary))


def _diffusion(c, tol):
    n = c["cells"]
    k = q._number(c["diffusivity"])
    time = q._number(c["time"])
    tau = k * time
    if type(n) is not int or not 8 <= n <= 64:
        raise ValueError("Choose 8 to 64 spatial cells on the coarse grid.")
    if min(k, time, tol) <= 0 or not Fraction(1, 100) <= tau <= Fraction(1, 5):
        raise ValueError("Use positive diffusivity, time and tolerance with 0.01 ≤ diffusivity × time ≤ 0.2.")

    # Keep the diffusion number fixed across grids and safely below the CFL
    # limit. Avoid r = 1/6 where leading time and space errors would cancel.
    steps = math.ceil(8 * tau * n * n)
    r = tau * n * n / steps
    coarse = _integrate(n, steps, tau)
    fine = _integrate(2 * n, 4 * steps, tau)
    ec, ef = coarse[0], fine[0]
    repeat, residual, boundary = (max(coarse[i], fine[i]) for i in range(1, 4))
    ratio = ec / ef if ef else None
    # Cross multiplication avoids a rounded logarithm deciding convergence.
    # The expected reduction factor for second order is four.
    bounds = [
        (r, 0, Fraction(1, 8)),
        (ef, 0, tol),
        (ec, 4 * ef, Fraction(3, 10) * ef),
        (residual, 0, Fraction(1, 10**13)),
        (boundary, 0, 0),
        (repeat, 0, Fraction(1, 10**10)),
    ]
    positive = (f"(0 < {ef.numerator})", f"(0 < {ef.numerator})")
    passed = ef > 0 and all(abs(x - y) <= z for x, y, z in bounds)
    return q._result(
        f"Heat equation uₜ = ({k})uₓₓ at t = {time}, fine-grid max error ≤ {tol}",
        "Forward Euler with centered differences runs on N and 2N cells. The fine time step is one quarter as large, keeping κ Δt / Δx² ≤ 1/8. "
        "The coarse-to-fine error ratio must be 3.7 to 4.3. Every update residual must be at most 1e-13 "
        "and endpoints must remain zero. A second sine-mode evolution must agree within 1e-10 at every step on both grids.",
        {
            "Exact solution": "u(x,t) = sin(πx) exp(−κπ²t)",
            "Diffusivity κ": k,
            "Time": time,
            "Cells": f"{n} and {2 * n}",
            "Time steps": f"{steps} and {4 * steps}",
            "Diffusion number κ Δt / Δx²": float(r),
            "Coarse max error": float(ec),
            "Fine max error": float(ef),
            "Error ratio": float(ratio) if ratio is not None else "Undefined",
            "Max update residual": float(residual),
            "Max boundary error": float(boundary),
            "Max solver disagreement": float(repeat),
        },
        [
            "Unit interval, zero Dirichlet boundaries, initial u(x,0) = sin(πx), constant positive diffusivity and no sources.",
            "The two discrete solves and continuous reference use double precision. Refinement checks this case only.",
            "The proof checks the reported error and stability inequalities. The numerical experiment cannot establish physical applicability.",
        ],
        [q._pair(*row) for row in bounds] + [positive],
        passed,
        reproduced=repeat <= Fraction(1, 10**10),
    )


def check(c: dict) -> dict:
    """Check a complete balance or run the bounded two-grid simulation."""
    kind = c.get("kind") if type(c) is dict else None
    if type(kind) is not str or kind not in KINDS or set(c) != {"kind", "tolerance", *_FIELDS[kind]}:
        raise ValueError("Missing or unexpected physics claim fields.")
    tol = q._number(c["tolerance"])
    if tol < 0:
        raise ValueError("Use a nonnegative tolerance.")
    return _balance(c, tol) if kind == "balance" else _diffusion(c, tol)
