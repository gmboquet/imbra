"""Bounded numerical checks for declared data and claims, with replayable integer comparisons."""

from __future__ import annotations

import math
import statistics
from decimal import Decimal, localcontext
from fractions import Fraction

from . import claims

_FIELDS = {
    "mean": "values expected",
    "variance": "values expected",
    "confidence": "values level lower upper tolerance",
    "hypothesis": "values null alpha reject",
    "observations": "predicted observed uncertainty",
    "decay": "initial rate time expected tolerance",
}
KINDS = frozenset(_FIELDS)
_DECIMALS = "Input numbers use their parsed decimal values. Submitted tolerances are absolute and inclusive."
_INFERENCE = [
    "The sample is assumed independent and identically distributed from a normal population.",
    "The data selection, assumptions, and choice of test are unverified.",
    "The t probabilities, critical values and endpoints use double precision.",
    "The arithmetic proof covers decimal numerical outputs and thresholds. It does not prove the distribution model or solver.",
]


def _number(value):
    if type(value) not in (int, float) or not -(10**12) <= value <= 10**12:
        raise ValueError("Use finite JSON numbers of magnitude at most 10^12.")
    q = Fraction(str(value))
    if q.denominator > 10**20:
        raise ValueError("Use a decimal denominator of at most 10^20.")
    return q


def _series(values, minimum=1):
    if not isinstance(values, list) or not minimum <= len(values) <= 64:
        raise ValueError(f"Supply {minimum} to 64 numbers per series.")
    return [_number(x) for x in values]


def _scale(numbers):
    return math.lcm(*(v.denominator for v in numbers))


def _join(parts, op):
    # Balanced trees keep the source compiler and proof kernel within their depth budgets.
    if len(parts) == 1:
        return parts[0]
    mid = len(parts) // 2
    return f"({_join(parts[:mid], op)} {op} {_join(parts[mid:], op)})"


def _bound(expr, expected, tolerance):
    # expr is produced only by integer formatting and fixed arithmetic templates below.
    delta = f"(({expr}) - ({expected}))"
    return f"(abs({delta}) <= {tolerance})", f"(Int.natAbs ({delta} : Int) ≤ {tolerance})"


def _pair(actual, expected, tolerance):
    scale = _scale([actual, expected, tolerance])
    return _bound(str(int(actual * scale)), int(expected * scale), int(tolerance * scale))


def _decision(p, alpha, reject):
    scale = _scale([p, alpha])
    a, b = int(p * scale), int(alpha * scale)
    return (f"({a} < {b})", f"({a} < {b})") if reject else (f"({b} <= {a})", f"({b} ≤ {a})")


def _status(ok):
    return "passed" if ok else "failed"


def _result(title, detail, facts, assumptions, comparisons, truth, *, validated=True, reproduced=None):
    expr = _join([row[0] for row in comparisons], "and")
    prop = _join([row[1] for row in comparisons], "∧")
    program = f'language "1.0";\nmodule imbra.quantitative version "1";\nlet result = {expr};\n'
    statement = prop if truth else f"¬ ({prop})"
    proof = f"import Std\n\ntheorem arithmeticClaim : {statement} := by decide +kernel\n#print axioms arithmeticClaim\n"
    checks = {}
    limits = [_DECIMALS, *assumptions]
    replay = claims.replay(program, truth, checks, limits)
    lean = claims._lean(proof)
    if not truth and lean == "passed":
        detail += " Lean proved the negation of the numerical comparison."
        lean = "failed"
    checks.update(lean=lean, validation=_status(truth and validated))
    if reproduced is not None:
        checks["reproduced"] = _status(reproduced)
    return dict(
        expression=title,
        detail=detail,
        **replay,
        proof=proof,
        checks=checks,
        facts=[dict(label=k, value=str(v)) for k, v in facts.items()],
        assumptions=limits,
    )


def _summary(kind, xs, expected, tol):
    n = len(xs)
    scale = _scale([*xs, expected, tol])
    scaled = [f"({int(x * scale)})" for x in xs]
    total = _join(scaled, "+")
    if kind == "mean":
        formula = "Mean = Σx / n"
        value = statistics.mean(xs)
        numerator, factor = total, n
    else:
        formula = "Sample variance = (n Σx² − (Σx)²) / (n (n − 1))"
        value = statistics.variance(xs)
        squares = _join([f"({x} * {x})" for x in scaled], "+")
        numerator = f"({n} * {squares} - {total} * {total})"
        factor = n * (n - 1) * scale
    bound = _bound(numerator, int(expected * scale) * factor, int(tol * scale) * factor)
    return _result(
        f"{formula} within {tol} of {expected}" if tol else f"{formula} = {expected}",
        "Each sample enters the scaled integer comparison. Independent exact arithmetic uses the original fractions.",
        {"Sample size": n, "Input scale": scale, "Computed": value, "Absolute error": abs(value - expected)},
        ["The sample is unweighted. The result describes the supplied values only."],
        [bound],
        abs(value - expected) <= tol,
    )


def calculate(kind, values):
    """Compute a sample statistic without rounding a fractional result for the verifier."""
    if kind not in {"mean", "variance"}:
        raise ValueError("Unknown sample statistic.")
    xs = _series(values, 1 if kind == "mean" else 2)
    expected = (statistics.mean if kind == "mean" else statistics.variance)(xs)
    return _summary(kind, xs, expected, Fraction(0))


def _observations(c):
    predicted, observed, uncertainty = (_series(c[name]) for name in ("predicted", "observed", "uncertainty"))
    if not len(predicted) == len(observed) == len(uncertainty) or min(uncertainty) < 0:
        raise ValueError("Provide one observed value and nonnegative uncertainty per prediction.")
    rows = list(zip(predicted, observed, uncertainty, strict=True))
    margins = [u - abs(p - o) for p, o, u in rows]
    i = margins.index(min(margins))
    return _result(
        "Every |prediction − observation| ≤ its declared uncertainty",
        "Each row is compared in order. This checks agreement with the supplied bounds, without inferring calibration.",
        {
            "Rows": len(rows),
            "Outside bounds": sum(m < 0 for m in margins),
            "Tightest row (1-based)": i + 1,
            "Prediction": predicted[i],
            "Observation": observed[i],
            "Uncertainty": uncertainty[i],
            "Smallest margin": margins[i],
        },
        [
            "Rows must match in time, position and units. Independence and origin of the measurements are unverified.",
            "Uncertainty means an absolute error allowance here, without a probability interpretation.",
        ],
        [_pair(*r) for r in rows],
        min(margins) >= 0,
    )


def _central_mass(t, df):
    """Independent two-sided Student t central mass for integer degrees of freedom.

    Substitution t = sqrt(df) tan(theta) gives density proportional to
    cos(theta) ** (df-1). Integrate by parts from zero to theta and normalize
    by the same recurrence at pi/2.
    """
    theta = math.atan(abs(t) / math.sqrt(df))
    s, z = math.sin(theta), math.cos(theta)
    m = df - 1
    odd = m % 2
    area, total = (s, 1.0) if odd else (theta, math.pi / 2)
    for k in range(odd + 2, m + 1, 2):
        area = (s * z ** (k - 1) + (k - 1) * area) / k
        total *= (k - 1) / k
    return min(1.0, max(0.0, area / total))


def _critical(level, df):
    left, right = 0.0, 1024.0  # df >= 1 and central mass <= 0.999
    for _ in range(64):
        mid = (left + right) / 2
        if _central_mass(mid, df) < level:
            left = mid
        else:
            right = mid
    return (left + right) / 2


def _inference(c, xs, tol):
    n = len(xs)
    df = n - 1
    mean = statistics.mean(xs)
    se = math.sqrt(statistics.variance(xs) / n)
    if se == 0:
        raise ValueError("A one-sample t check requires positive sample variance.")
    facts = {"Sample size": n, "Degrees of freedom": df, "Sample mean": mean, "Standard error": se}
    if c["kind"] == "confidence":
        level, lower, upper = (_number(c[k]) for k in ("level", "lower", "upper"))
        if not Fraction(1, 2) <= level <= Fraction(999, 1000) or lower >= upper or tol <= 0:
            raise ValueError("Specify a confidence level from 0.5 to 0.999, ordered endpoints and positive tolerance.")
    else:
        null, alpha, reject = _number(c["null"]), _number(c["alpha"]), c["reject"]
        if not Fraction(1, 100000) <= alpha <= Fraction(1, 2) or type(reject) is not bool:
            raise ValueError("Use an alpha from 0.00001 to 0.5 and a boolean rejection decision.")
    from scipy.stats import t

    if c["kind"] == "confidence":
        critical = _critical(float(level), df)
        margin = se * critical
        reference = t.interval(float(level), df, loc=float(mean), scale=se)
        endpoints = [float(mean) - margin, float(mean) + margin, *map(float, reference)]
        if (
            any(not math.isfinite(x) for x in endpoints)
            or min(endpoints[1] - endpoints[0], endpoints[3] - endpoints[2]) <= 0
        ):
            raise ValueError("The interval cannot be resolved at floating-point precision.")
        pairs = [(Fraction(str(x)), y, tol) for x, y in zip(endpoints, [lower, upper] * 2, strict=True)]
        err = max(abs(x - y) for x, y, _ in pairs)
        converged = math.isclose(critical, float(t.ppf((1 + float(level)) / 2, df)), rel_tol=2e-9)
        # Guard against catastrophic cancellation and tolerance-boundary decisions.
        buffer = 8 * math.ulp(float(mean)) + 2e-9 * margin
        resolved = float(abs(tol - err)) > buffer
        facts.update(
            {
                "SciPy interval": str(endpoints[2:]),
                "Independent interval": str(endpoints[:2]),
                "Maximum endpoint error": err,
                "Numerical guard": buffer,
            }
        )
        return _result(
            f"Two-sided {float(level)} Student t interval [{lower}, {upper}] within {tol}",
            "Both endpoints use the sample mean plus or minus a t critical value times the standard error. "
            "SciPy is cross-checked by integration of the transformed density and bisection. "
            "Validation requires agreement and a decision outside the numerical guard.",
            facts,
            _INFERENCE,
            [_pair(*r) for r in pairs],
            err <= tol,
            validated=converged and resolved,
        )

    statistic = float(mean - null) / se
    p = float(2 * t.sf(abs(statistic), df))
    independent = 1 - _central_mass(statistic, df)
    if not math.isfinite(p):
        raise ValueError("Invalid t probability.")
    probs = [Fraction(str(x)) for x in (p, independent)]
    resolved = min(abs(float(x - alpha)) for x in probs) > 2e-12
    converged = math.isclose(p, independent, abs_tol=2e-12, rel_tol=2e-10)
    facts.update(
        {
            "t statistic": statistic,
            "SciPy two-sided p": p if p >= 1e-12 else "< 1e-12",
            "Independent p": independent if independent >= 1e-12 else "< 1e-12",
            "Decision rule": "Reject if p < alpha",
        }
    )
    action = "Reject" if reject else "Do not reject"
    return _result(
        f"{action} H₀ (mean = {null}) at alpha {alpha}, two-sided t test",
        "The SciPy tail probability and independent transformed-density integral must support the same decision. "
        "Validation excludes p within 2e-12 of alpha. Failure to reject cannot establish the null or imply causation.",
        facts,
        _INFERENCE,
        [_decision(x, alpha, reject) for x in probs],
        all((x < alpha) == reject for x in probs),
        validated=converged and resolved,
    )


def _decay(c, tol):
    initial, rate, time, expected = (_number(c[k]) for k in ("initial", "rate", "time", "expected"))
    if min(initial, rate, time, tol) <= 0 or rate * time > 20:
        raise ValueError("Use positive initial value, rate, time and tolerance, with rate × time at most 20.")
    from scipy.integrate import solve_ivp

    with localcontext() as ctx:
        ctx.prec = 36
        y0 = Decimal(initial.numerator) / initial.denominator
        exponent = -(rate * time)
        analytical = y0 * (Decimal(exponent.numerator) / exponent.denominator).exp()
        reference = Fraction(analytical)
    # Nondimensionalize so both integrations run on the same well-conditioned [0,20] domain.
    values = []
    facts = {
        "Initial value": initial,
        "Rate": rate,
        "Elapsed time": time,
        "Analytical reference (36 digits)": analytical,
    }
    for method in ("DOP853", "RK45"):
        result = solve_ivp(lambda _, y: -y, (0.0, float(rate * time)), [1.0], method=method, rtol=2e-12, atol=1e-21)
        if not result.success or not math.isfinite(result.y[0, -1]):
            raise ValueError("The integration did not complete.")
        value = Fraction(str(float(initial) * float(result.y[0, -1])))
        values.append(value)
        facts[method] = float(value)
    pairs = [(x, expected, tol) for x in [reference, *values]]
    solver_bound = reference / Fraction(10**8)
    agreement = [(x, reference, solver_bound) for x in values]
    reproduced = all(abs(x - y) <= z for x, y, z in agreement)
    facts["Largest claim error"] = float(max(abs(x - expected) for x, _, _ in pairs))
    return _result(
        f"y′ = −({rate}) × y, y(0) = {initial}, y({time}) within {tol} of {expected}",
        "Two fresh initial value solves must match the analytical exponential within 1e-8 relative error. "
        "All three endpoint estimates must match the declared value within the submitted tolerance.",
        facts,
        [
            "The rate is constant. Time and reciprocal rate must use compatible units.",
            "The analytical value uses 36 significant digits. Solver endpoints use double precision.",
            "The proof covers the reported numerical comparisons. It gives no global error bound or physical validation.",
        ],
        [_pair(*r) for r in pairs + agreement],
        reproduced and all(abs(x - y) <= z for x, y, z in pairs),
        reproduced=reproduced,
    )


def check(c: dict) -> dict:
    """Verify one structured claim. Never run a supplied model, function, or expression."""
    kind = c.get("kind") if type(c) is dict else None
    if type(kind) is not str or kind not in KINDS:
        raise ValueError("Unknown quantitative claim.")
    required = {"kind", *_FIELDS[kind].split()}
    if set(c) != required and not (kind in {"mean", "variance"} and set(c) == required | {"tolerance"}):
        raise ValueError("Missing or unexpected quantitative claim fields.")
    tol = _number(c.get("tolerance", 0))
    if tol < 0:
        raise ValueError("Use a nonnegative tolerance.")
    try:
        if kind == "observations":
            return _observations(c)
        if kind == "decay":
            return _decay(c, tol)
        xs = _series(c["values"], 1 if kind == "mean" else 2)
        if kind in {"mean", "variance"}:
            return _summary(kind, xs, _number(c["expected"]), tol)
        return _inference(c, xs, tol)
    except ImportError:
        return dict(
            expression=f"Numerical check for {kind}",
            detail="Install the SciPy dependency for this check.",
            checks={"validation": "unavailable"},
            facts=[],
            assumptions=[],
        )
