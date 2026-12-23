"""Bounded formal checks with a real optional Lean and SciCert replay."""

import json

import pytest

from imbra.rsi import checkers, claims, formal, geolean


def verify(question):
    return formal.check(formal.parse(question))


@pytest.fixture
def pure(monkeypatch):
    monkeypatch.setattr(claims, "_lean", lambda proof: "passed")
    monkeypatch.setattr(claims, "_scicert", lambda program, truth: ("passed" if truth else "failed", {"value": truth}))


def test_specific_questions_only():
    assert formal.parse("What is a newton?") is None
    assert formal.parse("/proveX x=x") is None
    assert formal.parse("/units 1 km = 1000 m") == dict(kind="units", expression="1 km = 1000 m")


@pytest.mark.parametrize(
    "case",
    [
        "/units 1 L = 1000 cm^3",
        "/units 0.5 L = 500 mL",
        "/units 1 kWh = 3.6 MJ",
        "/units 1 g = 1000 mg",
        "/units 36 km/h = 10 m/s",
        "/units -7.2 km/h = -2 m/s",
        "/units 90 min = 1 h + 1800 s",
        "/units 1 m = 1000000 μm",
        "/units 1 V = 1 A * 1 Ω",
        "/units 1 atm = 101325 Pa",
        "/units 10 N = 2 kg * 5 m/s^2",
        "/units 9.8 m/s^2 = 980 cm*s^-2",
        "/units 10 J = 1 N · 10 m",
        "/units 50 W = 100 J / (2 s)",
        "/units (1 / 2) * m = 50 cm",
        "/units 5 m + 100 cm = 6 m",
        "/dimensions m = km",
        "/dimensions J = kg*m^2/s^2",
        "/dimensions Pa = N/m^2",
        "/dimensions 1 V = 250 mA * 250 ohm",
        "/prove (x + y)^2 = x^2 + 2*x*y + y^2",
        "/prove (x-z)*(x+z) = x^2 - z^2",
        "/prove x / 2 = 0.5*x",
        "/prove -x^2 = 0-x*x",
        "/derivative x^3 + 2*x = 3*x^2 + 2",
        "/derivative (x + y)^3 = 3*(x+y)^2",
        "/derivative x^2 / 2 + x*z = x + z",
        "/derivative x - x = 0",
        "/derivative x^6 = 6*x^5",
    ],
)
def test_exact_supported_cases(pure, case):
    result = verify(case)
    assert result["checks"]["consistent"] == "passed"
    assert set(result["checks"].values()) == {"passed"}
    assert "theorem arithmeticClaim" in result["proof"]
    if case.startswith("/units"):
        assert "scicert" in result["checks"] and "module imbra.units" in result["program"]
    else:
        assert "scicert" not in result["checks"]
    assert result["assumptions"] and result["facts"]
    assert json.loads(json.dumps(result)) == result


@pytest.mark.parametrize(
    "case",
    [
        "/units 1 m = 1 s",
        "/units 1 m + 1 s = 2 m",
        "/units 1 m + 1 s = 2 s",
        "/dimensions m + s = m",
        "/dimensions N = J",
        "/dimensions 10 Pa = 3 kg/m^2",
        "/prove (x+y)^2 = x^2+y^2",
        "/prove x*(x-1)*(x-2)*(x-3)*(x-4)*(x-5) = 0",
        "/derivative x^2 = x",
        "/derivative x^2 + y = 2*x + y",
    ],
)
def test_inconsistent_cases(pure, case):
    result = verify(case)
    assert result["checks"]["consistent"] == "failed"
    assert "passed" not in result["checks"].values()
    assert "scicert" not in result["checks"]


def test_scale_and_dimensions_are_separate(pure):
    assert verify("/units 1 m = 1 km")["checks"] == dict(consistent="passed", lean="failed", scicert="failed")
    assert verify("/dimensions 1 m = 1 km")["checks"] == dict(consistent="passed", lean="passed")


@pytest.mark.parametrize(
    "case",
    [
        "/prove x = x\n#eval 1",
        "/prove x = x -- sorry",
        "/prove 1 = 1",
        "/prove x=x=x",
        "/prove x = x; theorem empty",
        "/prove x^^2 = x*x",
        "/prove x^2^2=x",
        "/prove x/y=1",
        "/prove x^7 = 1",
        "/prove (x^4)^2 = x",
        "/prove x/0 = 0",
        "/prove x/0.0 = x",
        "/prove x^(-1) = x",
        "/prove 2x = x+x",
        "/prove (x = x",
        "/prove (x) = (x",
        "/prove x =",
        "/prove " + "1" * 90 + "*x=x",
        "/prove " + "(" * 19 + "x" + ")" * 19 + "=x",
        "/prove " + "x+" * 60 + "x=x",
        "/derivative y^2 = 2*y",
        "/derivative sin(x) = cos(x)",
        "/units 3 dollars = 3 kg",
        "/units 1 m = 1 °C",
        "/units 1 / 2 m = 50 cm",
        "/units 1 kg/0 = 1 kg",
        "/units 1 m = 0^(-1)*m",
        "/units 1 cm = 0.01 m initially",
        "/units 3 m = s =",
        "/units (2 m)^9 = 5 m",
        "/units ((m^6)^6)^6 = 1 m",
    ],
)
def test_reject_invalid_or_untrusted_text(case, monkeypatch):
    monkeypatch.setattr(claims, "_lean", lambda *args: pytest.fail("Called Lean"))
    monkeypatch.setattr(claims, "_scicert", lambda *args: pytest.fail("Called SciCert"))
    with pytest.raises(ValueError):
        verify(case)


@pytest.mark.parametrize(
    "bad",
    [
        None,
        {},
        {"kind": [], "expression": "m=m"},
        {"kind": "units", "expression": True},
        {"kind": "units", "expression": "m=m", "proof": "pass"},
        {"kind": "identity", "expression": "x" * 390},
    ],
)
def test_strict_fields(bad):
    with pytest.raises(ValueError):
        formal.check(bad)


def test_missing_verifiers_do_not_count_as_success(monkeypatch):
    monkeypatch.setattr(claims, "_lean", lambda proof: "unavailable")
    monkeypatch.setattr(claims, "_scicert", lambda *args: ("unavailable", {}))
    record = verify("/units 1 km = 1000 m")
    assert record["checks"] == dict(consistent="passed", lean="unavailable")
    assert claims.NO_REPLAY in record["assumptions"] and not record["program"] and not record["receipt"]
    assert verify("/units 1 km = 999 m")["checks"]["consistent"] == "failed"
    assert verify("/prove x=x")["checks"]["lean"] == "unavailable"


@pytest.mark.parametrize(
    "case,passed",
    [
        ("/units 36 km/h = 10 m/s", True),
        ("/units 1 mg = 0.002 g", False),
        ("/units 100 cm + 1 m = 2 m", True),
        ("/dimensions J = kg*m^2/s^2", True),
        ("/dimensions N = J", False),
        ("/prove (x+y)^2 = x^2+2*x*y+y^2", True),
        ("/prove (x+y)^2 = x^2+y^2", False),
        ("/derivative x^3 + 2*x = 3*x^2 + 2", True),
        ("/derivative x^3 + 2*x = 3*x^2", False),
        ("/derivative x^2/2 + y*x = x+y", True),
    ],
)
def test_real_formal_evidence(case, passed):
    try:
        geolean._compiler()
    except ValueError:
        pytest.skip("Needs Lean 4.24")
    result = verify(case)
    assert result["checks"]["lean"] == ("passed" if passed else "failed")
    if case.startswith("/units"):
        if checkers.scicert_available():
            assert result["receipt"]["value"]["value"] is passed
        else:
            assert "scicert" not in result["checks"] and claims.NO_REPLAY in result["assumptions"]
    if not passed:
        assert "Lean confirmed" in result["detail"]
    if case.startswith("/dimensions"):
        assert "List.zipWith" in result["proof"] or "List Int" in result["proof"]
