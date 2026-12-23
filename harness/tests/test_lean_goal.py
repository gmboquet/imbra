"""A model supplies a tactic block. The host alone owns the proposition and compiler."""

import subprocess
from types import SimpleNamespace

import pytest

from imbra.rsi import geolean, lean_goal

_TARGET = "theorem zero_add (n : Nat) : 0 + n = n"
_INDUCTION = "  induction n with\n  | zero => rfl\n  | succ n ih =>\n    rw [Nat.add_succ, ih]"


def test_headers_are_normalized_with_explicit_types():
    assert lean_goal.parse("theorem zero_add (n:Nat):0+n=n") == _TARGET
    assert lean_goal.parse("theorem refl (n : Nat) : n<=n") == "theorem refl (n : Nat) : n ≤ n"
    assert lean_goal.parse("theorem flip (p q:Prop): p ∧ q -> q ∧ p") == "theorem flip (p q : Prop) : p ∧ q → q ∧ p"
    mixed = "theorem mixed (n : Nat) (p : Prop) : (n = 0 ∧ p) → p"
    assert lean_goal.parse(mixed) == mixed


@pytest.mark.parametrize(
    "target",
    [
        None,
        False,
        "",
        "hello",
        _TARGET + " := by sorry",
        _TARGET + " -- hi",
        _TARGET + "\n#eval 1",
        _TARGET + "\nimport Std",
        "theorem sorry : True",
        "theorem helper.foo (n : Nat) : n=n",
        "theorem foo (n : Int) : n=n",
        "theorem a (x : Nat) (x : Prop) : x",
        "theorem a (b c d e f g h : Nat) : b = c",
        "theorem a (x : Nat) : x + y = x",
        "theorem a (x : Nat) : x",
        "theorem a (x : Nat) : x → x",
        "theorem a (p : Prop) : p + p = 2",
        "theorem a (x : Nat) : x = (x",
        "theorem a (x : Nat) : x = x)",
        "theorem a (x : Nat) : x = x = x",
        "theorem a (x : Nat) : x = x + ",
        "theorem a (n : Nat) : Nat.succn = n + 1",
        "theorem a : 10000 = 10000",
        "theorem a : " + "1+" * 37 + "1 = 1",
        "theorem a : 1--1=0",
        "theorem a : 1 /- x -/ = 1",
    ],
)
def test_reject_untrusted_and_ill_typed_goals(monkeypatch, target):
    monkeypatch.setattr(lean_goal, "_compile", lambda *_: pytest.fail("Unexpected compiler call"))
    assert lean_goal.parse(target) is None
    with pytest.raises(ValueError):
        lean_goal.check(target, "  rfl")


@pytest.mark.parametrize(
    "body",
    [
        None,
        "",
        "  ",
        "rfl",
        "  exact ?_",
        "  sorry",
        "  admit",
        "  exact sorry",
        "  exact (by sorry)",
        "  simp [sorry]",
        "  exact false.elim",
        "  native_decide",
        "  run_tac do pure ()",
        "  exact unsafeCast x",
        "  axiom foo : False",
        "  set_option maxHeartbeats 0",
        "  import Mathlib",
        "  #eval 1",
        "  rfl\ntheorem replaced : True := by trivial",
        "  rfl -- hi",
        "  rfl\n  /- altered -/",
        "  simp\r\n  sorry",
        "  induction n with\n  | zero => admit",
        "  induction n with\n  | zero => rfl\n  | succ n ih => exact ih\n#print axioms zero_add",
        "  simp\n" * 49,
        "  rw [" + "ih," * 120 + "ih]",
        "  simp" + (" +" * 90 + " x\n  simp") * 4,
    ],
)
def test_model_cannot_change_goal_or_inject_commands(monkeypatch, body):
    monkeypatch.setattr(lean_goal, "_compile", lambda *_: pytest.fail("Unexpected compiler call"))
    rejected = lean_goal.check(_TARGET, body)
    assert rejected["checks"] == {"lean": "failed"}
    assert rejected["expression"] == _TARGET and rejected["detail"] and not rejected["proof"]


def test_compile_failure_and_timeout_are_distinct(monkeypatch):
    def timeout(*args):
        raise subprocess.TimeoutExpired("lean", 1)

    monkeypatch.setattr(lean_goal, "_compile", timeout)
    assert lean_goal.check(_TARGET, _INDUCTION)["checks"] == {"lean": "unavailable"}


@pytest.mark.parametrize(
    "output",
    [
        "'zero_add' depends on axioms: [sorryAx]",
        "'zero_add' depends on axioms: [propext, extra]",
        "'another' does not depend on any axioms",
        "'zero_add' does not depend on any axioms\nunexpected",
        "Goal.lean:5:1: error: /private/somewhere",
    ],
)
def test_strict_axiom_audit_and_private_diagnostics(monkeypatch, tmp_path, output):
    monkeypatch.setattr(geolean, "_compiler", lambda: tmp_path / "lean")
    monkeypatch.setattr(geolean, "_run", lambda *_: f"Lean (version {geolean.VERSION}, test)")
    monkeypatch.setattr(
        lean_goal.subprocess,
        "run",
        lambda *args, **kwargs: SimpleNamespace(stdout=output, stderr="", returncode=int("error" in output)),
    )
    record = lean_goal.check(_TARGET, _INDUCTION)
    assert record["checks"] == {"lean": "failed"} and "/private" not in record["detail"]


@pytest.fixture
def compiler():
    try:
        return geolean._compiler()
    except ValueError:
        pytest.skip("Needs Lean 4.24")


@pytest.mark.parametrize(
    "target,body",
    [
        ("theorem small_sum : 2 + 3 = 5", "  decide +kernel"),
        (_TARGET, _INDUCTION),
        (_TARGET, "  induction n with\n  | zero => rfl\n  | succ n ih => exact congrArg Nat.succ ih"),
        (_TARGET, "  induction n with\n  | zero => rfl\n  | succ n ih => simp [ih]"),
        (
            "theorem distrib (x y n : Nat) : (x + y) * n = x * n + y * n",
            "  induction n with\n  | zero => simp\n  | succ n ih =>\n    rw [Nat.mul_succ, Nat.mul_succ, Nat.mul_succ, ih]\n    omega",
        ),
        (
            "theorem double_plus (n : Nat) : n + n = 2 * n",
            "  induction n with\n  | zero => rfl\n  | succ n ih => rw [Nat.mul_succ, ← ih, Nat.add_succ, Nat.succ_add]",
        ),
        ("theorem swap (p q : Prop) : p ∧ q → q ∧ p", "  intro h\n  exact ⟨h.2, h.1⟩"),
        ("theorem projection (p q : Prop) : p ∧ q → q ∧ p", "  intro h\n  constructor\n  · exact h.2\n  · exact h.1"),
    ],
)
def test_live_lean_checks_exact_multiline_body(compiler, target, body):
    record = lean_goal.check(target, body)
    assert record["checks"] == {"lean": "passed"}, record["detail"]
    assert f"{target} := by\n{body}\n#print axioms {target.split()[1]}\n" in record["proof"]


def test_live_failed_proposal_does_not_change_target(compiler):
    miss = lean_goal.check(_TARGET, "  rfl")
    assert miss["checks"] == {"lean": "failed"}
    assert "rfl" in miss["detail"] and "⊢ 0 + n = n" in miss["detail"]
    assert lean_goal.check(_TARGET, _INDUCTION)["expression"] == miss["expression"]
    false_target = "theorem mismatch (n : Nat) : n + 1 = n"
    assert lean_goal.check(false_target, "  omega")["checks"] == {"lean": "failed"}


def test_live_standard_declaration_name_is_scoped(compiler):
    target = "theorem flip (p q : Prop) : p ∧ q → q ∧ p"
    body = "  intro h\n  exact ⟨h.2, h.1⟩"
    report = lean_goal.check(target, body)
    assert report["checks"] == {"lean": "passed"}, report["detail"]
    assert report["expression"] == target
    assert f"{target} := by\n{body}\n#print axioms ImbraGoal.flip" in report["proof"]
