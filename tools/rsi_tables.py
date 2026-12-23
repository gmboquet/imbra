"""Read local experiment summaries without loading programs, model files or individual trials."""

from __future__ import annotations

import csv
import hashlib
import io
import os
import re
import stat
from contextlib import contextmanager
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from itertools import islice
from pathlib import Path


@dataclass(frozen=True)
class Table:
    path: str
    group: str
    # Each series is a CSV column (or a sum of disjoint counts), a label and a unit.
    series: tuple[tuple[str, str, str], ...]
    select: tuple[tuple[str, str], ...] = ()


def interval(estimate, lower, upper, unit="fraction"):
    return ((estimate, "Difference", unit), (lower, "Lower bound", unit),
            (upper, "Upper bound", unit))


POWER = (("power", "Detection power", "fraction"), ("histories", "Histories", "histories"))
PERCENT = "percentage points"

# Keep the original scales. In particular the retention and field studies already
# express rates in percent, whereas the statistical power tables use fractions.
TABLES = {
    "local-rsi": (
        "Researcher revisions",
        "Pass rates by panel and editor. Replication contrasts pair independent training histories.",
        Table("replication/results.csv", "Replication · {engine} · {left} − {right}", (
            ("difference", "Yield difference", "fraction"),
            ("repeat_difference", "Repeat difference", "fraction"),
            ("win", "Wins", "histories"), ("win+loss+tie", "Paired histories", "histories"),
            ("adjusted", "Adjusted probability", "fraction"))),
        Table("result/primary24.csv", "{panel} · {left} − {right}",
              interval("delta", "l95", "h95") + (("n", "Cases", "cases"), ("blocks", "Blocks", "blocks"))),
        Table("result/summary.csv", "{panel} · {model}", (
            ("rate", "Pass rate", "fraction"), ("passed", "Passed", "cases"), ("n", "Cases", "cases"))),
    ),
    "invent": (
        "Scientific method invention",
        "Intervention confirmation compares D with each reference on the same cases. The randomization panels measure detection power separately.",
        Table("interventions/confirmation/contrasts.csv", "Confirmation · D − {reference}",
              interval("mean", "low", "high") + (
                  ("higher+tied+lower", "Paired histories", "histories"),
                  ("D_only+other_only+both+neither", "Cases", "cases"),
                  ("D_only", "D only", "cases"), ("other_only", "Reference only", "cases"))),
        Table("interventions/confirmation/rates.csv", "Confirmation · {method}", (
            ("correct", "Correct", "fraction"), ("wrong", "Wrong", "fraction"),
            ("inconclusive", "Inconclusive", "fraction"))),
        Table("randomization/paired.csv", "Power · {panel} · {left} − {right}",
              interval("mean", "lo95", "hi95"), (("metric", "power"),)),
    ),
    "self-edit": (
        "Self-editing researchers",
        "Forecast success before and after continued learning. Gains compare percentages. The laboratory panels measure inherited detection power.",
        Table("recursion/intensive/confirmation/contrasts.csv",
              "Confirmation · {metric} · {arm}96 − {other}",
              interval("estimate", "lo95", "hi95", PERCENT) + (
                  ("pos+tied+neg", "Paired histories", "histories"),),
              (("other", "G1|R96|C96"), ("metric", "pre|post|back|gain|algorithm_gain"))),
        *(Table("recursion/intensive/confirmation/means.csv", "Confirmation · {metric} · {arm}",
                (("G1", "Generation 1", unit), ("G96", "Generation 96", unit)),
                (("metric", metrics),)) for metrics, unit in (
                    ("pre|post|back", "%"), ("gain|algorithm_gain", PERCENT))),
        Table("statistics/aggregate.csv", "{panel} · {method}", (
            ("power", "Detection power", "fraction"), ("cases", "Cases", "cases")),
            (("method", "[ABCDR]_(1|10)_inherited|initial|specialist"),)),
        Table("statistics/comparisons.csv", "Power · {panel} · {left} − {right}",
              interval("delta", "lo95", "hi95"),
              (("left", "D_10_inherited"), ("metric", "power"))),
    ),
    "weights": (
        "Inherited weights and search",
        "Three-call trials, pooled across replications. WSM refers to weights, search and method changes. Differences compare paired detection power.",
        Table("trials/pooled-paired.csv", "{panel} · {positive} − {negative}",
              interval("delta", "lo", "hi") + (
                  ("positive_count+tied_count+negative_count", "Paired histories", "histories"),),
              (("positive", "D_12_WSM_3"), ("metric", "power"))),
        Table("trials/pooled-metrics.csv", "{panel} · {method}", POWER, (
            ("method", "[ABCDR]_(1|6|12)_WSM_3|D_12_(none|W|S|M|WS|WM|SM)_3|unchanged|specialist_3|latent"),)),
    ),
    "retention": (
        "Learning which changes to keep",
        "Final paired differences compare learned selection with fixed selection. The curves use each task’s own success measure and generation.",
        Table("effects.csv", "{study} · {arm} · learned − fixed", interval("delta", "low", "high", PERCENT)),
        Table("overview.csv", "{panel} · {measure} · {arm} · G{g} · {learned}",
              (("score", "Score", "%"),), (("learned", "[01]"),)),
    ),
    "descendants": (
        "Teaching successive generations",
        "Generation 48. Compare evolving and fixed authors within each test regime, student generation and feedback course. The common course uses shared feedback.",
        Table("quantity/factorial/effects.csv", "{regime} · {stage} · {course} · {arm} · G{age} · evolving − fixed",
              interval("pp", "lo", "hi", PERCENT) + (
                  ("win", "Wins", "histories"), ("loss", "Losses", "histories")),
              (("contrast", "r-f"), ("age", "48"))),
        Table("quantity/factorial/rates.csv", "{regime} · {stage} · {course} · {arm} · G{age} · {author}",
              (("rate", "Success", "%"),), (("age", "48"), ("author", "r|f"))),
    ),
    "language-fields": (
        "Language and field transfer",
        "Compare C with each control on matched and extrapolation splits. Challenge panels use a separate grammar control.",
        Table("range-effects.csv", "Panel {panel} · {split} · C − {control}",
              (("C", "C", "%"), ("baseline", "Control", "%")) + interval("difference", "lo", "hi", PERCENT)),
        Table("extrapolation/controls/coverage.csv", "Panel {branch} · range transfer",
              (("n", "Cases per split", "cases"),), (("subset", "all"),)),
        *(Table(folder + "/contrasts.csv", f"Challenge {panel} · {{control}} − grammar720",
                (("percent", "Success", "%"), ("n", "Passed", "cases")) +
                interval("minus_grammar720", "lo", "hi", PERCENT))
          for panel, folder in enumerate(("challenge", "challenge2"), 1)),
        *(Table(folder + "/official/totals.csv", f"Challenge {panel} · {{control}}",
                (("n", "Cases", "cases"),), (("field", "all"),))
          for panel, folder in enumerate(("challenge", "challenge2"), 1)),
    ),
    "training-study": (
        "Proposal review training",
        "Mean individual Brier scores across each complete panel. Lower scores indicate better forecasts. Differences use family-adjusted intervals.",
        Table("results/primary/contrasts.csv", "{study} · {left} − {right}",
              interval("delta", "lo_family", "hi_family", "Brier") + (("clusters", "Clusters", "clusters"),)),
        Table("results/primary/metrics.csv", "{study} · {arm}", (
            ("brier", "Brier score", "Brier"), ("accuracy", "Accuracy", "fraction"),
            ("n", "Proposals", "proposals")), (("review", "single_mean"), ("source", "all"))),
    ),
    "evidence": (
        "Evidence and measurement comparisons",
        "Mean absolute errors and paired differences by survey. Negative differences indicate smaller errors. Footprints and cells have different denominators.",
        Table("grader/A_paired.csv", "{survey} · {new} − {reference}",
              interval("mae_difference_ms", "low95_ms", "high95_ms", "ms") +
              (("footprints", "Footprints", "footprints"), ("n_paired_seeds", "Paired seeds", "seeds")),
              (("new", "[A-Za-z0-9_]+"),)),
        Table("grader/A_summary.csv", "{survey} · {method}", (
            ("mae_ms", "Mean absolute error", "ms"), ("cells", "Cells", "cells"),
            ("footprints", "Footprints", "footprints")), (("method", "[A-Za-z0-9_]+"),)),
    ),
}

_MAX_BYTES = 256 * 1024
_MAX_METRICS = 500
_LABEL = re.compile(r"[\w][\w .+·-]{0,47}")
_NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")
_SCALES = {"fraction": 1, "Brier": 1, "%": 100, PERCENT: 100, "ms": 2**53 - 1}
_LABELS = {"learned": {"0": "fixed", "1": "learned"}, "author": {"r": "evolving", "f": "fixed"}}


@contextmanager
def _directory(path: Path, parent=None):
    """Open each directory relative to a held descriptor, refusing links even during renames."""
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open("." if parent is not None else "/", flags, dir_fd=parent)
    try:
        for part in path.parts:
            if part == "/":
                continue
            if part == "..":
                raise ValueError("Unexpected parent component")
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def _read(root, path):
    source = Path(path)
    with _directory(source.parent, root) as folder:
        fd = os.open(source.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
        with os.fdopen(fd, "rb") as file:
            info = os.fstat(file.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size > _MAX_BYTES:
                raise ValueError("Expected a small regular file")
            data = file.read(_MAX_BYTES + 1)
    if len(data) > _MAX_BYTES or b"\0" in data:
        raise ValueError("Invalid table")
    rows = csv.DictReader(io.StringIO(data.decode("utf-8-sig"), newline=""), strict=True)
    header = rows.fieldnames or []
    if not header or len(header) != len(set(header)) or len(header) > 64:
        raise ValueError("Invalid headings")
    return rows


def _number(raw: str, unit: str):
    if not raw or len(raw) > 48 or not _NUMBER.fullmatch(raw):
        raise ValueError("Invalid number")
    value = Decimal(raw)
    if unit not in _SCALES:
        if value < 0 or value > 2**53 - 1 or value != value.to_integral_value():
            raise ValueError("Invalid count")
        return int(value)
    if not -_SCALES[unit] <= value <= _SCALES[unit] or (value and not float(value)):
        raise ValueError("Invalid scale")
    return float(value)


def _metrics(table, row):
    if None in row or None in row.values():
        raise ValueError("Unexpected column count")
    if any(not re.fullmatch(pattern, row[key]) for key, pattern in table.select):
        return []
    labels = {}
    for key in re.findall(r"{(\w+)}", table.group):
        label = row[key].strip()
        if not _LABEL.fullmatch(label):
            raise ValueError("Invalid group")
        labels[key] = _LABELS.get(key, {}).get(label, label)
    group = table.group.format_map(labels)
    if len(group.encode("utf-16-le")) > 512:
        raise ValueError("Group too long")
    result = []
    for columns, name, unit in table.series:
        value = sum(_number(row[key], unit) for key in columns.split("+"))
        if value > 2**53 - 1:
            raise ValueError("Total too large")
        if unit in ("fraction", "%", "Brier", "ms") and value < 0 and not (
                "difference" in name.lower() or name.endswith("bound")):
            raise ValueError("Unexpected negative rate or error")
        result.append(dict(name=name, group=group, value=value, unit=unit))
    return result


def _card(root, family, path):
    title, description, *tables = TABLES[family]
    metrics, warnings = [], []
    facts = [{"label": "Experiment", "value": family}, {"label": "Comparison", "value": description}]
    for table in tables:
        count = 0
        try:
            for index, row in enumerate(_read(root, table.path)):
                if index >= 4096:
                    raise ValueError("Too many rows")
                values = _metrics(table, row)
                if len(metrics) + len(values) > _MAX_METRICS:
                    raise ValueError("Too many metrics")
                if values:
                    metrics.extend(values)
                    count += 1
            if not count:
                raise ValueError("No comparable results")
        except (OSError, KeyError, ValueError, InvalidOperation, csv.Error):
            warnings.append(f"Missing or incomplete results in {table.path}.")
        if count:
            facts.append({"label": table.path, "value": f"{count} selected rows"})
    key = hashlib.sha256(os.fsencode(path)).hexdigest()[:16]
    return dict(id=f"{family}-{key}", title=title, kind="experiment",
                status="partial" if warnings else "recorded", facts=facts, metrics=metrics,
                steps=[], warnings=list(dict.fromkeys(warnings)))


def _family(name):
    return next((key for key in TABLES if name == key or name.startswith(key + "-")), None)


def discovery_cards(root: Path) -> list[dict]:
    """Read a single family or the immediate experiment directories under a discovery root."""
    path = root.absolute()
    try:
        with _directory(path) as directory:
            family = _family(path.name)
            if family:
                return [_card(directory, family, path)]
            with os.scandir(directory) as entries:
                names = sorted(e.name for e in islice(entries, 1024) if _family(e.name))
            cards = []
            for name in names[:24]:
                try:
                    with _directory(Path(name), directory) as child:
                        cards.append(_card(child, _family(name), path / name))
                except OSError:
                    continue
            return cards
    except (OSError, ValueError):
        return []
