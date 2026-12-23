"""Exact descriptive checks, numerical cross-validation and real verifier replays."""

import json
import math
import sys

import pytest

from imbra.rsi import checkers, claims, geolean
from imbra.rsi import quantitative as q

MEAN = dict(kind="mean", values=[-0.9, 0.2, 0.1], expected=-0.2)
VARIANCE = dict(kind="variance", values=[2, 4, 6], expected=4)
OBSERVED = dict(kind="observations", predicted=[1, -2], observed=[1.02, -2.1], uncertainty=[0.1, 0.1])
HYPOTHESIS = dict(kind="hypothesis", values=[1, 2, 3, 4, 5], null=0, alpha=0.05, reject=True)
CONFIDENCE = dict(kind="confidence", values=[1, 2, 3, 4, 5], level=0.95, lower=1.037, upper=4.963, tolerance=0.001)
DECAY = dict(kind="decay", initial=10, rate=0.5, time=2, expected=3.6788, tolerance=0.0001)


@pytest.fixture
def check(monkeypatch):
    monkeypatch.setattr(claims, "_scicert", lambda src, truth: ("passed" if truth else "failed", dict(value=truth)))
    monkeypatch.setattr(claims, "_lean", lambda proof: "passed")
    return q.check


@pytest.mark.parametrize(
    "claim",
    [
        None,
        {},
        {"kind": []},
        {"kind": "model"},
        dict(MEAN, values=[]),
        dict(MEAN, values=[1] * 65),
        dict(MEAN, expected=None),
        dict(MEAN, values=[True]),
        dict(MEAN, values=["1;#eval 1"]),
        dict(MEAN, tolerance=-0.1),
        dict(MEAN, values=[math.nan]),
        dict(MEAN, values=[math.inf]),
        dict(MEAN, expected=10**13),
        dict(MEAN, expected=1e-25),
        dict(MEAN, values="123"),
        dict(VARIANCE, values=[1]),
        dict(OBSERVED, predicted=[1]),
        dict(OBSERVED, uncertainty=[0.1, -0.1]),
        dict(OBSERVED, uncertainty=0.1),
        dict(HYPOTHESIS, alpha=0),
        dict(HYPOTHESIS, reject=1),
        dict(HYPOTHESIS, values=[1, 1]),
        dict(CONFIDENCE, tolerance=0),
        dict(CONFIDENCE, level=1),
        dict(CONFIDENCE, lower=6),
        dict(DECAY, solver="untrusted"),
        dict(DECAY, rate=0),
        dict(DECAY, time=100),
        dict(DECAY, tolerance=0),
        dict(DECAY, initial=-1),
        dict(DECAY, expected=False),
    ],
)
def test_reject_malformed_and_unbounded_before_verification(claim, monkeypatch):
    monkeypatch.setattr(q, "_result", lambda *a, **kw: pytest.fail("Untrusted input reached a verifier"))
    with pytest.raises(ValueError):
        q.check(claim)


def facts(result):
    return {pair["label"]: pair["value"] for pair in result["facts"]}


def test_sample_estimates_use_decimal_input_and_bessel_correction(check):
    assert facts(check(MEAN))["Computed"] == "-1/5"
    assert facts(check(VARIANCE))["Computed"] == "4"
    assert check(dict(VARIANCE, expected=8 / 3))["checks"]["validation"] == "failed"
    assert check(dict(VARIANCE, expected=4.001, tolerance=0.001))["checks"]["validation"] == "passed"
    assert check(dict(VARIANCE, expected=4.001, tolerance=0.0009999999))["checks"]["validation"] == "failed"
    rows = [1e12, -1e12, 1e-20]
    assert check(dict(MEAN, expected=0, values=rows))["checks"]["validation"] == "failed"
    assert check(dict(MEAN, expected=0, values=rows, tolerance=1e-19))["checks"]["validation"] == "passed"


def test_last_row_and_exact_uncertainty_are_checked(check):
    claim = dict(OBSERVED, predicted=[1] * 64, observed=[1.1] * 64, uncertainty=[0.1] * 64)
    record = check(claim)
    assert record["checks"]["validation"] == "passed"
    assert record["proof"].count("Int.natAbs") == record["program"].count("abs(") == 64
    claim["observed"][-1] = 1.1000000000000003
    rejected = check(claim)
    assert set(rejected["checks"].values()) == {"failed"}
    assert facts(rejected)["Tightest row (1-based)"] == "64"
    assert facts(rejected)["Outside bounds"] == "1"


def test_inference_requires_both_methods_and_considered_precision(check, monkeypatch):
    scipy = pytest.importorskip("scipy.stats")
    assert check(CONFIDENCE)["checks"]["validation"] == "passed"
    assert check(dict(CONFIDENCE, upper=4.96))["checks"]["validation"] == "failed"
    assert check(HYPOTHESIS)["checks"]["validation"] == "passed"
    assert check(dict(HYPOTHESIS, null=3, reject=False))["checks"]["validation"] == "passed"
    assert check(dict(HYPOTHESIS, null=3, reject=True))["checks"]["validation"] == "failed"
    alpha = float(scipy.ttest_1samp(HYPOTHESIS["values"], 0).pvalue)
    for reject in [True, False]:
        assert check(dict(HYPOTHESIS, alpha=alpha, reject=reject))["checks"]["validation"] == "failed"
    monkeypatch.setattr(q, "_central_mass", lambda t, df: 0.0)
    assert check(HYPOTHESIS)["checks"]["validation"] == "failed"
    assert check(CONFIDENCE)["checks"]["validation"] == "failed"


def test_independent_tail_calculation_and_quantiles():
    t = pytest.importorskip("scipy.stats").t
    for df in range(1, 64):
        for x in (0, 0.25, 1, 2.5, 100):
            assert 1 - q._central_mass(x, df) == pytest.approx(2 * t.sf(x, df), abs=2e-13)
        for level in (0.5, 0.95, 0.999):
            assert q._critical(level, df) == pytest.approx(t.ppf((1 + level) / 2, df), rel=2e-9)


def test_independent_integrations_verify_their_own_scope(check, monkeypatch):
    scipy = pytest.importorskip("scipy.integrate")
    wrong = check(dict(DECAY, expected=4))
    assert wrong["checks"]["validation"] == "failed"
    assert wrong["checks"]["reproduced"] == "passed"
    integrate = scipy.solve_ivp

    def perturb(*a, **kw):
        result = integrate(*a, **kw)
        if kw["method"] == "RK45":
            result.y[0, -1] += 0.1
        return result

    monkeypatch.setattr(scipy, "solve_ivp", perturb)
    assert set(check(dict(DECAY, tolerance=20))["checks"].values()) == {"failed"}


def test_no_dependency_or_check_cannot_pass(monkeypatch):
    monkeypatch.setitem(sys.modules, "scipy.stats", None)
    monkeypatch.setitem(sys.modules, "scipy.integrate", None)
    for c in (CONFIDENCE, HYPOTHESIS, DECAY):
        assert q.check(c)["checks"] == {"validation": "unavailable"}
    monkeypatch.setattr(claims, "_scicert", lambda *args: ("unavailable", {}))
    monkeypatch.setattr(claims, "_lean", lambda *args: "unavailable")
    mean = q.check(MEAN)
    assert mean["checks"] == dict(lean="unavailable", validation="passed")
    assert claims.NO_REPLAY in mean["assumptions"] and not mean["program"] and not mean["receipt"]


@pytest.mark.parametrize(
    "claim,truth",
    [
        (MEAN, True),
        (VARIANCE, True),
        (OBSERVED, True),
        (CONFIDENCE, True),
        (HYPOTHESIS, True),
        (DECAY, True),
        (dict(MEAN, expected=1), False),
        (dict(VARIANCE, expected=7), False),
        (dict(OBSERVED, observed=[1.02, -2.11]), False),
        (dict(CONFIDENCE, upper=6), False),
        (dict(HYPOTHESIS, reject=False), False),
        (dict(DECAY, expected=2), False),
    ],
)
def test_real_execution_replay_and_kernel_proof(claim, truth):
    if claim["kind"] in {"confidence", "hypothesis", "decay"}:
        pytest.importorskip("scipy")
    try:
        geolean._compiler()
    except ValueError:
        pytest.skip("Needs Lean 4.24")
    result = q.check(claim)
    expected = "passed" if truth else "failed"
    assert result["checks"]["validation"] == result["checks"]["lean"] == expected
    assert ("¬ " in result["proof"]) != truth
    receipt = result["receipt"]
    if checkers.scicert_available():
        from scicert.language.v1 import compiler

        assert result["checks"]["scicert"] == expected and receipt["value"]["value"] is truth
        assert compiler.replay_source(result["program"].encode(), receipt, inputs={}) == receipt
    else:
        assert "scicert" not in result["checks"] and not receipt and claims.NO_REPLAY in result["assumptions"]
    assert json.loads(json.dumps(result, allow_nan=False)) == result
