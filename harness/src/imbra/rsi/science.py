"""Closed scientific claim registry and evidence policy shared by chat and CLI."""

from __future__ import annotations

import csv
import re
from collections import Counter

from . import claims, formal, natural, quantitative, sources

AXES = ("scicert", "lean", "validation", "reproduced", "sourced", "consistent")
_EXAMPLES = (
    (
        "Review a list of scientific claims",
        "Is 36 km/h equal to 10 m/s? The mean of 2, 4, 6 is 4. The intervention caused the change.",
    ),
    ("Physical quantities and conversions", "Is 36 km/h equal to 10 m/s?"),
    ("Dimensions of energy", "Do J and kg*m^2/s^2 have the same dimensions?"),
    ("Prove a polynomial identity", "Prove that (x + y)^2 = x^2 + 2*x*y + y^2"),
    ("Check a derivative with respect to x", "Is the derivative of x^3 + 2*x equal to 3*x^2 + 2?"),
    ("Sample mean", "The mean of [2, 4, 6] is 4."),
    ("Sample variance", "The sample variance of 2, 4 and 6 is 4."),
    ("Confidence interval", "The 95% confidence interval for [1, 2, 3, 4, 5] is [1.037, 4.963] within 0.001."),
    ("Two-sided t test", "Does a two-sided t test of [1, 2, 3, 4, 5] reject a mean of 0 at alpha 0.05?"),
    (
        "Predictions and observed uncertainty",
        "Do predictions [1, 2] match observations [1.02, 2.05] within uncertainty [0.1, 0.1]?",
    ),
    (
        "Decay equation with two solvers",
        "Exponential decay from 10 at rate 0.5 after time 2 gives 3.6788 within 0.0001.",
    ),
    ("Conservation of storage", "Check storage [10, 12, 11] with inflows [3, 1] and outflows [1, 2] within 0.01."),
    ("Heat equation and grid convergence", "Check diffusion with 16 cells, diffusivity 1 and time 0.1 within 0.001."),
    ("Inspect training and held-out evidence", "Check the training records for my RSI experiment."),
    (
        "Repeat local training and evaluation · several minutes",
        "Repeat my RSI experiment from scratch and compare the results",
    ),
)
_NUMBER = r"-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?"
_STAT = re.compile(
    rf"(?:the )?(mean|average|sample variance)(?: of)?\s*(\[[^][]+\])\s*(?:=|is)\s*({_NUMBER})[.?]?", re.I
)
_NAMED = re.compile(r"(?:(?:please|can you|could you) )?(?:verify|/check|check|prove|is)(?: that)? (.+?)[?]?", re.I)
_PHYSICAL = re.compile(r"[0-9. ()*/+^−×·÷μµΩA-Za-z=-]{1,240}")
_ACCEPTABLE = {"passed", "failed", "unchecked", "unavailable", "unsupported"}


def menu():
    return [dict(label=label, text=text) for label, text in _EXAMPLES]


def verdict(checks):
    if not checks or set(checks) - set(AXES) or set(checks.values()) - _ACCEPTABLE:
        return "unchecked"
    if "failed" in checks.values():
        return "failed"
    if all(status == "passed" for status in checks.values()):
        return "verified"
    return "partial" if "passed" in checks.values() else "unchecked"


def merge(reports):
    result = {}
    for axis in AXES:
        values = {r["checks"][axis] for r in reports if axis in r["checks"]}
        if values:
            result[axis] = next(
                status for status in ("failed", "unavailable", "unsupported", "unchecked", "passed") if status in values
            )
    return result


def _label(report, position):
    if report.get("summary"):
        return report["summary"]
    name = report["expression"]
    facts = {f["label"]: f["value"] for f in report.get("facts", [])}
    if "Exact two-sided p" in facts:
        name += f" (observed difference {facts['Observed mean difference']}, p = {facts['Exact two-sided p']})"
    if "Files compared" in facts:
        name += f" ({facts['Files compared']} files, {facts['Different files']} differences)"
    if position:
        return f"{position}. {name}"
    return name + "\n" + report["detail"]


def summarize(reports, *, model_text=None):
    if not 1 <= len(reports) <= 16:
        raise ValueError("Supply 1 to 16 scientific claims.")
    for report in reports:
        report["verdict"] = verdict(report["checks"])
    checks = merge(reports)
    counts = Counter(r["verdict"] for r in reports)
    total = len(reports)
    coverage = dict(
        total=total,
        verified=counts["verified"],
        failed=counts["failed"],
        unresolved=total - counts["verified"] - counts["failed"],
    )
    fully = coverage["verified"] == total and model_text is None
    status = (
        "failed"
        if coverage["failed"]
        else "verified"
        if fully
        else "partial"
        if any("passed" in r["checks"].values() for r in reports)
        else "unchecked"
    )
    if model_text is None:
        text = "\n\n".join(_label(r, i if len(reports) > 1 else 0) for i, r in enumerate(reports, 1))
        detail = "Each mark covers the listed check under its stated assumptions. Open Evidence for the method and assumptions behind each claim."
    else:
        text = model_text
        detail = "Only the listed claims were checked. Other model text, including interpretations and assumptions, remains unverified."
    return dict(text=text, verdict=status, checks=checks, coverage=coverage, detail=detail, claims=reports)


def _unresolved(detail, axis="validation", status="unsupported"):
    return dict(expression="Unresolved claim", detail=detail, checks={axis: status}, facts=[], assumptions=[])


def assess(c, src=None):
    """Reject unknown fields. An unsupported claim counts against total coverage."""
    kind = c.get("kind") if isinstance(c, dict) else None
    if not isinstance(kind, str):
        return _unresolved("A scientific claim needs a kind.")
    try:
        if kind in formal.KINDS:
            return formal.check(c)
        if kind == "arithmetic":
            sources.fields(c, "kind", "expression")
            report = claims.arithmetic(c["expression"])
            return dict(report, checks=claims.arithmetic_axes(report))
        if kind in sources.KINDS or kind == "reference":
            if src is None:
                return _unresolved("This check requires an operator-pinned study.", "sourced", "unavailable")
            start = len(src.references)
            if kind == "reference":
                from . import reference

                result = reference.check(c, src)
            else:
                result = sources.check(c, src)
            return dict(result, sources=src.references[start:])
        if kind in quantitative.KINDS or kind in {"balance", "diffusion"}:
            if kind in quantitative.KINDS:
                backend = quantitative
            else:
                from . import physics as backend
            if src is None:
                return backend.check(c)
            start = len(src.references)
            result = backend.check(src.columns(c))
            refs = src.references[start:]
            if refs:
                result["sources"] = refs
                result["checks"]["sourced"] = "passed"
                result["assumptions"].append(
                    "Source verification applies only to the listed columns. Other inputs come from the approved claim."
                )
            return result
        return _unresolved("No registered verifier covers this claim. It cannot receive a checkmark.")
    except (OSError, ImportError, TimeoutError):
        return _unresolved(
            "Required evidence or a local verifier is unavailable.", "sourced" if src else "validation", "unavailable"
        )
    except (KeyError, TypeError, csv.Error, ArithmeticError, RecursionError, ValueError) as exc:
        reason = (
            str(exc)[:190]
            if isinstance(exc, ValueError) and not isinstance(exc, UnicodeError)
            else "Invalid fields or observations."
        )
        if src is not None and "Evidence changed" in reason:
            return _unresolved(reason, "sourced", "failed")
        return _unresolved(reason)


_CITE = re.compile(r"\[([a-zA-Z][a-zA-Z0-9_-]{0,63})#([1-9][0-9]{0,6})\] ([^\n]+)")


def _explicit(text):
    if mark := _CITE.fullmatch(text):
        return [dict(kind="citation", source=mark[1], line=int(mark[2]), quote=mark[3])]
    if text.startswith("/science "):
        try:
            value = sources.loads(text[9:].strip())
        except ValueError:
            return [{}]
        return value if isinstance(value, list) else [value]
    if text.startswith("/science"):
        return [{}]
    direct = formal.parse(text)
    if direct:
        # An explicit arithmetic proof also accepts division and inequalities.
        if direct["kind"] == "identity" and re.fullmatch(r"[0-9 \t+−*/÷.×<>=≤≥()-]+", direct["expression"]):
            direct["kind"] = "arithmetic"
        return [direct]
    return None


def _sentence(text):
    body = text.strip()
    if match := _NAMED.fullmatch(body):
        body = match[1]
    if match := _STAT.fullmatch(body):
        kind = "variance" if match[1].lower() == "sample variance" else "mean"
        try:
            return dict(kind=kind, values=sources.loads(match[2]), expected=sources.loads(match[3]))
        except ValueError:
            return {}
    if body.count("=") == 1 and _PHYSICAL.fullmatch(body):
        symbols = set(re.findall(r"[A-Za-zμµΩ]+", body))
        if symbols and symbols <= {"x", "y", "z"}:
            return dict(kind="identity", expression=body)
        if symbols and any(ch.isdigit() for ch in body) and all(len(s) <= 4 for s in symbols):
            return dict(kind="units", expression=body)
    return None


def parse(text):
    if text.startswith("/ask "):
        return None
    parsed = _explicit(text)
    if parsed is not None:
        return parsed
    sentence = _sentence(text)
    return [sentence] if sentence is not None else None


def _clean_line(line):
    text = re.sub(r"^(?:[*•-] |\d+[.)] )", "", line.strip())
    return text[1:-1] if len(text) > 2 and text.startswith(chr(96)) and text.endswith(chr(96)) else text


def review(question, arithmetic):
    """A review accounts for each nonempty line, including prose with no verifier."""
    tasks = []
    for line in question.splitlines():
        if not line.strip():
            continue
        line = _clean_line(line)
        request = parse(line)
        if request:
            tasks.extend(request)
        elif arithmetic(line):
            tasks.append(dict(kind="arithmetic", expression=line))
        else:
            tasks.append({})
    return tasks


def collected(tasks, catalog=None, model_text=None):
    if not 1 <= len(tasks) <= 16:
        raise ValueError("Supply 1 to 16 scientific claims.")
    # Only user prompts or exact line citations may select an operator-approved source.
    src = None
    if catalog and any(
        isinstance(t, dict)
        and (
            t.get("kind") in (*sources.KINDS, "reference")
            or any(isinstance(v, dict) and "column" in v for v in t.values())
        )
        for t in tasks
    ):
        src = catalog.inputs()
    reports = [assess(t, src) for t in tasks]
    result = summarize(reports, model_text=model_text)
    if src:
        result.update(catalog_digest=catalog.digest, asset_pins=src.pins)
    return result


def model_checks(text, arithmetic, catalog=None):
    """Extract complete science statements from model output. No file, training or tool actions."""
    tasks = natural.extract(text, model=True) or []
    if tasks:
        # Preserve legacy structured assertions alongside natural language. A
        # model cannot select a study, request a rerun or substitute a dataset.
        for line in text.splitlines():
            line = _clean_line(line)
            if line.startswith("/"):
                tasks.extend(_explicit(line) or [{}])
    else:
        scientific = False
        for line in text.splitlines():
            line = _clean_line(line)
            if not line:
                continue
            request = parse(line)
            if request is not None:
                tasks.extend(request or [{}])
                scientific = True
            elif arithmetic(line):
                tasks.append(dict(kind="arithmetic", expression=line))
        if not scientific:
            return None
    # Model text cannot invoke a study, access a data column or start a training run.
    # Only supplied line citations are matched against operator-approved text.
    excess = max(0, len(tasks) - 8)
    tasks = tasks[:8]
    src = None
    if catalog and any(isinstance(t, dict) and t.get("kind") == "citation" for t in tasks):
        src = catalog.inputs()
    reports = [assess(t, src if isinstance(t, dict) and t.get("kind") == "citation" else None) for t in tasks]
    result = summarize(reports, model_text=text)
    if excess:
        result["coverage"]["total"] += excess
        result["coverage"]["unresolved"] += excess
        result["detail"] += f" {excess} additional claims exceeded the per-reply limit."
        for axis in result["checks"]:
            if result["checks"][axis] == "passed":
                result["checks"][axis] = "unchecked"
    if src:
        result.update(catalog_digest=catalog.digest, asset_pins=src.pins)
    return result


def study(catalog, key):
    if catalog is None:
        raise ValueError("Select an approved science catalog and its original digest.")
    tasks, src = catalog.select(key)
    result = summarize([assess(c, src) for c in tasks])
    return dict(result, catalog_digest=catalog.digest, asset_pins=src.pins, study_title=src.title)
