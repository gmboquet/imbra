"""Typed theorem headers and a restricted tactic language for model-written Lean proofs."""

from __future__ import annotations

import os
import re
import subprocess
import tempfile
from pathlib import Path

from . import geolean

# Nat.succ is the sole qualified symbol in the target. Reject declaration attributes and proof syntax.
_HEADER = re.compile(r"theorem +([a-zA-Z][a-zA-Z0-9_]{0,47}) *(.*)")
_BINDER = re.compile(r"\( *([a-zA-Z](?: +[a-zA-Z])*) *: *(Nat|Prop) *\) *")
_TERM = re.compile(r"Nat\.succ\b|True\b|False\b|[a-zA-Z]|[0-9]+|[()+*<>=≤≥≠→↔∧∨¬-]| +")
_PRIORITY = {"→": 1, "↔": 2, "∨": 3, "∧": 4, "=": 5, "≠": 5, "<": 5, "≤": 5, ">": 5, "≥": 5, "+": 6, "-": 6, "*": 7}
_RESERVED = set(
    "theorem def import open namespace end where by sorry admit axiom unsafe opaque run_tac native_decide partial instance example set_option private syntax".split()
)


def _tokens(text, pattern):
    tokens = []
    i = 0
    while i < len(text):
        part = pattern.match(text, i)
        if not part:
            raise ValueError("A symbol is outside the supported Lean grammar.")
        i = part.end()
        value = part.group()
        if value.isspace():
            continue
        if value.isdigit() and not re.fullmatch(r"0|[1-9][0-9]{0,3}", value):
            raise ValueError("Use natural numbers between 0 and 9999.")
        tokens.append(value)
    return tokens


def _proposition(text, binders):
    # Preserve parentheses and insert spaces between all tokens. Every operand
    # must have its declared type before Lean sees the fixed statement.
    text = text.replace("<->", "↔").replace("->", "→").replace("<=", "≤").replace(">=", "≥")
    tokens = _tokens(text, _TERM)
    if not 1 <= len(tokens) <= 72:
        raise ValueError("Use one proposition of at most 72 tokens.")
    i = 0

    def expr(minimum=1):
        nonlocal i
        sym = tokens[i]
        i += 1
        if sym == "(":
            typ = expr()
            if tokens[i] != ")":
                raise ValueError("Unbalanced parentheses.")
            i += 1
        elif sym == "¬":
            if expr(5) != "Prop":
                raise ValueError("Negation needs a proposition.")
            typ = "Prop"
        elif sym == "Nat.succ":
            if expr(8) != "Nat":
                raise ValueError("Nat.succ needs a natural number.")
            typ = "Nat"
        elif sym in binders:
            typ = binders[sym]
        elif sym in ("True", "False"):
            typ = "Prop"
        elif sym.isdigit():
            typ = "Nat"
        else:
            raise ValueError("Unknown operand.")
        while i < len(tokens) and _PRIORITY.get(tokens[i], 0) >= minimum:
            op = tokens[i]
            i += 1
            right = expr(_PRIORITY[op] + int(op != "→"))
            expected = "Nat" if _PRIORITY[op] >= 5 else "Prop"
            if typ != expected or right != expected:
                raise ValueError("Incompatible operand types.")
            typ = "Nat" if _PRIORITY[op] > 5 else "Prop"
        return typ

    if expr() != "Prop" or i != len(tokens):
        raise ValueError("Expected a single complete proposition.")
    return " ".join(tokens).replace("( ", "(").replace(" )", ")")


def parse(text: str) -> str | None:
    """Recognize a single named statement, never a tactic or a supplied declaration body."""
    if not isinstance(text, str) or len(text) > 512 or "--" in text or not text.isprintable():
        return None
    match = _HEADER.fullmatch(text.strip())
    if not match or match[1] in _RESERVED:
        return None
    name, rest = match.groups()
    binders = {}
    header = f"theorem {name}"
    while group := _BINDER.match(rest):
        names, typ = group.groups()
        for key in names.split():
            if key in binders or key == name or len(binders) >= 6:
                return None
            binders[key] = typ
        header += f" ({' '.join(names.split())} : {typ})"
        rest = rest[group.end() :]
    if not rest.startswith(":"):
        return None
    try:
        return header + " : " + _proposition(rest[1:], binders)
    except (ValueError, IndexError):
        return None


# The model may compose tactics, subgoals and witnesses. Command tokens,
# attributes, imports, holes, arbitrary names and code execution are absent.
_TACTICS = frozenset(
    """
    rfl simp simpa simp_all rw exact apply intro intros cases induction constructor
    left right assumption trivial contradiction omega decide grind change show
    revert specialize have suffices by_cases obtain rcases split calc symm trans
""".split()
)
_TERMS = frozenset(
    """
    fun by at only with using from in zero succ ih this true false True False Nat inl inr
    id congrArg congrFun congr And.intro And.left And.right Or.inl Or.inr
    Or.elim False.elim True.intro Iff.intro Eq.refl Eq.symm Eq.trans
    Nat.zero Nat.succ Nat.succ_eq_add_one Nat.succ_inj Nat.succ.inj
    Nat.succ_add Nat.add_succ Nat.zero_add Nat.add_zero Nat.add_comm Nat.add_assoc Nat.add_left_comm
    Nat.mul_succ Nat.succ_mul Nat.mul_zero Nat.zero_mul Nat.one_mul Nat.mul_one
    Nat.mul_assoc Nat.mul_comm Nat.mul_add Nat.add_mul Nat.mul_left_comm
    Nat.sub_zero Nat.sub_self Nat.sub_add_cancel Nat.add_sub_cancel Nat.sub_add_eq
    Nat.le_refl Nat.le_trans Nat.lt_trans Nat.zero_le Nat.le_succ Nat.lt_succ_self
    Nat.le_of_lt Nat.succ_le_succ Nat.succ_lt_succ Nat.add_le_add Nat.add_le_add_left
    Nat.add_le_add_right Nat.le_add_right Nat.le_add_left Nat.succ_pos Nat.succ_ne_zero
    Nat.lt_of_succ_le Nat.lt_succ_of_le Nat.le_of_succ_le_succ Nat.lt_of_lt_of_le
""".split()
)
_NAMES = _TACTICS | _TERMS | {"case"}
_LOCAL = re.compile(r"(?:[a-zA-Z]|[hi][a-z]?[a-z]?)[0-9₀-₉]?'?(?:\.(?:1|2|left|right|symm|trans)){0,3}")
_PROOF = re.compile(
    r"[A-Za-z][A-Za-z0-9_₀-₉']*(?:\.[A-Za-z0-9_]+)*|[0-9]+|<;>|=>|:=|->|<=|>=|"
    r"[()\[\]⟨⟩,|←·+*<>=≤≥≠→↔∧∨¬:-]| +"
)
_BRANCH = re.compile(r"(?:\||case) +(?:zero|succ|intro|inl|inr|left|right)(?: +[a-zA-Z][a-z₀-₉0-9']{0,3})* *(?:=>.*)?")


def _validate(body):
    if not isinstance(body, str) or not 1 <= len(body) <= 2400 or "--" in body or len(body.split("\n")) > 48:
        raise ValueError("Use a proof of up to 48 lines without comments.")
    total = 0
    for number, line in enumerate(body.split("\n"), 1):
        if not line.strip(" "):
            continue
        if not line.startswith("  ") or len(line) > 256:
            raise ValueError(f"Indent line {number} by at least two spaces and use at most 256 characters.")
        text = line.strip(" ")
        tokens = _tokens(text, _PROOF)
        total += len(tokens)
        if tokens[0] in ("|", "case"):
            if not _BRANCH.fullmatch(text):
                raise ValueError(f"Unsupported constructor branch on line {number}.")
        elif tokens[0] not in ("·", "<;>") and tokens[0] not in _TACTICS:
            raise ValueError(f"Start line {number} with a supported tactic or branch.")
        for i, word in enumerate(tokens):
            if word == "kernel" and tokens[max(i - 2, 0) : i] == ["decide", "+"]:
                continue
            if word[0].isalpha() and word not in _NAMES and not _LOCAL.fullmatch(word):
                raise ValueError(f"Unsupported Lean name on line {number}: {word[:48]}.")
    if not 1 <= total <= 320:
        raise ValueError("Use 1 to 320 proof tokens.")


def _diagnostic(output):
    # Only relay a concise error and the outstanding goal, never compiler paths.
    match = re.search(r"^Goal\.lean:[0-9]+:[0-9]+: error[^:]*: ([^\n]+)", output, re.M)
    goal = re.search(r"^⊢ [^\n]+", output, re.M)
    detail = match[1] if match else "Lean could not confirm the proof."
    if goal:
        detail = detail.partition(" failed:")[0] + " failed." if " failed:" in detail else detail
        detail += " " + goal[0]
    if "/" in detail or "\\" in detail or not detail.isprintable():
        return "Lean rejected the proof. Try another tactic for the same theorem."
    return detail[:320]


def _compile(name, proof):
    compiler = geolean._compiler()
    with tempfile.TemporaryDirectory(prefix="imbra-lean-") as folder:
        root = Path(folder).resolve()
        if not geolean._run(compiler, root, "--version").startswith(f"Lean (version {geolean.VERSION},"):
            raise ValueError("Wrong Lean version.")
        (root / "Goal.lean").write_text(proof, encoding="utf-8")
        result = subprocess.run(
            [str(compiler), "-j1", "-M=1024", "-T=300000", "Goal.lean"],
            cwd=root,
            env={"PATH": os.defpath, "HOME": str(root), "TMPDIR": str(root), "LEAN_PATH": ".", "LANG": "C"},
            stdin=subprocess.DEVNULL,
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
        )
    output = result.stdout.strip()
    if result.returncode or result.stderr:
        return "failed", _diagnostic(output)
    if output == f"'{name}' does not depend on any axioms":
        return "passed", "Lean checked the theorem without axioms."
    match = re.fullmatch(rf"'{re.escape(name)}' depends on axioms: \[([a-zA-Z., ]+)\]", output)
    if match and set(match[1].split(", ")) <= {"propext", "Classical.choice", "Quot.sound"}:
        return "passed", f"Lean checked the theorem with {match[1]}."
    return "failed", "Lean did not return a clean proof with the permitted axioms."


def check(statement: str, body: str) -> dict:
    """Compile only the exact submitted tactic block under the fixed target."""
    header = parse(statement)
    if not header:
        raise ValueError("Supply one supported Nat or Prop statement.")
    name = header.split()[1]
    proof = ""
    try:
        _validate(body)
    except ValueError as exc:
        status, detail = "failed", str(exc)
    else:
        # Unused simplification hints are a style concern. Keep the compiler's
        # trust checks, errors and axiom audit intact.
        proof = (
            "import Std\nset_option autoImplicit false\nset_option linter.unusedSimpArgs false\n\n"
            f"{header} := by\n{body}\n#print axioms {name}\n"
        )
        try:
            status, detail = _compile(name, proof)
            if status == "failed" and "has already been declared" in detail:
                # A name from Std can collide even when the tactics are valid.
                # Scope only the declaration, preserving the submitted statement and body.
                proof = proof.replace("\n\ntheorem ", "\n\nnamespace ImbraGoal\n\ntheorem ")
                proof = proof.replace("#print axioms ", "#print axioms ImbraGoal.") + "end ImbraGoal\n"
                status, detail = _compile("ImbraGoal." + name, proof)
        except (ValueError, OSError, subprocess.TimeoutExpired):
            status, detail = "unavailable", f"Lean {geolean.VERSION} was unavailable or timed out."
    return dict(
        expression=header,
        checks={"lean": status},
        proof=proof,
        detail=detail,
        assumptions=["Lean natural numbers use truncated subtraction. Propositions use Lean's standard logic."],
        facts=[dict(label="Lean version required", value=geolean.VERSION)],
    )
