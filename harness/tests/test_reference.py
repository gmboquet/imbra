"""A synthetic field log exercises offline citation binding and failures."""

import hashlib

import pytest

from imbra.rsi import reference, sources
from imbra.rsi.vv import encode

_QUOTE = "The synthetic gauge recorded 14 samples."
_METADATA = dict(title="Synthetic field log", authors=["Group A", "Group B"], year=2026, identifier="local:log-7")
_CLAIM = dict(kind="reference", source="log", page=2, quote=_QUOTE, **_METADATA)
_RECORD = dict(**_METADATA, pages=["Trial 7", "Readings\r\n" + _QUOTE + "\r\nEnd of trial"])


def _source(tmp_path, data):
    pin = hashlib.sha256(data).hexdigest()
    (tmp_path / "log.json").write_bytes(data)
    return sources.Sources(tmp_path, {"log": dict(label="Synthetic record", file="log.json", sha256=pin)})


def test_pinned_page_and_scope(tmp_path):
    data = encode(_RECORD)
    src = _source(tmp_path, data)
    result = reference.check(_CLAIM, src)
    assert result["checks"] == dict(sourced="passed", consistent="passed")
    assert src.pins == {"log": hashlib.sha256(data).hexdigest()}
    assert src.references == [dict(label="Synthetic record", sha256=src.pins["log"], locator="Page 2")]
    scope = " ".join(result["assumptions"])
    assert "publication status" in scope and "inference" in scope


@pytest.mark.parametrize(
    "changes",
    [
        {"title": "Synthetic Field Log"},
        {"authors": ["Group B", "Group A"]},
        {"authors": ["Group A"]},
        {"year": 2025},
        {"identifier": "local:log-8"},
        {"page": 1},
        {"page": 3},
        {"quote": _QUOTE[:-1]},
        {"quote": _QUOTE + " "},
        {"quote": _QUOTE.lower()},
    ],
)
def test_no_mark_on_partial_reference_match(tmp_path, changes):
    result = reference.check(dict(_CLAIM, **changes), _source(tmp_path, encode(_RECORD)))
    assert result["checks"] == dict(sourced="failed", consistent="failed")


@pytest.mark.parametrize(
    "changes",
    [
        {"kind": "citation"},
        {"source": "../log"},
        {"page": True},
        {"page": 0},
        {"page": -1},
        {"page": "2"},
        {"quote": " "},
        {"quote": "Readings\n" + _QUOTE},
        {"quote": "x" * 601},
        {"sourced": "passed"},
    ],
)
def test_strict_claim_fields(tmp_path, changes):
    src = _source(tmp_path, encode(_RECORD))
    with pytest.raises(ValueError):
        reference.check(dict(_CLAIM, **changes), src)
    assert src.references == []


@pytest.mark.parametrize(
    "bad",
    [
        {"authors": "Group A"},
        {"authors": []},
        {"authors": ["Group A", 0]},
        {"authors": ["A"] * 65},
        {"year": True},
        {"year": 2026.0},
        {"year": -1},
        {"identifier": ""},
        {"identifier": "log 7"},
        {"title": None},
    ],
)
def test_validate_metadata_on_both_sides(tmp_path, bad):
    with pytest.raises(ValueError):
        reference.check(dict(_CLAIM, **bad), _source(tmp_path, encode(_RECORD)))
    with pytest.raises(ValueError):
        reference.check(_CLAIM, _source(tmp_path, encode(dict(_RECORD, **bad))))


@pytest.mark.parametrize(
    "bad", [{"pages": "page"}, {"pages": []}, {"pages": ["A", _QUOTE, None]}, {"pages": ["A"] * 4097}, {"extra": True}]
)
def test_reject_incomplete_or_ambiguous_records(tmp_path, bad):
    with pytest.raises(ValueError):
        reference.check(_CLAIM, _source(tmp_path, encode(dict(_RECORD, **bad))))


def test_pin_survives_no_substitution_or_duplicate_keys(tmp_path):
    data = encode(_RECORD)
    src = _source(tmp_path, data)
    (tmp_path / "log.json").write_bytes(data + b" ")
    with pytest.raises(ValueError, match="Evidence changed"):
        reference.check(_CLAIM, src)
    assert not src.references
    with pytest.raises(ValueError):
        reference.check(_CLAIM, _source(tmp_path, b'{"year":2026,' + data[1:]))


def test_registry_requires_approved_evidence_and_retains_locator(tmp_path):
    from imbra.rsi import science

    assert science.assess(_CLAIM)["checks"] == {"sourced": "unavailable"}
    source = _source(tmp_path, encode(_RECORD))
    report = science.assess(_CLAIM, source)
    assert science.summarize([report])["verdict"] == "verified"
    assert report["sources"] == source.references
    report = science.assess(dict(_CLAIM, year=2025), source)
    assert science.summarize([report])["verdict"] == "failed"
    assert len(report["sources"]) == 1
