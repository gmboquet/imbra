"""Bind ordinary questions to bounded calculations and operator-selected evidence."""

from __future__ import annotations

import re

from . import claims, natural, quantitative, run_claims, science, sources

_POLITE = r"(?:(?:can|could|would) you )?(?:please )?"
_RUN = r"(?:(?:my|our|the|this|that) )?(?:latest )?(?:rsi )?(?:run|study|experiment)"
_AUDIT = re.compile(
    rf"{_POLITE}(?:(?:check|verify|show|inspect|review|audit)(?: me)? (?:the |our |my )?(?:rsi )?"
    rf"(?:sft|training|training data|training records?|training and held-out evaluation|training evidence)"
    rf"(?: (?:for|from|in) {_RUN})?|how (?:was|did) (?:the |our )?student (?:trained|train))"
)
# Only an explicit request to repeat the experiment can initiate work.
# Never apply this pattern to model output, quotations, past messages or combined tasks.
_REPEAT = re.compile(
    rf"{_POLITE}(?:reproduce|repeat|rerun|re-run) {_RUN}(?: from scratch)?"
    r"(?: and compare (?:the |its )?(?:results|scores))?"
)
_COUNT = re.compile(
    # Questions naming a verifier must reach run_claims.answer with the original wording.
    rf"{_POLITE}(?:tell me )?how many held[- ]out scores did (?:we|you|{_RUN}) "
    rf"(?:check|verify|replay)(?: (?:for|in|on) {_RUN})?"
)
_STAT = r"(?:average|(?:sample |arithmetic )?mean|sample variance)"
_QUERY = re.compile(
    rf"{_POLITE}(?:what(?: is|'s|’s)|compute|find|calculate|tell me|give me) (?:the )?({_STAT}) (?:of|for) (.+)"
)
_FOLLOW = re.compile(
    rf"(?:and|how about|what about|and what(?: is|'s)) (?:the )?({_STAT})(?: for (?:those|these|the same) (?:values|numbers|observations))?"
)
_EXPLAIN = re.compile(
    r"(?:what (?:do|did) (?:these|those|the|our) (?:rsi )?(?:results|scores|findings) (?:mean|tell us|imply|show)"
    r"|(?:help me )?(?:interpret|explain) (?:these|those|our|my) (?:rsi )?(?:results|scores|findings)"
    r"|(?:why|how) did (?:the )?(?:student|model) (?:win|lose|fail|beat the control|outperform the baseline))"
)


def line(text):
    return " ".join(text.lower().split()).rstrip("?.!")


def study_id(question, catalog):
    """Only an unambiguous complete request can select a catalog item."""
    if question.startswith("/study "):
        return question[7:].strip()
    if not catalog:
        return None
    match = re.fullmatch(
        rf"{_POLITE}(?:check|review|audit|verify|validate|show)(?: me)? (?:the |my |our )?(?:study )?(.+?)",
        line(question),
    )
    if not match:
        return None
    keys = []
    for item in catalog.menu():
        key = item["id"].lower()
        if match[1] in (key, key + " study", line(item["title"])) and (
            "study" in line(question).split() or match[1] == line(item["title"])
        ):
            keys.append(item["id"])
    return keys[0] if len(keys) == 1 else None


def intent(question, prior):
    """Actions concern only the current user message. Follow-ups need a run in this thread."""
    text = line(question)
    if text in {"/audit sft", "/reproduce"}:
        return "repeat" if text == "/reproduce" else "audit"
    if _REPEAT.fullmatch(text) and "\n" not in question:
        return "repeat"
    if _AUDIT.fullmatch(text):
        return "audit"
    if _COUNT.fullmatch(text):
        return "count"
    if _EXPLAIN.fullmatch(text.removesuffix(" in plain english")) and (prior or "rsi" in text.split()):
        return "interpret"
    if run_claims.accepts(question) and (prior or not run_claims.is_followup(question)):
        return "results"
    return None


def select_run(runs, question, prior):
    """Keep follow-ups on the same immutable run, unless the user requests a new selection."""
    if prior and not question.startswith("/") and not re.search(r"\b(?:latest|last|most recent)\b", line(question)):
        return next((p for p, d in runs if d == prior), None), prior
    return next(iter(runs), (None, ""))


def sample(question, history):
    """A follow-up can reuse only the immediately preceding, explicit numeric series."""
    text = line(question)
    if found := _QUERY.fullmatch(text):
        try:
            values = natural.series(found[2])
        except ValueError:
            return None
    elif history and (found := _FOLLOW.fullmatch(text)):
        values = history[-1].get("sample", {}).get("values")
        if not values:
            return None
    else:
        return None
    return dict(kind="variance" if found[1] == "sample variance" else "mean", values=values)


def statistic(target, reply=None):
    """Only a complete numeric answer to the precise question can receive full marks."""
    title = "Sample variance" if target["kind"] == "variance" else "Mean"
    context = f"{title} for {target['values']}"
    number = None
    if reply is not None:
        label = "sample variance" if target["kind"] == "variance" else "(?:mean|average)"
        match = re.fullmatch(
            rf"(?:(?:the )?(?:{label}|answer) (?:is|=) )?(-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)\.?",
            reply.strip(),
            re.I,
        )
        if match:
            try:
                number = sources.loads(match[1])
            except ValueError:
                pass
    if number is not None:
        report = science.assess(dict(target, expected=number))
    else:
        try:
            report = quantitative.calculate(target["kind"], target["values"])
        except (ValueError, ArithmeticError):
            report = science.assess({})
            report["detail"] = "Check the number, range and precision of your observations."
    value = next((f["value"] for f in report.get("facts", []) if f["label"] == "Computed"), None)
    result = science.summarize([report])
    if reply is not None:
        result["text"] = reply
        if number is None:
            result["detail"] = (
                "The model did not supply a single numerical answer. The calculation covers only your sample."
            )
            result["coverage"]["unresolved"] += 1
            result["coverage"]["total"] += 1
            if result["verdict"] == "verified":
                result["verdict"] = "partial"
        if value is not None and (number is None or result["verdict"] == "failed"):
            result["correction"] = f"{title} = {value}"
    return dict(result, sample=target, context=context)


def grounded(reply, evidence, intent):
    """Compare a whole model answer only with the host's independently replayed score count."""
    count = evidence["receipt"].get("score_replays")
    claim = run_claims.count_claim(reply)
    if intent == "count" and re.fullmatch(r"(?:0|[1-9][0-9]{0,8})\.?", reply.strip()):
        claim = int(reply.strip().rstrip("."))
    summary = evidence.pop("text")
    evidence["expression"] = "Held-out score agreement"
    complete = count is not None and claim is not None
    if complete:
        evidence["checks"]["consistent"] = "passed" if claim == count else "failed"
        evidence["expression"] = f"Model count of {claim} against {count} replayed held-out scores"
    result = science.summarize([evidence], model_text=None if complete else reply)
    result.update(text=reply, grounding=intent, run_digest=evidence["run_digest"])
    if complete:
        result["detail"] = (
            "The model's count was compared with the independently verified score records. Validation applies to the entire run."
        )
    else:
        result["coverage"]["total"] += 1
        result["coverage"]["unresolved"] += 1
        result["detail"] = "The attached checks cover the experiment. The model's interpretation is unverified."
    if count is not None:
        result["context"] = f"RSI experiment · {evidence['run_digest'][:12]} · {count} held-out scores checked"
        if intent == "interpret" or claim != count:
            result["correction"] = summary if intent == "interpret" else f"{count} held-out scores were checked."
    return result


def include_claims(result, extra):
    """Include any other detected claims without extending their marks to the whole answer."""
    if not extra["claims"]:
        return result
    for item in extra["claims"]:
        if "checks" not in item:
            item["checks"] = claims.arithmetic_axes(item)
        result["claims"].append(item)
    if extra.get("catalog_digest"):
        result.update(catalog_digest=extra["catalog_digest"], asset_pins=extra["asset_pins"])
    for key, n in extra["coverage"].items():
        result["coverage"][key] += n
    result["checks"] = science.merge([result, extra])
    if extra["verdict"] == "failed":
        result["verdict"] = "failed"
    elif result["verdict"] != "failed" and "passed" in result["checks"].values():
        result["verdict"] = "partial"
    result["detail"] += " Additional claims are assessed individually."
    return result
