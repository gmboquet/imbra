"""Bounded SI comparisons and polynomial theorems over the rationals.

The verifier translates its own syntax tree to both backends. User strings never
become source identifiers, proof tactics or embedded source fragments.
"""

from __future__ import annotations

import re
from fractions import Fraction
from itertools import product
from math import comb

from . import claims

_COMMANDS = {"units": "units", "dimensions": "dimensions", "prove": "identity", "derivative": "derivative"}
KINDS = frozenset(_COMMANDS.values())
_TOKEN = re.compile(r"[0-9]+(?:\.[0-9]+)?|\.[0-9]+|[A-Za-z]+|[()+*/=^-]|[ \t]+")
_SIGNS = str.maketrans({"×": "*", "·": "*", "÷": "/", "−": "-", "μ": "u", "µ": "u", "Ω": "ohm"})
_PRIORITY = {"+": 1, "-": 1, "*": 2, "/": 2, "^": 4}
_VARIABLES = "xyz"
_SI = ("kg", "m", "s", "A", "K", "mol", "cd")
_ZERO = (0,) * len(_SI)
_UNITS = {unit: tuple(int(i == j) for i in range(len(_SI))) for j, unit in enumerate(_SI)}
_UNITS.update(
    {
        "rad": _ZERO,
        "Hz": (0, 0, -1, 0, 0, 0, 0),
        "N": (1, 1, -2, 0, 0, 0, 0),
        "Pa": (1, -1, -2, 0, 0, 0, 0),
        "J": (1, 2, -2, 0, 0, 0, 0),
        "W": (1, 2, -3, 0, 0, 0, 0),
        "C": (0, 0, 1, 1, 0, 0, 0),
        "V": (1, 2, -3, -1, 0, 0, 0),
        "ohm": (1, 2, -3, -2, 0, 0, 0),
        "F": (-1, -2, 4, 2, 0, 0, 0),
        "T": (1, 0, -2, -1, 0, 0, 0),
        "L": (0, 3, 0, 0, 0, 0, 0),
    }
)
_SCALE = {"L": Fraction(1, 1000)}
for _base, _prefixes in {
    "m": {"km": 1000, "cm": "1/100", "mm": "1/1000", "um": "1/1000000", "nm": "1/1000000000"},
    "kg": {"g": "1/1000", "mg": "1/1000000", "ug": "1/1000000000"},
    "s": {"ms": "1/1000", "us": "1/1000000", "ns": "1/1000000000", "min": 60, "h": 3600, "day": 86400},
    "L": {"mL": "1/1000"},
    "Pa": {"kPa": 1000, "MPa": 1000000, "bar": 100000, "atm": 101325},
    "N": {"kN": 1000},
    "J": {"kJ": 1000, "MJ": 1000000, "Wh": 3600, "kWh": 3600000},
    "W": {"kW": 1000, "MW": 1000000},
    "Hz": {"kHz": 1000, "MHz": 1000000},
    "V": {"mV": "1/1000", "kV": 1000},
    "A": {"mA": "1/1000"},
}.items():
    for _symbol, _factor in _prefixes.items():
        _UNITS[_symbol] = _UNITS[_base]
        _SCALE[_symbol] = Fraction(_factor) * _SCALE.get(_base, 1)


def parse(text: str) -> dict | None:
    command, _, body = text.strip().partition(" ")
    if not command.startswith("/") or command[1:].lower() not in _COMMANDS:
        return None
    return dict(kind=_COMMANDS[command[1:].lower()], expression=body.strip())


def _bounded(n):
    if max(n.numerator.bit_length(), n.denominator.bit_length()) > 128:
        raise ValueError("This calculation exceeds the 128-bit coefficient limit.")
    return n


class _Parser:
    """Fixed operators, exact decimals, symbol allowlists and bounded integer powers."""

    def __init__(self, text, units):
        if not isinstance(text, str) or not 1 <= len(text) <= 384:
            raise ValueError("Supply one equation of up to 384 characters.")
        self.units = units
        self.symbols = set()
        self.tokens = []
        text = text.translate(_SIGNS)
        i = 0
        while i < len(text):
            m = _TOKEN.match(text, i)
            if m is None:
                raise ValueError("Unsupported character in the equation.")
            i = m.end()
            token = m.group()
            if token.isspace():
                continue
            if token.isalpha():
                if token not in (_UNITS if units else set(_VARIABLES)):
                    raise ValueError("Unknown unit symbol." if units else "Use x, y or z with explicit multiplication.")
                self.symbols.add(token)
            self.tokens.append(token)
        if len(self.tokens) > 72:
            raise ValueError("Supply at most 72 equation tokens.")
        self.i = 0

    def peek(self):
        return self.tokens[self.i] if self.i < len(self.tokens) else ""

    def take(self):
        token = self.peek()
        self.i += 1
        return token

    def term(self, minimum=1, depth=0):
        if depth > 12:
            raise ValueError("Too many nested operations.")
        token = self.take()
        if token == "(":
            left = self.term(1, depth + 1)
            if self.take() != ")":
                raise ValueError("Unbalanced parentheses.")
        elif token in ("-", "+"):
            left = self.term(3, depth + 1)
            if token == "-":
                left = ("*", Fraction(-1), left)
        elif token in self.symbols:
            left = token
        elif token and (token[0].isdigit() or token[0] == "."):
            left = _bounded(Fraction(token))
            if self.units and self.peek() in self.symbols:
                if self.i >= 2 and self.tokens[self.i - 2] == "/":
                    raise ValueError("Use parentheses to distinguish (1 / 2) * m from 1 / (2 m).")
                # A scalar and adjacent unit form a quantity.
                left = ("*", left, self.term(4, depth + 1))
        else:
            raise ValueError("Expected a number, symbol or parenthesized term.")
        while _PRIORITY.get(self.peek(), 0) >= minimum:
            op = self.take()
            if op == "^":
                sign = 1
                if self.units and self.peek() == "-":
                    self.take()
                    sign = -1
                power = self.take()
                if not re.fullmatch(r"[0-6]", power) or self.peek() == "^":
                    raise ValueError("Use a single integer exponent from 0 to 6, or a negative unit power down to −6.")
                left = ("^", left, sign * int(power))
            else:
                right = self.term(_PRIORITY[op] + 1, depth + 1)
                if not self.units and op == "/" and (not isinstance(right, Fraction) or not right):
                    raise ValueError("Only division by nonzero numeric constants is supported in polynomials.")
                left = (op, left, right)
        return left

    def equation(self):
        left = self.term()
        if self.take() != "=":
            raise ValueError("Compare two sides with =. Use * for multiplication.")
        right = self.term()
        if self.peek() or not self.symbols:
            raise ValueError("Use one complete equation containing a recognized symbol.")
        return left, right


class _DimensionError(ValueError):
    pass


def _quantity(node):
    if isinstance(node, str):
        return _UNITS[node], _SCALE.get(node, Fraction(1))
    if isinstance(node, Fraction):
        return _ZERO, node
    op, a, b = node
    da, va = _quantity(a)
    if op == "^":
        if not va and b <= 0:
            raise ValueError("Zero to a nonpositive power is unsupported.")
        dimensions = tuple(d * b for d in da)
        if any(abs(n) > 48 for n in dimensions):
            raise ValueError("Unit exponent limit exceeded.")
        return dimensions, _bounded(va**b)
    db, vb = _quantity(b)
    if op in ("+", "-"):
        if da != db:
            raise _DimensionError("Addition and subtraction require identical physical dimensions.")
        return da, _bounded(va + vb if op == "+" else va - vb)
    if op == "/" and not vb:
        raise ValueError("Division by zero is undefined.")
    sign = 1 if op == "*" else -1
    return tuple(d + sign * e for d, e in zip(da, db)), _bounded(va * vb if op == "*" else va / vb)


def _display(dims):
    return "*".join(u if d == 1 else f"{u}^{d}" for u, d in zip(_SI, dims) if d) or "1"


def _fact(label, value):
    return {"label": label, "value": str(value)}


def _theorem(proposition, tactic):
    return f"import Std\n\ntheorem arithmeticClaim {proposition} := by\n  {tactic}\n#print axioms arithmeticClaim\n"


def _literal(q):
    return f"(({q.numerator} : Rat) / {q.denominator})" if q.denominator != 1 else f"({q.numerator} : Rat)"


def _lean_term(node, names, guards):
    if isinstance(node, str):
        return names[node]
    if isinstance(node, Fraction):
        return _literal(node)
    op, a, b = node
    left = _lean_term(a, names, guards)
    if op == "^":
        powered = f"({left} ^ {abs(b)})"
        if b < 0:
            guards.append(f"({left} ≠ 0)")
            return f"(1 / {powered})"
        return powered
    right = _lean_term(b, names, guards)
    if op == "/":
        guards.append(f"({right} ≠ 0)")
    return f"({left} {op} {right})"


def _sci_term(node):
    if isinstance(node, str):
        node = _SCALE.get(node, Fraction(1))
    if isinstance(node, Fraction):
        return f"({node.numerator} / {node.denominator})"
    op, a, b = node
    left = _sci_term(a)
    if op == "^":
        powered = f"({left} ^ {abs(b)})"
        return f"(1 / {powered})" if b < 0 else powered
    return f"({left} {op} {_sci_term(b)})"


def _lean_dimension(node, guards):
    if isinstance(node, (str, Fraction)):
        dims = _UNITS[node] if isinstance(node, str) else _ZERO
        return f"({list(dims)} : List Int)"
    op, a, b = node
    left = _lean_dimension(a, guards)
    if op == "^":
        return f"(List.map (fun x => x * ({b})) {left})"
    right = _lean_dimension(b, guards)
    if op in ("+", "-"):
        guards.append(f"({left} = {right})")
        return left
    sign = "+" if op == "*" else "-"
    return f"(List.zipWith (· {sign} ·) {left} {right})"


def _units(kind, left, right):
    dimensions = kind == "dimensions"
    result = dict(
        assumptions=["SI base order is kg, m, s, A, K, mol, cd. Unit factors are exact. C means coulomb."],
        facts=[],
        checks={"consistent": "failed"},
    )
    try:
        da, va = _quantity(left)
        db, vb = _quantity(right)
    except _DimensionError as exc:
        return dict(result, detail=str(exc))
    result["facts"] = [_fact("Left SI dimensions", _display(da)), _fact("Right SI dimensions", _display(db))]
    checks = result["checks"]
    parts = []
    dim_a, dim_b = (_lean_dimension(node, parts) for node in (left, right))
    parts.append(f"({dim_a} = {dim_b})" if da == db else f"¬ ({dim_a} = {dim_b})")
    checks["consistent"] = "passed" if da == db else "failed"
    equal = da == db and (dimensions or va == vb)
    if da != db:
        detail = "These quantities have different physical dimensions."
    elif dimensions:
        detail = "The SI dimensions agree. This comparison ignores scale, physical meaning and empirical validity."
    else:
        result["facts"].extend([_fact("Left SI magnitude", va), _fact("Right SI magnitude", vb)])
        names = {s: _literal(_SCALE.get(s, Fraction(1))) for s in _UNITS}
        a, b = (_lean_term(node, names, parts) for node in (left, right))
        parts.append(f"({a} = {b})" if equal else f"¬ ({a} = {b})")
        program = (
            f'language "1.0";\nmodule imbra.units version "1";\nlet result = {_sci_term(left)} == {_sci_term(right)};\n'
        )
        result.update(claims.replay(program, equal, checks, result["assumptions"]))
        detail = (
            "The SI dimensions and magnitudes agree."
            if equal
            else "The SI dimensions agree but the exact SI magnitudes differ."
        )
    proof = _theorem(": " + " ∧ ".join(parts), "decide +kernel")
    checks["lean"] = claims._lean(proof)
    if not equal and checks["lean"] == "passed":
        checks["lean"] = "failed"
        detail += " Lean confirmed the mismatch."
    elif not equal and "failed" not in checks.values():
        checks["consistent"] = "failed"
    elif equal and any(v != "passed" for v in checks.values()):
        detail += " Independent verification is incomplete."
    result["assumptions"].append(
        "The parser maps symbols to SI before proof. Agreement does not establish a physical law."
    )
    return dict(result, proof=proof, detail=detail)


# Sparse polynomial coefficients keyed by powers of x, y, z. The polynomial
# normalizer provides a separate check and concrete witnesses for refutations.
_CONSTANT = (0, 0, 0)


def _add_term(poly, key, c):
    if sum(key) > 6:
        raise ValueError("The maximum total degree is six.")
    value = _bounded(poly.get(key, 0) + c)
    if value:
        poly[key] = value
    else:
        poly.pop(key, None)
    if len(poly) > 32:
        raise ValueError("Use a polynomial with at most 32 terms.")


def _mul(p, q):
    result = {}
    for a, x in p.items():
        for b, y in q.items():
            _add_term(result, tuple(i + j for i, j in zip(a, b)), x * y)
    return result


def _poly(node):
    if isinstance(node, str):
        return {tuple(int(c == node) for c in _VARIABLES): Fraction(1)}
    if isinstance(node, Fraction):
        return {_CONSTANT: node} if node else {}
    op, a, b = node
    p = _poly(a)
    if op == "^":
        if not b and not p:
            raise ValueError("Zero to the power zero is unsupported.")
        result = {_CONSTANT: Fraction(1)}
        for _ in range(b):
            result = _mul(result, p)
        return result
    if op == "/":
        return {k: _bounded(v / b) for k, v in p.items()}
    q = _poly(b)
    if op == "*":
        return _mul(p, q)
    for key, value in q.items():
        _add_term(p, key, value if op == "+" else -value)
    return p


def _increment(p):
    """Return D and R in P(x+h)=P(x)+h D(x)+h^2 R(x,h) by the binomial expansion."""
    slope, rest = {}, {}
    for (x, y, z), v in p.items():
        if x:
            _add_term(slope, (x - 1, y, z), v * x)
        for i in range(2, x + 1):
            _add_term(rest, (x - i, y, z, i - 2), v * comb(x, i))
    return slope, rest


def _render(poly, names):
    terms = []
    for key, value in sorted(poly.items()):
        factors = [_literal(value)]
        for var, power in zip("xyzh", key):
            if power:
                factors.append(f"({names[var]} ^ {power})")
        terms.append("(" + " * ".join(factors) + ")")
    return "(" + " + ".join(terms) + ")" if terms else "(0 : Rat)"


def _witness(p, q, symbols):
    def at(poly, point):
        return sum(
            v * point.get("x", 0) ** x * point.get("y", 0) ** y * point.get("z", 0) ** z
            for (x, y, z), v in poly.items()
        )

    # Distinct polynomials of degree <= 6 cannot agree on the entire grid.
    for values in product(range(7), repeat=len(symbols)):
        point = dict(zip(symbols, values))
        if at(p, point) != at(q, point):
            return point
    raise ValueError("Could not isolate a counterexample.")


def _algebra(kind, left, right, symbols):
    derivative = kind == "derivative"
    if derivative and "x" not in symbols:
        raise ValueError("Use x as the differentiation variable.")
    p, q = _poly(left), _poly(right)
    names = {k: k for k in _VARIABLES + "h"}
    args = " ".join(sorted(symbols))
    a, b = (_lean_term(node, names, []) for node in (left, right))
    facts = [_fact("Variables", args)]
    assumptions = ["Rational polynomial arithmetic with exact coefficients and nonzero constant divisors."]
    if derivative:
        p, remainder = _increment(p)
        shifted = _lean_term(left, dict(names, x="(x+h)"), [])
        slope = b if p == q else _render(p, names)
        claim = f"({shifted} = {a} + h * {slope} + h^2 * {_render(remainder, names)})"
        args += " h"
        assumptions.append(
            "Formal derivative in x with other variables fixed. The h coefficient is checked via a polynomial remainder."
        )
    else:
        claim = f"({a} = {b})"

    truth = p == q
    checks = {"consistent": "passed" if truth else "failed"}
    if truth:
        topic = "formal derivative in x" if derivative else "polynomial identity"
        detail = f"The coefficients agree for the {topic}."
        proof = _theorem(f"({args} : Rat) : {claim}", "grind")
    else:
        point = _witness(p, q, sorted(symbols))
        concrete = {k: _literal(v) for k, v in point.items()}
        lhs = _render(p, concrete) if derivative else _lean_term(left, concrete, [])
        rhs = _lean_term(right, concrete, [])
        mismatch = f"¬ ({lhs} = {rhs})"
        if derivative:
            args = " ".join(k for k in args.split() if re.search(rf"\b{k}\b", claim))
            proof = _theorem(f"({args} : Rat) : {claim} ∧ {mismatch}", "constructor\n  · grind\n  · decide +kernel")
        else:
            proof = _theorem(f": {mismatch}", "decide +kernel")
        witness = ", ".join(f"{k} = {v}" for k, v in point.items())
        facts.append(_fact("Counterexample", witness))
        detail = f"The proposed equality fails at {witness}."
    lean = claims._lean(proof)
    if lean == "passed":
        detail += " Lean checked the symbolic theorem." if truth else " Lean confirmed the counterexample."
        checks["lean"] = "passed" if truth else "failed"
    else:
        checks["lean"] = lean
        detail += " The formal check did not complete successfully."
    return dict(detail=detail, checks=checks, proof=proof, assumptions=assumptions, facts=facts)


def check(c: dict) -> dict:
    """Compare one unit equation, dimensional constraint, polynomial identity or derivative."""
    if (
        not isinstance(c, dict)
        or set(c) != {"kind", "expression"}
        or not isinstance(c["kind"], str)
        or c["kind"] not in KINDS
    ):
        raise ValueError("Specify exactly one supported kind and expression.")
    kind = c["kind"]
    parser = _Parser(c["expression"], kind in {"units", "dimensions"})
    left, right = parser.equation()
    if parser.units:
        result = _units(kind, left, right)
    else:
        result = _algebra(kind, left, right, parser.symbols)
    expression = c["expression"]
    if kind in ("derivative", "dimensions"):
        a, b = map(str.strip, expression.split("="))
        expression = f"d/dx ({a}) = {b}" if kind == "derivative" else f"dim({a}) = dim({b})"
    return dict(expression=expression, **result)
