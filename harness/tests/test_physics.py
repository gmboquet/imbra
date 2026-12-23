"""Conservation and heat-equation checks through the local proof path."""

import json
import math
from fractions import Fraction

import pytest

from imbra.rsi import checkers, claims, geolean, physics

BALANCE = dict(kind="balance", storage=[10, 12, 11], influx=[3, 1], outflux=[1, 2], tolerance=0.01)
HEAT = dict(kind="diffusion", cells=16, diffusivity=1, time=0.1, tolerance=0.001)
DRIFT = dict(BALANCE, storage=[10, 12.01, 11.02])
STRICT = dict(HEAT, tolerance=1e-6)


def facts(record):
    return {row["label"]: row["value"] for row in record["facts"]}


@pytest.fixture
def check(monkeypatch):
    monkeypatch.setattr(claims, "_scicert", lambda src, value: ("passed" if value else "failed", dict(value=value)))
    monkeypatch.setattr(claims, "_lean", lambda src: "passed")
    return physics.check


@pytest.mark.parametrize(
    "claim",
    [
        None,
        {},
        dict(kind=[]),
        dict(BALANCE, storage=[10]),
        dict(BALANCE, influx=[1] * 65),
        dict(BALANCE, influx=[3]),
        dict(BALANCE, storage=[1, 0, -1]),
        dict(BALANCE, influx=[-1, 1]),
        dict(BALANCE, outflux=[0, True]),
        dict(BALANCE, tolerance=-0.1),
        dict(BALANCE, storage=["1", "2", "3"]),
        dict(HEAT, cells=16.0),
        dict(HEAT, cells=True),
        dict(HEAT, cells=7),
        dict(HEAT, cells=65),
        dict(HEAT, tolerance=0),
        dict(HEAT, diffusivity=math.nan),
        dict(HEAT, time=math.inf),
        dict(HEAT, time=0.009),
        dict(HEAT, time=0.201),
        dict(HEAT, diffusivity=-1, time=-0.1),
        dict(HEAT, solver="untrusted"),
    ],
)
def test_input_contract_is_closed(monkeypatch, claim):
    monkeypatch.setattr(physics, "_integrate", lambda *a: pytest.fail("Unexpected integration"))
    monkeypatch.setattr(claims, "_scicert", lambda *a: pytest.fail("Unexpected verification"))
    with pytest.raises(ValueError):
        physics.check(claim)


def test_balance_detects_drift_and_local_defects(check):
    record = check(dict(BALANCE, storage=[10, 12.01, 11.01]))
    assert record["checks"]["validation"] == "passed"
    assert record["program"].count("abs(") == record["proof"].count("Int.natAbs") == 6
    drift = check(DRIFT)
    assert facts(drift)["Worst interval residual"] == "1/100"
    assert facts(drift)["Worst cumulative residual"] == "1/50"
    assert drift["checks"]["validation"] == "failed"
    # Cumulative errors on opposite sides of zero lie within bounds.
    # Their difference still violates an individual time-step balance.
    jump = check(dict(BALANCE, storage=[10, 12.01, 10.99]))
    assert facts(jump)["Worst cumulative residual"] == "1/100"
    assert facts(jump)["Worst interval residual"] == "1/50"
    assert jump["checks"]["validation"] == "failed"


@pytest.mark.parametrize("cells,time", [(8, 0.01), (9, 0.2), (16, 0.1), (64, 0.01)])
def test_two_meshes_and_eigenmode_reproduction(check, cells, time):
    result = check(dict(HEAT, cells=cells, time=time))
    assert set(result["checks"].values()) == {"passed"}
    data = facts(result)
    assert 3.7 <= float(data["Error ratio"]) <= 4.3
    assert float(data["Max update residual"]) <= 1e-13
    assert float(data["Max solver disagreement"]) <= 1e-10
    if cells == 16:
        assert float(data["Fine max error"]) == pytest.approx(7.416962627e-5, abs=1e-12)


def test_reproduced_solver_can_fail_declared_tolerance(check):
    result = check(STRICT)
    assert result["checks"]["validation"] == "failed"
    assert result["checks"]["reproduced"] == "passed"


def test_disconnected_stencil_fails_independent_checks(check, monkeypatch):
    monkeypatch.setattr(physics, "_advance", lambda u, r: list(u))
    result = check(dict(HEAT, tolerance=2))
    assert set(result["checks"].values()) == {"failed"}
    assert float(facts(result)["Max update residual"]) > 1e-13


@pytest.mark.parametrize("bad", [[], [math.nan] * 17])
def test_bad_trajectory_cannot_be_verified(check, monkeypatch, bad):
    monkeypatch.setattr(physics, "_advance", lambda u, r: bad)
    with pytest.raises(ValueError):
        check(HEAT)


@pytest.mark.parametrize("defect", ["order", "boundary", "residual", "repeat", "zero"])
def test_each_numerical_guard_is_required(check, monkeypatch, defect):
    def integrate(n, steps, tau):
        x = Fraction(1, 10000)
        error = x if n == 32 or defect == "order" else 4 * x
        return (
            error if defect != "zero" else 0,
            x if defect == "repeat" else 0,
            x if defect == "residual" else 0,
            x if defect == "boundary" else 0,
        )

    monkeypatch.setattr(physics, "_integrate", integrate)
    assert check(HEAT)["checks"]["validation"] == "failed"


@pytest.mark.parametrize(
    "claim,truth",
    [
        (BALANCE, True),
        (DRIFT, False),
        (HEAT, True),
        (STRICT, False),
        (dict(BALANCE, storage=list(range(63, -1, -1)), influx=[1] * 63, outflux=[2] * 63, tolerance=0), True),
    ],
)
def test_real_certificates_replay(claim, truth):
    try:
        geolean._compiler()
    except ValueError:
        pytest.skip("Needs Lean 4.24")
    result = physics.check(claim)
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
