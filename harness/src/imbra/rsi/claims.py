"""Bounded, exact arithmetic checks for individual claims in a conversation.

Both backends receive expressions generated from a small grammar. Neither
receives model source code. The kernel checks a proposition or its negation,
including nonzero divisors. Only a proof of the original proposition passes.
"""

from __future__ import annotations

import hashlib
import operator
import re
import tempfile
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

from . import checkers, geolean

NO_REPLAY = "Optional SciCert replay was not run because SciCert is not installed."

_TOKEN = re.compile(r"[0-9]+(?:\.[0-9]+)?|\.[0-9]+|<=|>=|[()+*/=<>-]|[ \t]+")
_SIGNS = str.maketrans({"×": "*", "÷": "/", "−": "-", "≤": "<=", "≥": ">="})
_ORDER = {"+": 1, "-": 1, "*": 2, "/": 2}
_CALC = {"+": operator.add, "-": operator.sub, "*": operator.mul, "/": operator.truediv}
_COMPARE = {"=": operator.eq, "<": operator.lt, "<=": operator.le, ">": operator.gt, ">=": operator.ge}
_AXIOMS = {
    "'arithmeticClaim' does not depend on any axioms",
    "'arithmeticClaim' depends on axioms: [propext]",
    "'arithmeticClaim' depends on axioms: [propext, Classical.choice, Quot.sound]",
}


@dataclass(frozen=True)
class _Term:
    value: Fraction
    sci: str
    lean: str

    def __post_init__(self):
        if max(self.value.numerator.bit_length(), self.value.denominator.bit_length()) > 192:
            raise ValueError("This number exceeds the arithmetic checker's limit.")


def _literal(token: str) -> _Term:
    # Digit strings only. Re-emit canonical integers even for decimal literals.
    n = Fraction(token)
    a, b = n.numerator, n.denominator
    lean = f"({a} : Rat)" if b == 1 else f"(({a} : Rat) / {b})"
    return _Term(n, f"({a} / {b})", lean)


class _Parser:
    def __init__(self, text: str):
        if not isinstance(text, str) or len(text) > 384:
            raise ValueError("Use one short arithmetic expression.")
        source = text.translate(_SIGNS)
        self.tokens: list[str] = []
        self.guards: list[str] = []
        pos = 0
        while pos < len(source):
            found = _TOKEN.match(source, pos)
            if not found:
                raise ValueError("Only exact arithmetic with numbers and parentheses is supported.")
            if not found.group().isspace():
                self.tokens.append(found.group())
            if len(self.tokens) > 72:
                raise ValueError("Use a shorter arithmetic expression.")
            pos = found.end()
        self.pos = 0

    def peek(self) -> str:
        return self.tokens[self.pos] if self.pos < len(self.tokens) else ""

    def take(self) -> str:
        token = self.peek()
        self.pos += 1
        return token

    def term(self, minimum=1, depth=0) -> _Term:
        if depth > 12:
            raise ValueError("Too many nested operations.")
        token = self.take()
        if token == "(":
            left = self.term(1, depth + 1)
            if self.take() != ")":
                raise ValueError("Check the parentheses.")
        elif token in ("-", "+"):
            left = self.term(3, depth + 1)
            if token == "-":
                left = _Term(-left.value, f"(-{left.sci})", f"(-{left.lean})")
        elif token and (token[0].isdigit() or token[0] == "."):
            left = _literal(token)
        else:
            raise ValueError("Expected a number or a parenthesized expression.")
        while _ORDER.get(self.peek(), 0) >= minimum:
            op = self.take()
            right = self.term(_ORDER[op] + 1, depth + 1)
            if op == "/":
                if not right.value:
                    raise ValueError("Division by zero is undefined.")
                self.guards.append(f"({right.lean} ≠ 0)")
            left = _Term(
                _CALC[op](left.value, right.value),
                f"({left.sci} {op} {right.sci})",
                f"({left.lean} {op} {right.lean})",
            )
        return left

    def comparison(self) -> tuple[_Term, str, _Term]:
        left = self.term()
        relation = self.take()
        if relation not in _COMPARE:
            raise ValueError("Compare two expressions with =, <, >, ≤ or ≥.")
        right = self.term()
        if self.peek():
            raise ValueError("Supply one complete comparison per claim.")
        return left, relation, right


def solve(expression: str) -> str | None:
    """Construct a candidate equation from a standalone arithmetic expression."""
    try:
        parser = _Parser(expression)
        result = parser.term()
        if parser.peek() or not any(token in _CALC for token in parser.tokens):
            return None
        answer = f"{expression.strip()} = {result.value}"
        _Parser(answer).comparison()
        return answer
    except ValueError:
        return None


def _scicert(program: str, truth: bool) -> tuple[str, dict]:
    try:
        if not checkers.scicert_available():
            return "unavailable", {}
        from scicert.language.v1 import compiler

        raw = program.encode("ascii")
        compiled = compiler.compile_source(raw)
        receipt = compiler.run_compiled(raw, compiled, inputs={})
        if (
            receipt["outcome"] == "SUCCESS"
            and receipt["value"]["kind"] == "bool"
            and receipt["value"]["value"] is truth
            and receipt["source_sha256"] == "sha256:" + hashlib.sha256(raw).hexdigest()
            and receipt == compiler.replay_source(raw, receipt, inputs={})
        ):
            return ("passed" if truth else "failed"), receipt
    except (ImportError, AttributeError, ValueError, TypeError, KeyError, RuntimeError, OSError, ArithmeticError):
        pass
    return "failed", {}


def replay(program: str, truth: bool, checks: dict, assumptions: list) -> dict:
    """Attach only applicable checks. Never emit a receipt or certificate program for a skipped replay."""
    status, receipt = _scicert(program, truth)
    if status == "unavailable":
        assumptions.append(NO_REPLAY)
        return {"program": "", "receipt": {}}
    checks["scicert"] = status
    return {"program": program, "receipt": receipt}


def arithmetic(expression: str) -> dict:
    """Use the optional replay when available, while keeping the low-level check() status API."""
    report = check(expression)
    if report["scicert"] in ("unavailable", "unsupported"):
        del report["scicert"]
    return report


def arithmetic_axes(report: dict) -> dict:
    return {axis: report[axis] for axis in ("scicert", "lean", "consistent") if axis in report}


def _lean(proof: str) -> str:
    try:
        compiler = geolean._compiler()
        with tempfile.TemporaryDirectory(prefix="imbra-claim-") as directory:
            root = Path(directory).resolve()
            version = geolean._run(compiler, root, "--version")
            if not re.fullmatch(r"Lean \(version " + re.escape(geolean.VERSION) + r", [^()\n]+\)", version):
                return "unavailable"
            (root / "Claim.lean").write_text(proof, encoding="utf-8")
            try:
                output = geolean._run(compiler, root, "-j1", "-M=1024", "-T=1000000", "Claim.lean")
            except ValueError:
                return "failed"
            return "passed" if output in _AXIOMS else "failed"
    except (ValueError, OSError):
        return "unavailable"


def check(expression: str) -> dict:
    """Check an isolated comparison. Status fields apply only to this claim."""
    evidence = dict(
        expression=expression if isinstance(expression, str) else "",
        scicert="unsupported",
        lean="unsupported",
        detail="",
        proof="",
        program="",
        receipt={},
    )
    try:
        parser = _Parser(expression)
        left, op, right = parser.comparison()
    except ValueError as exc:
        evidence["detail"] = str(exc)
        return evidence
    truth = _COMPARE[op](left.value, right.value)
    relation = "==" if op == "=" else op
    program = (
        f'language "1.0";\nmodule imbra.arithmetic version "1";\nlet result = {left.sci} {relation} {right.sci};\n'
    )
    relation = {"<=": "≤", ">=": "≥"}.get(op, op)
    proposition = f"({left.lean} {relation} {right.lean})"
    guarded = " ∧ ".join([*parser.guards, proposition if truth else "¬ " + proposition])
    proof = f"import Std\n\ntheorem arithmeticClaim : {guarded} := by decide +kernel\n#print axioms arithmeticClaim\n"
    checks, assumptions = {}, []
    evidence.update(replay(program, truth, checks, assumptions))
    sci = checks.get("scicert", "unavailable")
    lean = _lean(proof)
    if not truth:
        detail = f"The left side is {left.value} and the right side is {right.value}. The comparison is false."
        if lean == "passed":
            detail += " Lean proved its negation."
            lean = "failed"
        elif lean == sci == "unavailable":
            evidence["consistent"] = "failed"
    elif sci == lean == "passed":
        detail = "SciCert replayed the exact comparison and Lean proved it."
    elif sci == "failed":
        detail = "SciCert could not reproduce the exact comparison. Check its installation and replay API."
    elif lean == "passed":
        detail = "Lean proved the exact comparison."
    elif lean == "unavailable":
        detail = "The exact calculation agrees. A Lean proof could not be checked here."
    else:
        detail = "The comparison did not pass every verification check."
    if assumptions:
        evidence["assumptions"] = assumptions
    evidence.update(scicert=sci, lean=lean, detail=detail, proof=proof)
    return evidence
