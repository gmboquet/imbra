"""Digest-pinned local evidence, reference text and structured observations."""

from __future__ import annotations

import csv
import hashlib
import io
import itertools
import json
import math
import os
import random
import re
import stat
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from pathlib import Path

from . import claims
from .vv import encode

KINDS = {"citation", "triple", "transform", "randomization"}
_ID = re.compile(r"[a-zA-Z][a-zA-Z0-9_-]{0,63}")
_DIGEST = re.compile("[0-9a-f]{64}")
_FILE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.(txt|csv|json)")
_NUMBER = re.compile(r"-?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,12})?(?:[eE][+-]?[0-9]{1,2})?")


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key.")
        result[key] = value
    return result


def _decimal(token):
    value = float(token)
    if not math.isfinite(value) or Decimal(token) != Decimal(str(value)):
        raise ValueError("The decimal cannot be represented without losing precision.")
    return value


def loads(raw):
    def invalid(_):
        raise ValueError("Numbers must be finite.")

    try:
        doc = json.loads(raw, object_pairs_hook=_unique, parse_constant=invalid, parse_float=_decimal)
        encode(doc)  # Also disallow overflows such as 1e999 and unpaired surrogates.
        return doc
    except (TypeError, ValueError, RecursionError, OverflowError, InvalidOperation) as exc:
        raise ValueError("Expected valid JSON with distinct keys and finite numbers.") from exc


def fields(obj, *names):
    if not isinstance(obj, dict) or set(obj) != set(names):
        raise ValueError("Expected exactly these fields — " + ", ".join(names) + ".")
    return obj


def _text(value, limit=160):
    if not isinstance(value, str) or not value.strip() or len(value) > limit or not value.isprintable():
        raise ValueError("Use short, nonempty, single-line labels.")
    return value


def _key(value):
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise ValueError("Invalid evidence identifier.")
    return value


def _read(root, filename, pin):
    if not isinstance(pin, str) or not _DIGEST.fullmatch(pin):
        raise ValueError("Provide the original SHA-256 digest.")
    directory = os.open(root, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        fd = os.open(filename, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=directory)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= 2**20:
                raise ValueError("Use a single regular evidence file up to 1 MiB.")
            raw = stream.read(2**20 + 1)
    finally:
        os.close(directory)
    if len(raw) != info.st_size or hashlib.sha256(raw).hexdigest() != pin:
        raise ValueError("Evidence changed. Check the independently recorded digest.")
    return raw.decode("utf-8")


class Catalog:
    """Only startup configuration grants access. No submitted text is a filesystem path."""

    def __init__(self, root: Path, digest: str):
        self.root = Path(root).expanduser().absolute()
        self.digest = digest
        self._doc()

    def _doc(self):
        data = fields(loads(_read(self.root, "catalog.json", self.digest)), "schema", "sources", "studies")
        if data["schema"] != "imbra.science/v1":
            raise ValueError("Unknown study catalog version.")
        sources = data["sources"]
        studies = data["studies"]
        if (
            not isinstance(sources, dict)
            or len(sources) > 64
            or not isinstance(studies, dict)
            or not 1 <= len(studies) <= 64
        ):
            raise ValueError("Use up to 64 sources and 1 to 64 studies.")
        for key, source in sources.items():
            _key(key)
            fields(source, "file", "sha256", "label")
            _text(source["label"])
            if not _FILE.fullmatch(_text(source["file"])) or not _DIGEST.fullmatch(_text(source["sha256"])):
                raise ValueError("Use pinned .txt, .json or .csv files directly beside the catalog.")
        for key, study in studies.items():
            _key(key)
            fields(study, "title", "claims")
            _text(study["title"])
            if not isinstance(study["claims"], list) or not 1 <= len(study["claims"]) <= 16:
                raise ValueError("A study needs 1 to 16 claims.")
        return data

    def menu(self):
        try:
            return [dict(id=k, title=v["title"]) for k, v in self._doc()["studies"].items()]
        except (OSError, ValueError):
            return []

    def inputs(self):
        return Sources(self.root, self._doc()["sources"])

    def select(self, key):
        data = self._doc()
        if _key(key) not in data["studies"]:
            raise ValueError("Choose a study from the approved catalog.")
        study = data["studies"][key]
        return study["claims"], Sources(self.root, data["sources"], study["title"])

    def current(self, digest, assets):
        if digest != self.digest:
            return False
        try:
            items = self._doc()["sources"]
            for key, pin in assets.items():
                source = items[key]
                if source["sha256"] != pin:
                    return False
                _read(self.root, source["file"], pin)
            return True
        except (OSError, ValueError, KeyError):
            return False


class Sources:
    def __init__(self, root, items, title=None):
        self.title = title
        self.root = root
        self.items = items
        self.pins = {}
        self.cache = {}
        self.references = []

    def get(self, key, locator, extension):
        source = self.items.get(_key(key))
        if not source or not source["file"].endswith(extension):
            raise ValueError("Missing source or wrong file type.")
        if key not in self.cache:
            self.cache[key] = _read(self.root, source["file"], source["sha256"])
            self.pins[key] = source["sha256"]
        self.references.append(dict(label=source["label"], sha256=source["sha256"], locator=locator))
        return self.cache[key]

    def table(self, key, locator="All rows"):
        reader = csv.reader(io.StringIO(self.get(key, locator, ".csv")), strict=True)
        header = next(reader, [])
        if not header or len(header) > 32 or len(set(header)) != len(header):
            raise ValueError("Expected unique CSV headings.")
        for label in header:
            _key(label)
        rows = []
        for row in reader:
            if len(rows) >= 2048 or len(row) != len(header) or any(not cell.strip() for cell in row):
                raise ValueError("Use a complete table with up to 2,048 records.")
            rows.append(dict(zip(header, row, strict=True)))
        if not rows:
            raise ValueError("No observations.")
        return rows

    def columns(self, claim):
        result = dict(claim)
        origins = set()
        used = set()
        for k in ("values", "observed", "predicted", "uncertainty", "storage", "influx", "outflux"):
            item = claim.get(k)
            if isinstance(item, dict):
                fields(item, "source", "column")
                name = _key(item["column"])
                key = _key(item["source"])
                if k != "storage":
                    origins.add(key)
                if (key, name) in used:
                    raise ValueError("Distinct measurements require separate columns.")
                used.add((key, name))
                rows = self.table(key, "Column " + name)
                if name not in rows[0]:
                    raise ValueError("Missing data column.")
                values = [_number(row[name]) for row in rows]
                if any(Fraction(str(float(q))) != q for q in values):
                    raise ValueError("Column precision exceeds the numerical checker limit.")
                result[k] = [float(q) for q in values]
        if len(origins) > 1:
            raise ValueError("Aligned columns must come from a single table.")
        return result


def _number(value):
    if type(value) not in (str, int, float) or not _NUMBER.fullmatch(str(value)):
        raise ValueError("Use finite decimal values, up to 15 integer and 12 fractional digits.")
    number = Fraction(str(value))
    if abs(number) >= 10**15 or number.denominator > 10**20:
        raise ValueError("Magnitude or precision exceeds the supported range.")
    return number


def _fact(label, value):
    return dict(label=label, value=str(value))


def _status(passed):
    return "passed" if passed else "failed"


def _citation(c, src):
    fields(c, "kind", "source", "line", "quote")
    line = c["line"]
    if type(line) is not int or line < 1:
        raise ValueError("Use a positive line number.")
    quote = _text(c["quote"], 600)
    lines = src.get(c["source"], f"Line {line}", ".txt").splitlines()
    ok = line <= len(lines) and quote == lines[line - 1]
    return dict(
        expression=f"Line {line} reads “{quote}”",
        checks=dict(sourced=_status(ok)),
        detail="Exact quotation matched the pinned text." if ok else "The specified line does not match the quotation.",
        facts=[_fact("Source line", line)],
        assumptions=["A quotation check does not authenticate the publication or establish its conclusions."],
    )


def _triple(c, src):
    keys = ("subject", "predicate", "object")
    fields(c, "kind", "source", *keys)
    target = tuple(_text(c[k]) for k in keys)
    graph = loads(src.get(c["source"], "Explicit graph records", ".json"))
    if not isinstance(graph, list) or not 1 <= len(graph) <= 512:
        raise ValueError("Use 1 to 512 explicit graph assertions.")
    counts = {True: 0, False: 0}
    for edge in graph:
        fields(edge, *keys, "positive")
        if type(edge["positive"]) is not bool:
            raise ValueError("Each edge requires a Boolean polarity.")
        if tuple(_text(edge[k]) for k in keys) == target:
            counts[edge["positive"]] += 1
    return dict(
        expression=" → ".join(target),
        checks=dict(
            sourced=_status(counts[True] > 0),
            consistent="unchecked" if not sum(counts.values()) else _status(not counts[False]),
        ),
        detail="Checked exact subject, relation, object and explicit counterclaims in the approved graph.",
        facts=[_fact("Supporting edges", counts[True]), _fact("Negative edges", counts[False])],
        assumptions=["Open world. The graph may omit evidence. Matching a record does not establish physical truth."],
    )


def _transform(c, src):
    fields(c, "kind", "source", "output", "column", "scale", "offset")
    name = _key(c["column"])
    scale, offset = _number(c["scale"]), _number(c["offset"])
    if name == "id" or c["source"] == c["output"]:
        raise ValueError("Choose separate input and output observations and a numeric value column.")

    def mapping(key):
        rows = src.table(key, "id and " + name)
        values = {row["id"]: _number(row[name]) for row in rows}
        if len(values) != len(rows):
            raise ValueError("Each record must have a unique id.")
        return values

    raw = mapping(c["source"])
    output = mapping(c["output"])
    if src.pins[c["source"]] == src.pins[c["output"]]:
        raise ValueError("Source and output must be distinct evidence.")
    expected = {k: v * scale + offset for k, v in raw.items()}
    mismatches = sum(expected.get(i) != output.get(i) for i in expected.keys() | output.keys())
    return dict(
        expression=f"Recompute {name} × {c['scale']} + {c['offset']} for each ID",
        checks=dict(
            sourced="passed", consistent=_status(raw.keys() == output.keys()), reproduced=_status(not mismatches)
        ),
        detail="Rebuilt the declared conversion from pinned input rows using exact rational arithmetic.",
        facts=[_fact("Inputs", len(raw)), _fact("Missing, extra or changed outputs", mismatches)],
        assumptions=["The check covers the selected column and ID set. Measurement accuracy is a separate question."],
    )


def _randomization(c, src):
    fields(c, "kind", "source", "seed", "treated", "alpha", "reject", "effect")
    rows = src.table(c["source"], "Randomized assignments and outcomes")
    n = len(rows)
    seed, m = c["seed"], c["treated"]
    alpha = _number(c["alpha"])
    if (
        type(seed) is not int
        or not 0 <= seed < 2**31
        or type(m) is not int
        or not 4 <= n <= 14
        or not 2 <= m <= n - 2
        or type(c["reject"]) is not bool
        or not 0 < alpha < 1
    ):
        raise ValueError("Use 4–14 randomized units, at least two per arm, and a valid seed and test decision.")
    rows.sort(key=lambda x: x["id"])
    if len(set(r["id"] for r in rows)) != n or any(r["treated"] not in ("0", "1") for r in rows):
        raise ValueError("Use distinct IDs and binary treatment assignments.")
    assignments = {i for i, r in enumerate(rows) if r["treated"] == "1"}
    if len(assignments) != m:
        raise ValueError("Incorrect treatment group size.")
    replay = set(random.Random(seed).sample(range(n), m))
    y = [_number(r["outcome"]) for r in rows]
    total = sum(y)

    def difference(indices):
        treated = sum(y[i] for i in indices)
        return treated / m - (total - treated) / (n - m)

    delta = difference(assignments)
    hits = sum(abs(difference(g)) >= abs(delta) for g in itertools.combinations(range(n), m))
    combinations = math.comb(n, m)
    p = Fraction(hits, combinations)
    comparison = f"{hits} / {combinations} {'<=' if c['reject'] else '>'} {alpha.numerator} / {alpha.denominator}"
    proof = claims.arithmetic(comparison)
    matches = assignments == replay
    return dict(
        expression="Two-sided randomization test of the sharp null of no individual effect",
        checks=dict(
            sourced="passed",
            reproduced=_status(matches),
            **claims.arithmetic_axes(proof),
            validation=_status(matches and delta == _number(c["effect"]) and (p <= alpha) == c["reject"]),
        ),
        detail="Replayed the seeded assignment and enumerated every allocation of the same size. The formal checks cover the p-value comparison only.",
        facts=[
            _fact("Observed mean difference", delta),
            _fact("Claimed difference", c["effect"]),
            _fact("Allocation matches seed", matches),
            _fact("Exact two-sided p", p),
            _fact("Checked inequality", comparison),
            _fact("Reject null at stated level", p <= alpha),
        ],
        assumptions=[
            *proof.get("assumptions", []),
            "Complete randomization, prespecified seed and endpoint, no interference and no missing outcomes are required.",
            "The evidence cannot establish that randomization preceded collection or generalize the result to another population.",
        ],
        **{k: proof[k] for k in ("program", "proof", "receipt")},
    )


def check(c, src):
    return {"citation": _citation, "triple": _triple, "transform": _transform, "randomization": _randomization}[
        c["kind"]
    ](c, src)


def demo(root: Path):
    """Generate a synthetic catalog with no externally sourced text or measurements."""
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    items = {}

    def asset(key, name, label, raw):
        (root / name).write_bytes(raw)
        items[key] = dict(file=name, label=label, sha256=hashlib.sha256(raw).hexdigest())

    quote = "Station A recorded three readings during the trial."
    asset("notes", "note.txt", "Synthetic field note", ("Trial 7\n" + quote + "\n").encode())
    edge = dict(subject="Station A", predicate="measures", object="temperature")
    asset("graph", "graph.json", "Synthetic graph", encode([dict(**edge, positive=True)]))
    asset("readings", "readings.csv", "Temperatures in °C", b"id,value\na,2\nb,4\nc,6\n")
    asset("kelvin", "kelvin.csv", "Temperatures in K", b"id,value\na,275.15\nb,277.15\nc,279.15\n")
    selected = set(random.Random(17).sample(range(8), 4))
    rows = [f"unit{i},{int(i in selected)},{int(i in selected) * 3}" for i in range(8)]
    asset("trial", "trial.csv", "Simulated two-arm trial", ("id,treated,outcome\n" + "\n".join(rows) + "\n").encode())
    cases = [
        dict(kind="citation", source="notes", line=2, quote=quote),
        dict(kind="triple", source="graph", **edge),
        dict(kind="transform", source="readings", output="kelvin", column="value", scale=1, offset=273.15),
        dict(kind="mean", values=dict(source="readings", column="value"), expected=4),
        dict(kind="randomization", source="trial", seed=17, treated=4, alpha=0.05, reject=True, effect=3),
    ]
    doc = encode(
        dict(
            schema="imbra.science/v1",
            sources=items,
            studies={
                "field": dict(title="Synthetic field evidence and randomized trial", claims=cases),
                "challenge": dict(
                    title="Synthetic trial with a wrong claim", claims=[cases[0], dict(cases[-1], effect=9)]
                ),
            },
        )
    )
    (root / "catalog.json").write_bytes(doc)
    return hashlib.sha256(doc).hexdigest()
