"""Check the model-written RSI decision against the frozen metrics and their original limits."""

from __future__ import annotations

import hashlib
import json
import re

from . import experiment, sources
from .vv import encode

_METRICS = ("score", "gain", "win_rate")
_NAMES = set(_METRICS) | {"min_" + name for name in _METRICS}
_DECL = re.compile(r"input\s+([a-z_]+)\s*:\s*Integer\s*;")
_START = re.compile(r'language\s+"1\.0"\s*;\s*module\s+imbra\.criteria\s+version\s+"1"\s*;')
_PAIR = re.compile(r"([a-z_]+)\s*(>=|<=)\s*([a-z_]+)")


def prompt(files):
    info = json.loads(files["vv.json"])
    data = {
        name: {k: v[k] for k in ("units", "wins", "score", "gain", "win_rate")} for name, v in info["studies"].items()
    }
    if info.get("backend") == "public":
        return (
            "Write the verification witness for this held-out run. Return only JSON with four fields. "
            "held_out is the integer number of scores, two per paired unit across all studies. "
            "wins maps each study name to its integer win count. decision is accept if every metric "
            "in every study meets its minimum, reject otherwise. comparisons is an object mapping "
            "each of score, gain, win_rate to its own minimum key (for instance score maps to min_score). "
            "Use all three inclusive lower bounds exactly once.\n"
            + json.dumps({"studies": data, "limits": info["policy"]}, allow_nan=False)
        )
    return (
        "Write a V&V certificate for the following held-out experiment. Return just one JSON object with "
        "exact keys held_out (integer number of scores, two per paired unit), wins (object from study name "
        "to integer wins), decision (accept if all metrics meet their minima in every study, reject otherwise), "
        "program (a JSON string containing the entire SciCert 1.0 source code). No markdown. "
        "Write a reusable program, NOT a constant boolean. Start with these exact two declarations:\n"
        'language "1.0";\nmodule imbra.criteria version "1";\n'
        "Declare these six inputs score, gain, win_rate, min_score, min_gain, min_win_rate. Each has the "
        "syntax input NAME: Integer; and represents an exact scaled integer. Finally write let result = EXPRESSION; "
        "with three parenthesized inclusive minimum comparisons using >= and the word and as the conjunction. "
        "No other declarations, functions, or comments. The same program must work for every study.\n"
        f"Policy: {json.dumps(info['policy'])}\nStudies: {json.dumps(data, sort_keys=True)}"
    )


def _validate(program):
    if not isinstance(program, str) or len(program) > 1500 or not program.isascii():
        raise ValueError("Supply one short ASCII SciCert program.")
    src = program.strip()
    start = _START.match(src)
    if not start:
        raise ValueError('Start with language "1.0"; and module imbra.criteria version "1";')
    src = src[start.end() :].strip()
    names = []
    while match := _DECL.match(src):
        names.append(match[1])
        src = src[match.end() :].strip()
    if len(names) != 6 or set(names) != _NAMES:
        raise ValueError("Declare exactly the six named Integer inputs, one per statement.")
    result = re.fullmatch(r"let\s+result\s*=\s*([a-z_()<>= \t\n]+);", src)
    if not result:
        raise ValueError("End with let result = EXPRESSION; without other statements.")
    # Only three ordered inequalities and conjunction are in this language subset.
    # The compiler checks parenthesis placement and a negative test exercises each bound.
    seen = set()
    terms = re.split(r"\band\b", result[1].replace("(", " ").replace(")", " "))
    for term in terms:
        m = _PAIR.fullmatch(term.strip())
        if not m:
            raise ValueError("Use only three inclusive comparisons joined by the word and.")
        value, limit = (m[1], m[3]) if m[2] == ">=" else (m[3], m[1])
        if value not in _METRICS or limit != "min_" + value:
            raise ValueError("Each score, gain and win_rate must meet its own inclusive minimum.")
        seen.add(value)
    if len(terms) != 3 or seen != set(_METRICS):
        raise ValueError("Include every comparison exactly once.")


def check(files, reply):
    obj = sources.loads(reply)
    policy = json.loads(files["Policy.json"])
    public = policy.get("backend") == "public"
    sources.fields(obj, "held_out", "wins", "decision", "comparisons" if public else "program")
    studies = policy["studies"]
    if not isinstance(studies, dict) or not studies or set(studies) - set(experiment.STUDIES):
        raise ValueError("A certificate requires at least one known study.")
    if policy["policy"]["mode"] != "enforce":
        raise ValueError("Only an enforced run is eligible for a certificate.")
    n = sum(2 * s["units"] for s in studies.values())
    if type(obj["held_out"]) is not int or obj["held_out"] != n:
        raise ValueError("Count both scores in every held-out pair across all studies.")
    if encode(obj["wins"]) != encode({k: s["wins"] for k, s in studies.items()}) or obj["decision"] != "accept":
        raise ValueError("The decision or study win counts differ from the replayed evidence.")
    if public:
        comparisons = obj["comparisons"]
        if comparisons != {k: "min_" + k for k in _METRICS}:
            raise ValueError("Map each metric to its own minimum, including all three limits.")
        for study in studies.values():
            if any(type(study[k]) is not int for k in _NAMES):
                raise ValueError("An exact integer is required for each policy operand.")
            if not all(study[key] >= study[limit] for key, limit in comparisons.items()):
                raise ValueError("A held-out metric did not meet its limit.")
        return {"Witness.json": encode(obj)}

    from scicert.language.v1 import compiler

    _validate(obj["program"])
    src = obj["program"].encode("ascii")
    compiled = compiler.compile_source(src)
    receipts = {}

    def run(key, inputs, expected):
        receipt = compiler.run_compiled(src, compiled, inputs=inputs)
        if (
            receipt["source_sha256"] != "sha256:" + hashlib.sha256(src).hexdigest()
            or receipt["outcome"] != "SUCCESS"
            or receipt["value"] != {"kind": "bool", "value": expected}
            or receipt != compiler.replay_source(src, receipt, inputs=inputs)
        ):
            raise ValueError("The SciCert program failed independent receipt replay.")
        receipts[key] = dict(inputs=inputs, receipt=receipt)

    for name, study in studies.items():
        run(name, {k: study[k] for k in sorted(_NAMES)}, True)
    equal = {k: 1 for k in sorted(_NAMES)}
    run("at_limits", equal, True)
    for k in _METRICS:
        run("below_" + k, dict(equal, **{k: 0}), False)
    return {"Witness.json": encode(obj), "Validation.sci": src, "Validation.receipts.json": encode(receipts)}
