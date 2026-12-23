"""Conservative extraction of checkable propositions from ordinary conversation.

Match complete clauses. Unmatched clauses alongside claims count against
coverage. Neither a model nor this parser can request an action or a path.
"""

from __future__ import annotations

import re
from decimal import Decimal

from . import formal, sources

_NUMBER = r"[+−-]?(?:[0-9]{1,32}(?:\.[0-9]{1,32})?|\.[0-9]{1,32})(?:[eE][+-]?[0-9]{1,3})?"
_ARRAY = r"\[[^][]+\]"
_EQUAL = r"(?:is (?:equal to |equivalent to )?|equals? (?:to )?|=)"
_TOLERANCE = rf" (?:within|with (?:a )?tolerance of|±) ({_NUMBER})"
_STAT = r"(?:sample variance|(?:arithmetic |sample )?mean|average)"
_SUMMARY = re.compile(rf"(?:(?:the|a) )?({_STAT}) (?:of|for) (.+?)\s*{_EQUAL}\s*({_NUMBER})(?:{_TOLERANCE})?", re.I)
_SUMMARY_AFTER = re.compile(rf"(?:for|given) (.+?), (?:the )?({_STAT})\s*{_EQUAL}\s*({_NUMBER})(?:{_TOLERANCE})?", re.I)
_INTERVAL = re.compile(
    rf"(?:the )?({_NUMBER})% (?:confidence interval|CI) (?:for|of) ({_ARRAY})\s*{_EQUAL}\s*"
    rf"\[({_NUMBER}), ?({_NUMBER})\]{_TOLERANCE}",
    re.I,
)
_TEST = re.compile(
    rf"(?:a |the )?two[- ]sided (?:one[- ]sample )?t[- ]test (?:of|for|on) ({_ARRAY}) "
    rf"(does not reject|fails? to reject|rejects?) (?:a |the )?mean (?:of |=[ ]?)({_NUMBER}) "
    rf"at (?:alpha|α) ?=? ?({_NUMBER})",
    re.I,
)
_OBSERVATIONS = re.compile(
    rf"(?:the )?predictions ({_ARRAY}) match (?:the )?observations ({_ARRAY}) within uncertaint(?:y|ies) ({_ARRAY})",
    re.I,
)
_DECAY = re.compile(
    rf"exponential decay from ({_NUMBER}) at rate ({_NUMBER}) after time ({_NUMBER}) gives? ({_NUMBER}){_TOLERANCE}",
    re.I,
)
_BALANCE = re.compile(rf"storage ({_ARRAY}) with inflows? ({_ARRAY}) and outflows? ({_ARRAY}){_TOLERANCE}", re.I)
_DIFFUSION = re.compile(
    rf"diffusion with ([0-9]{{1,3}}) cells, diffusivity ({_NUMBER}),? and time ({_NUMBER}){_TOLERANCE}", re.I
)


def _number(token):
    if not re.fullmatch(_NUMBER, token):
        raise ValueError("Use decimal numbers.")
    token = token.replace("−", "-").removeprefix("+")
    token = re.sub(r"^(-?)\.", r"\g<1>0.", token)
    return sources.loads(token)


def series(text):
    """Read decimal lists with the same precision requirements as structured checks."""
    body = text.strip()
    if body.startswith("[") and body.endswith("]"):
        body = body[1:-1].strip()
    elif re.search(r"[0-9],[0-9]{3}\b", body):
        raise ValueError("Separate observations with comma-space or put them in brackets.")
    tokens = re.split(r"\s*,\s*(?:and\s+)?|\s+and\s+", body, flags=re.I)
    if not 1 <= len(tokens) <= 64:
        raise ValueError("Use 1 to 64 observations.")
    return [_number(t) for t in tokens]


def _quantitative(text):
    match = _SUMMARY.fullmatch(text)
    if match or (match := _SUMMARY_AFTER.fullmatch(text)):
        name, data, value, tol = match.groups()
        if match.re is _SUMMARY_AFTER:
            data, name = name, data
        kind = "variance" if name.lower() == "sample variance" else "mean"
        result = dict(kind=kind, values=series(data), expected=_number(value))
        if tol:
            result["tolerance"] = _number(tol)
        return result
    if m := re.fullmatch(rf"({_NUMBER}) (?:is )?the ({_STAT}) (?:of|for) (.+)", text, re.I):
        kind = "variance" if m[2].lower() == "sample variance" else "mean"
        return dict(kind=kind, values=series(m[3]), expected=_number(m[1]))
    if m := re.fullmatch(rf"({_ARRAY}) (?:has|have) (?:a |an )?({_STAT}) of ({_NUMBER})", text, re.I):
        kind = "variance" if m[2].lower() == "sample variance" else "mean"
        return dict(kind=kind, values=series(m[1]), expected=_number(m[3]))
    if m := _INTERVAL.fullmatch(text):
        percent = Decimal(str(_number(m[1]))) / 100
        return dict(
            kind="confidence",
            values=series(m[2]),
            level=sources.loads(str(percent)),
            lower=_number(m[3]),
            upper=_number(m[4]),
            tolerance=_number(m[5]),
        )
    if m := _TEST.fullmatch(text):
        return dict(
            kind="hypothesis",
            values=series(m[1]),
            reject=m[2].lower().startswith("reject"),
            null=_number(m[3]),
            alpha=_number(m[4]),
        )
    if m := _OBSERVATIONS.fullmatch(text):
        return dict(kind="observations", predicted=series(m[1]), observed=series(m[2]), uncertainty=series(m[3]))
    if m := _DECAY.fullmatch(text):
        return dict(
            kind="decay",
            initial=_number(m[1]),
            rate=_number(m[2]),
            time=_number(m[3]),
            expected=_number(m[4]),
            tolerance=_number(m[5]),
        )
    if m := _BALANCE.fullmatch(text):
        return dict(
            kind="balance", storage=series(m[1]), influx=series(m[2]), outflux=series(m[3]), tolerance=_number(m[4])
        )
    if m := _DIFFUSION.fullmatch(text):
        return dict(
            kind="diffusion", cells=int(m[1]), diffusivity=_number(m[2]), time=_number(m[3]), tolerance=_number(m[4])
        )
    return None


_WORDS = {
    "meter": "m",
    "centimeter": "cm",
    "millimeter": "mm",
    "kilometer": "km",
    "hour": "h",
    "second": "s",
    "minute": "min",
    "day": "day",
    "gram": "g",
    "kilogram": "kg",
    "liter": "L",
    "milliliter": "mL",
    "joule": "J",
    "newton": "N",
    "watt": "W",
    "pascal": "Pa",
    "volt": "V",
    "ampere": "A",
}
_ALIAS = re.compile(r"\b(" + "|".join(_WORDS) + r")s?\b", re.I)
_ARITHMETIC = re.compile(r"[-.0-9+*/×÷−=<>≤≥() ]{1,384}")
_FORMULA = re.compile(r"[-.0-9+*/×·÷−=^μµΩA-Za-z() ]{1,384}")
_SYMBOLS = re.compile(r"[μµΩA-Za-z]+")
_DERIVATIVE = re.compile(r"(?:(?:the )?derivative (?:of|in x of) |d/dx ?)(.+)", re.I)
_DIMS = re.compile(r"(.+) and (.+) (?:have the same dimensions|dimensionally equivalent)", re.I)
_RELATION = re.compile(r" (?:is |are )?(?:equal to|equivalent to|the same as|equals?|converts? to|is) ", re.I)


def _notation(text):
    text = _ALIAS.sub(lambda m: _WORDS[m[1].lower()], text)
    return re.sub(" per ", "/", text, flags=re.I).replace("²", "^2").replace("³", "^3")


def _formula(text):
    kind = None
    if m := _DIMS.fullmatch(text):
        kind, text = "dimensions", f"{m[1]} = {m[2]}"
    elif m := _DERIVATIVE.fullmatch(text):
        kind, text = "derivative", m[1]
        text = re.sub(r" with respect to x\b", "", text)
    elif m := re.fullmatch(r"(?:the )?(dimensions|identity|equation|conversion):? (.+)", text, re.I):
        kind = {"dimensions": "dimensions", "identity": "identity", "conversion": "units"}.get(m[1].lower())
        text = m[2]

    text = _RELATION.sub(" = ", text)
    if not kind and _ARITHMETIC.fullmatch(text) and any(c in text for c in "=<>≤≥"):
        return dict(kind="arithmetic", expression=text)
    if text.count("=") != 1:
        return None
    text = _notation(text)
    if not _FORMULA.fullmatch(text):
        return None
    symbols = set(_SYMBOLS.findall(text))
    if not symbols:
        return None
    if symbols <= {"x", "y", "z"} and kind in {None, "identity", "derivative"}:
        # Keep adjacent coefficients explicit. Avoid guessing the scope of a denominator.
        if "/" not in text:
            text = re.sub(r"(?<=[0-9])(?=[xyz])", "*", text)
        return dict(kind=kind or "identity", expression=text)
    if kind in {None, "units", "dimensions"} and all(s.translate(formal._SIGNS) in formal._UNITS for s in symbols):
        return dict(kind=kind or "units", expression=text)
    return None


_MARK = r"\[([a-zA-Z][a-zA-Z0-9_-]{0,63})#([1-9][0-9]{0,6})\]"
_QUOTE = r'(?:"([^"]+)"|“([^”]+)”)'
_LINE = re.compile(rf"{_MARK} (.+)")
_QUOTED = re.compile(rf"(?:does |according to )?{_MARK}(?:,| (?:says?|reads?))? {_QUOTE}[.?]?", re.I)
_TRAILING = re.compile(rf"{_QUOTE} {_MARK}[.?]?")


def _citation(line):
    # Quotes are evidence. Keep punctuation and interior whitespace exactly as sent.
    if m := _QUOTED.fullmatch(line):
        key, n, quote = m[1], m[2], m[3] or m[4]
    elif m := _TRAILING.fullmatch(line):
        key, n, quote = m[3], m[4], m[1] or m[2]
    elif m := _LINE.fullmatch(line):
        key, n, quote = m[1], m[2], m[3]
    else:
        return None
    return dict(kind="citation", source=key, line=int(n), quote=quote)


_INTRO = re.compile(
    r"^(?:please |(?:can|could|would) you (?:please )?)?"
    r"(?:(?:check|verify|prove|confirm|show|tell me|review)(?: that| whether| if)?(?:: | ))?"
    r"(?:(?:is|are|does|do) (?:it true that )?)?",
    re.I,
)
_BOUNDARY = re.compile(
    r"[.!?](?=\s|$)|;|,? but |,? (?=(?:so|therefore|which|because) )"
    r"|,? and (?=(?:(?:the )?(?:mean|average|sample variance|derivative)|this|that|thus|therefore) )",
    re.I,
)
_BULLET = re.compile(
    r"^(?:[*•] |- (?=(?i:the |check |verify |is |does |do |mean |sample |average |derivative |convert ))|[0-9]{1,3}[.)] )"
)
_INLINE = re.compile(r"(?<!\S)(?:\*\*([^*]+)\*\*|\x60([^\x60]+)\x60|\$([^$]+)\$)(?=\s|[.,?]|$)")


def _clauses(text, model):
    for line in text.splitlines():
        line = _BULLET.sub("", line.strip())
        if not line:
            continue
        if line.startswith("/"):
            # Model command lines are reviewed separately by science.model_checks.
            if not model:
                yield {}, False
            continue
        if citation := _citation(line):
            yield citation, True
            continue
        line = _INLINE.sub(lambda m: m[1] or m[2] or m[3], " ".join(line.split()))
        # Only split joined equations when both operands have their own equality.
        # "and" within a list of observations is part of the same proposition.
        if line.count("=") > 1:
            parts = re.split(r" and ", line, flags=re.I)
            if all("=" in part for part in parts):
                line = ";".join(parts)
        for clause in _BOUNDARY.split(line):
            clause = clause.strip()
            if not clause:
                continue
            if len(clause) > 1200:
                yield {}, False
                continue
            body = _INTRO.sub("", clause)
            if re.match(r"^is ", clause, re.I):
                if m := re.fullmatch(rf"((?:the )?{_STAT} (?:of|for) {_ARRAY}) ({_NUMBER})", body, re.I):
                    body = f"{m[1]} is {m[2]}"
            wrapped = re.fullmatch(r"(?:the )?(?:answer|result|calculation) (?:is|gives) (.+)", body, re.I)
            if wrapped:
                body = wrapped[1]
            try:
                task = _quantitative(body) or _formula(body)
            except ValueError:
                task = {}
            plain = (
                _ARITHMETIC.fullmatch(body) and not wrapped and not (_ARITHMETIC.fullmatch(clause) and clause != line)
            )
            yield task or {}, task is not None and not plain


_UNIT = r"[A-Za-zμµΩ]+(?:\^-?[0-6])?"
_COMPOUND = rf"{_UNIT}(?: ?[*/·×÷] ?{_UNIT})*"
_CONVERT = re.compile(r"(?:convert|express|what is|what's) (.+?) (?:into|to|in) (.+)", re.I)
_HOW_MANY = re.compile(r"how many (.+?) (?:are there in|is|are|in) (.+)", re.I)


def conversion(text: str) -> dict | None:
    """Propose an exact SI conversion. The ordinary units check must verify both sides."""
    body = _INTRO.sub("", " ".join(text.split())).rstrip("?.")
    if len(body) > 300:
        return None
    if m := _CONVERT.fullmatch(body):
        source, target = m.groups()
    elif m := _HOW_MANY.fullmatch(body):
        target, source = m.groups()
    else:
        return None
    source, target = _notation(source), _notation(target)
    if not (re.fullmatch(rf"{_NUMBER} ?{_COMPOUND}", source) and re.fullmatch(_COMPOUND, target)):
        return None
    try:
        left, right = formal._Parser(f"{source} = {target}", units=True).equation()
        da, a = formal._quantity(left)
        db, b = formal._quantity(right)
        if da != db:
            return None
        ratio = a / b
        result = f"{ratio} {target}" if ratio.denominator == 1 else f"({ratio}) * ({target})"
        expression = f"{source} = {result}"
        # A proposed conversion must fit the verifier's token and magnitude bounds, too.
        _, converted = formal._Parser(expression, units=True).equation()
        if formal._quantity(converted) == (da, a):
            return dict(kind="units", expression=expression)
    except (ValueError, ArithmeticError):
        pass
    return None


def extract(text: str, *, model: bool = False, arithmetic: bool = False) -> list[dict] | None:
    """Parse mixed science messages. Leave bare arithmetic to the exact chat path."""
    tasks = []
    found = False
    for task, matched in _clauses(text, model):
        tasks.append(task)
        found |= matched or (arithmetic and task.get("kind") == "arithmetic")
    if not found:
        return None
    if not model and len(tasks) > 16:
        return tasks[:15] + [{}]
    return tasks
