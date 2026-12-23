"""Evidence for an isolated comparison, with deterministic failure states."""

import hashlib
import json
from pathlib import Path

import pytest

from imbra.rsi import checkers, claims, geolean


@pytest.mark.parametrize(
    "expression, expected",
    [
        ("19 + 23", "42"),
        ("1 / 3 + 1/ 6", "1/2"),
        ("−1 × (3 - 1)", "-2"),
        ("0.1 + .2", "3/10"),
        ("8 ÷ 4 ÷ 2", "1"),
        ("2 + 3 * 5 - 4", "13"),
        ("(-1 + 3)/-4", "-1/2"),
        ("9007199254740993 - 9007199254740992", "1"),
    ],
)
def test_exact_candidate(expression, expected):
    assert claims.solve(expression) == f"{expression} = {expected}"


@pytest.mark.parametrize(
    "text",
    [
        "123",
        "",
        "1 = 1 = 1",
        "0/0 = 1",
        "1 / (3 - 3) = 0",
        "7 * = 6",
        "3 2 = 32",
        "4^2 = 16",
        "1 = 1\naxiom impossible : False",
        "theorem x : False := by sorry",
        "1=1; import unknown",
        "1 = 1 and 99 = 0",
        "1 = 1.2.3",
        "1 == 1",
        "1 = 2 -- ignore",
        "(" * 15 + "0" + ")" * 15 + "=0",
        "1+" * 70 + "1=71",
        "9" * 200 + "=9",
        "1 " * 200 + "=1",
    ],
)
def test_unsupported_input_never_reaches_verifiers(text, monkeypatch):
    monkeypatch.setattr(claims, "_lean", lambda *_: pytest.fail("Unexpected Lean invocation"))
    monkeypatch.setattr(claims, "_scicert", lambda *_: pytest.fail("Unexpected SciCert invocation"))
    record = claims.check(text)
    assert record["scicert"] == record["lean"] == "unsupported"
    assert record["expression"] == text
    assert not any(record[k] for k in ("program", "proof", "receipt"))
    assert claims.solve(text) is None


def test_cores_are_optional(monkeypatch):
    import sys

    monkeypatch.setitem(sys.modules, "scicert", None)
    monkeypatch.setenv("IMBRA_LEAN", "relative-lean")
    record = claims.check("19 + 23 = 42")
    assert record["scicert"] == record["lean"] == "unavailable"
    assert record["receipt"] == {}


@pytest.mark.parametrize("out", ["", "warning", "'arithmeticClaim' depends on axioms: [sorryAx]"])
def test_lean_diagnostics_reject(out, monkeypatch):
    monkeypatch.setattr(geolean, "_compiler", lambda: Path("unused"))
    responses = iter(["Lean (version 4.24.0, test)", out])
    monkeypatch.setattr(geolean, "_run", lambda *_: next(responses))
    monkeypatch.setattr(claims, "_scicert", lambda *_: ("passed", {}))
    record = claims.check("1 = 1")
    assert record["lean"] == "failed"


def test_receipt_must_replay(monkeypatch):
    compiler = pytest.importorskip("scicert.language.v1.compiler")
    monkeypatch.setattr(compiler, "replay_source", lambda *a, **kw: {"outcome": "SUCCESS"})
    monkeypatch.setattr(claims, "_lean", lambda *_: "passed")
    record = claims.check("1 + 1 = 2")
    assert record["scicert"] == "failed" and not record["receipt"]


@pytest.mark.parametrize(
    "text,truth",
    [
        ("19 + 23 = 42", True),
        ("1 / 3 + 2 / 3 = 1", True),
        ("−2 × 4 + 6 ÷ 2 = -5", True),
        ("1 ≥ -3", True),
        ("3 < 1", False),
        ("0.1 + 0.2 = 0.30000000000000001", False),
        ("-1 / -3 ≤ 1 / 3", True),
        ("1 / (.5 + .25) > 1", True),
    ],
)
def test_real_claim_proofs(text, truth):
    try:
        geolean._compiler()
    except ValueError:
        pytest.skip("Needs Lean 4.24")
    record = claims.check(text)
    assert record["expression"] == text
    assert record["lean"] == ("passed" if truth else "failed")
    if checkers.scicert_available():
        from scicert.language.v1 import compiler

        assert record["scicert"] == record["lean"]
        program = record["program"].encode("ascii")
        receipt = record["receipt"]
        assert receipt["value"]["value"] is truth
        assert receipt["source_sha256"] == "sha256:" + hashlib.sha256(program).hexdigest()
        assert receipt == compiler.replay_source(program, receipt, inputs={})
    else:
        assert record["scicert"] == "unavailable" and claims.NO_REPLAY in record["assumptions"]
        assert not record["program"] and not record["receipt"]
    assert ("¬ " in record["proof"]) is not truth
    if "/" in text or "÷" in text:
        assert "≠ 0" in record["proof"]
    assert json.loads(json.dumps(record, allow_nan=False)) == record
