"""Bind a narrow set of chat answers to a fresh replay of one operator-selected run."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
from collections.abc import Callable
from pathlib import Path

from . import experiment

_DIGEST = re.compile(r"[0-9a-f]{64}")
_PREFIX = r"(?:(?:the|my|our|this|that) )?(?:(?:latest|last|most recent) )?"
_RUN = rf"{_PREFIX}(?:rsi )?(?:runs?|stud(?:y|ies)|experiments?)"
_FOCUS = r"(?:measured(?: fields?)?|fields?|interventions?|(?:intervention )?histories)"
_PARTICIPANT = r"(?:the )?(?:student|model|sft|fine-tuned (?:student|model))"
_CONTROL = r"(?:the )?(?:control|baseline)"
_ON = rf"(?: (?:on|for|in) (?:the )?{_FOCUS})?"
_REQUEST = re.compile(
    r"(?:/(?:results|validate|verify)(?: (?:measured|interventions))?"
    r"|(?:show|summari[sz]e|verify|validate|recheck|check|compare|review|explain|what (?:are|were))"
    rf"(?: me)? {_PREFIX}(?:verified )?(?:rsi )?(?:{_FOCUS} )?(?:held-out )?"
    r"(?:run|study|experiment|results?|scores?|validation|checks?|proofs?|evidence|win rate|paired gain)"
    rf"|(?:what (?:are|were)|show(?: me)?) the (?:held-out )?(?:results|scores) (?:for|of|from) {_RUN}"
    rf"|how did (?:{_RUN}|{_PARTICIPANT}) (?:do|go|perform|turn out){_ON}"
    rf"|how (?:did|does) {_PARTICIPANT} compare (?:to|with|against) {_CONTROL}{_ON}"
    rf"|(?:did|does) {_PARTICIPANT} (?:beat|outperform|improve on) {_CONTROL}{_ON}"
    rf"|(?:did|does) (?:{_RUN}|(?:this|the) (?:model|student)) pass(?: validation| the checks| v&v)?"
    rf"|(?:is|was) {_PARTICIPANT} eligible for export|can (?:i|we) export the student"
    r"|(?:what|which) (?:validation )?(?:checks|limits|requirements) failed"
    r"|how many (?:measured fields|fields|intervention histories|histories) did the student win"
    r"|(?:rsi|validation) results?)"
)
_SCICERT = r"(?:scicert(?: and (?:geo)?lean)?|(?:geo)?lean and scicert)"
_HOW_MANY = re.compile(
    r"(?:tell me )?how many (?:held-out )?(?:checks|scores|proofs|comparisons|rows) "
    r"(?:passed(?: validation)?|were (?:checked|verified|replayed)|did (?:this|the) run pass"
    rf"|did {_SCICERT} (?:check|verify|replay)(?: (?:for|in|on) {_RUN})?"
    rf"|were (?:checked|verified|replayed) by {_SCICERT})"
)
_FOLLOWUP = re.compile(
    rf"(?:(?:and|what about|how about) (?:the )?(?:{_FOCUS}(?: results| scores)?|baseline|control|win rate|gain)"
    r"|did it pass(?: validation| the checks)?|did it beat (?:the )?(?:control|baseline)"
    r"|how many of those were (?:checked|verified))"
)
_INTEGER = r"(?:0|[1-9][0-9]{0,8})"
_SCORES = rf"(?:exactly |all )?({_INTEGER}) held-out scores?"
_COUNT = re.compile(
    rf"(?:{_SCORES} (?:was|were|are) (?:checked|verified|replayed)(?: by {_SCICERT})?"
    rf"|{_SCICERT} (?:checked|verified|replayed|confirmed agreement on) {_SCORES}"
    rf"|there were {_SCORES} (?:checked|verified|replayed))"
)
_COUNT_QUESTION = re.compile(
    rf"(?:(?:was|were) {_SCORES} (?:checked|verified|replayed)(?: by {_SCICERT})?"
    rf"|did {_SCICERT} (?:check|verify|replay) {_SCORES})"
)
_WINS = re.compile(
    rf"(?:the student won|did the student win) (?:exactly )?({_INTEGER}) (?:out )?of ({_INTEGER}) "
    r"(?:(?:measured )?fields|(?:intervention )?histories)"
)


def _normalize(text: str) -> str:
    if not isinstance(text, str) or len(text) > 256:
        return ""
    line = " ".join(text.lower().split()).rstrip("?.!")
    return re.sub(r"\bheld[- ‐‑]out\b", "held-out", line)


def _question(text: str) -> str:
    line = re.sub(r"^(?:(?:can|could|would) you )?(?:please )?", "", _normalize(text))
    assertion = re.sub(r"^(?:is it true|verify|check|confirm) that ", "", line)
    return assertion if _COUNT.fullmatch(assertion) or _WINS.fullmatch(assertion) else line


def count_claim(text: str) -> int | None:
    """Recognize only an entire factual sentence about held-out score agreement."""
    if not isinstance(text, str) or "?" in text:
        return None
    claim = _COUNT.fullmatch(_normalize(text))
    return int(next(group for group in claim.groups() if group)) if claim else None


def names_scicert(text: str) -> bool:
    return "scicert" in _normalize(text).split()


def public_count(count: int) -> str:
    return f"This run used exact integer comparisons and GeoLean for {count} held-out scores. SciCert was not used."


def is_followup(question: str) -> bool:
    """These questions require a previously established run in the conversation."""
    return bool(_FOLLOWUP.fullmatch(_question(question)))


def accepts(question: str) -> bool:
    """Require a complete query. A quoted assertion, file path or extra claim cannot inherit a check."""
    line = _question(question)
    return any(pattern.fullmatch(line) for pattern in (_REQUEST, _HOW_MANY, _FOLLOWUP, _COUNT, _COUNT_QUESTION, _WINS))


def _focus(question: str) -> str | None:
    if "measured" in question or "field" in question:
        return "measured"
    if "intervention" in question or "histories" in question:
        return "interventions"
    return None


def _assertion(question: str, count: int, studies: dict, focus: str | None, method: str) -> tuple[bool, str] | None:
    """Keep agreement with the supplied assertion separate from the run-wide policy."""
    if claim := _WINS.fullmatch(question):
        stats = studies[focus]
        units = "fields" if focus == "measured" else "histories"
        wins, total = stats["wins"], stats["units"]
        matches = (int(claim[1]), int(claim[2])) == (wins, total)
        return matches, f"The student won {wins} of {total} {units}."
    expected = count_claim(question)
    if claim := _COUNT_QUESTION.fullmatch(question):
        expected = int(next(group for group in claim.groups() if group))
    if expected is not None:
        return expected == count, f"{method} and Lean confirmed agreement on all {count} held-out scores."
    return None


def _no_claim(message: str, status: str, digest: str = "") -> dict:
    return dict(
        text=message,
        detail="No score or validation result has been certified.",
        checks=dict.fromkeys(("lean", "validation"), status),
        run_digest=digest,
        proof="",
        program="",
        receipt={},
        facts=[],
    )


def _pinned(file: Path, digest: str, limit: int) -> bytes:
    """Only fixed filenames are readable. Pin the exact bytes shown after the replay."""
    with os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit:
            raise ValueError("Invalid evidence file")
        data = stream.read(limit + 1)
    if len(data) > limit or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Evidence changed during replay")
    return data


def _comparison(name: str, stats: dict, historical: bool) -> str:
    score, control, gain = (stats[key] for key in ("score", "control", "gain"))
    if name == "measured":
        label = "Historical fields" if historical else "Synthetic fields"
        measure, unit = "utility", "fields"
        pair, delta = f"{score:.5f} vs {control:.5f}", f"{gain:+.5f}"
    else:
        label, measure, unit = "Simulated interventions", "expected success", "histories"
        pair, delta = f"{score:.2%} vs {control:.2%}", f"{gain * 100:+.2f} percentage points"
    if gain and (abs(gain) < 0.00005 or pair.split(" vs ")[0] == pair.split(" vs ")[1]):
        pair, delta = f"{score} vs {control}", f"{gain:+.5g}"
    verdict = "beat" if gain > 0 else "trailed" if gain < 0 else "tied"
    return (
        f"{label} — The student {verdict} the control on mean {measure}, {pair} ({delta}). "
        f"It won {stats['wins']} of {stats['units']} {unit}."
    )


def _respond(root: Path, digest: str, question: str, update: Callable[[str], None]) -> dict:
    # The verifier checks the entire manifest, reproduces the measurements, reruns
    # the scientific programs, checks the proof and recomputes policy eligibility.
    result = experiment.verify(root, digest, update)
    manifest = json.loads(_pinned(root / "manifest.json", digest, 1 << 20))

    def evidence(name: str, limit: int) -> bytes:
        return _pinned(root / name, manifest[name], limit)

    gate = json.loads(evidence("vv.json", 64 << 10))
    plan = json.loads(evidence("protocol.json", 64 << 10))
    proof = evidence("Check.lean", 128 << 10)
    public = plan.get("backend") == "public"
    method = "Exact integer checks" if public else "SciCert"
    program = b"" if public else evidence("Agreement.sci", 4096)
    receipts = json.loads(evidence("receipts.json", 1 << 20))
    count = result["verified_rows"]
    lean = gate["geolean"]
    if not (
        result["digest"] == digest
        and count > 0
        and count == len(receipts) == gate["expected_rows"] == lean["passed"]
        and lean["failed"] == 0
        and lean["proof_sha256"] == manifest["Check.lean"]
    ):
        raise ValueError("Incomplete checked rows")
    if public:
        if (
            gate.get("backend") != "public"
            or gate["exact_replays"] != count
            or any(r["schema"] != "imbra.integer-agreement/v1" for r in receipts)
        ):
            raise ValueError("Incomplete integer checks")
        if names_scicert(question):
            return _no_claim(public_count(count), "unchecked", digest)
    elif not (
        gate["scicert_replays"] == count
        and gate["scicert_program"] == manifest["Agreement.sci"]
        and all(
            r["receipt"]["outcome"] == "SUCCESS" and r["receipt"]["value"] == {"kind": "bool", "value": True}
            for r in receipts
        )
    ):
        raise ValueError("Incomplete checked rows")
    names = [k for k in experiment.STUDIES if k in result["studies"]]
    focus = _focus(question)
    if focus and focus not in names:
        return _no_claim("This run does not cover that study.", "unchecked", digest)
    consistency = {}
    assertion = _assertion(question, count, result["studies"], focus, method)
    if assertion is not None:
        matches, observed = assertion
        consistency["consistent"] = "passed" if matches else "failed"
        lines = [("Confirmed. " if matches else "The stated count differs from the verified result. ") + observed]
    elif _HOW_MANY.fullmatch(question) or question.startswith("how many of those"):
        lines = [f"{method} and Lean confirmed agreement on all {count} held-out scores."]
        if "validation" in question:
            lines.append("Validation limits apply to the run as a whole.")
    else:
        lines = [_comparison(k, result["studies"][k], plan["data"] == "r") for k in names if not focus or k == focus]
    audit = result["mode"] == "audit"
    failed = result["failures"]
    if failed:
        limits = ", ".join(name.replace(".", " ").replace("_", " ") for name in failed)
        lines.append(f"The run missed these requirements — {limits}. Student export is blocked.")
    elif audit:
        lines.append("The scores met the limits in audit mode. Student export is disabled.")
    elif result["eligible"]:
        lines.append("The run met its validation limits for student export.")
    else:
        raise ValueError("No validation decision")

    facts = {
        "Policy": result["mode"],
        "Held-out scores checked": str(count),
        "Minimum student score": str(gate["policy"]["min_score"]),
        "Minimum paired gain": str(gate["policy"]["min_gain"]),
        "Minimum win rate": str(gate["policy"]["min_win_rate"]),
    }
    if "seed" in plan and "quick" in plan:
        facts["Seed"] = str(plan["seed"])
        facts["Study size"] = "Quick" if plan["quick"] else "Standard"
    for k in names:
        label = "Field utility" if k == "measured" else "Intervention probability"
        for metric in ("score", "control", "gain", "win_rate", "max_error"):
            facts[f"{label} · {metric.replace('_', ' ')}"] = str(result["studies"][k][metric])
    sample = receipts[0]
    receipt = dict(
        run_sha256=digest,
        score_replays=count,
        receipts_sha256=manifest["receipts.json"],
        example_id=sample["id"],
        example=sample
        if public
        else {k: sample["receipt"][k] for k in ("format", "identity", "source_sha256", "outcome", "value")},
        proof_sha256=lean["proof_sha256"],
        theorem=lean["theorem"],
        lean_version=lean["lean_version"],
        axioms=lean["axioms"],
    )
    return dict(
        text="\n\n".join(lines),
        checks={
            **({} if public else {"scicert": "passed"}),
            "lean": "passed",
            "validation": "failed" if failed else "unchecked" if audit else "passed",
            **consistency,
        },
        detail=f"{method} reproduced {count} score checks. GeoLean proved each reported score agrees with "
        "its independent recomputation within tolerance. This does not establish statistical "
        "significance or physical validity. Validation applies to the whole run.",
        run_digest=digest,
        proof=proof.decode("utf-8"),
        program=program.decode("utf-8"),
        receipt=receipt,
        facts=[{"label": k, "value": v} for k, v in facts.items()],
    )


def answer(root: Path, digest: str, question: str, update: Callable[[str], None] = lambda _: None) -> dict:
    """Answer from a host-pinned run only. Never echo claims or paths supplied in the question."""
    if not accepts(question):
        return _no_claim("Ask for the verified RSI results or the number of checks that passed.", "unchecked")
    if root is None or not isinstance(digest, str) or not _DIGEST.fullmatch(digest):
        return _no_claim("A completed run and its original receipt are required.", "unavailable")
    try:
        return _respond(Path(root).resolve(strict=True), digest, _question(question), update)
    except (OSError, ImportError, TimeoutError):
        return _no_claim("The run evidence or verification tools are unavailable.", "unavailable", digest)
    except Exception:
        # A verifier may fail with an implementation-specific exception or include
        # sensitive local paths in its diagnostic. Avoid disclosing them in chat.
        return _no_claim("The run failed verification. Check the original receipt and evidence.", "failed", digest)
