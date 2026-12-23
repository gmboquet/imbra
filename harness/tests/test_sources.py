"""Check study claims against synthetic, independently pinned source bytes."""

import hashlib
import json

import pytest

from imbra.rsi import sources


def sha(data):
    return hashlib.sha256(data).hexdigest()


@pytest.fixture
def catalog(tmp_path):
    root = tmp_path / "field"
    digest = sources.demo(root)
    assert digest == sha((root / "catalog.json").read_bytes())
    return sources.Catalog(root, digest)


def replace_asset(catalog, key, raw):
    """Simulate an operator changing one asset and publishing new external pins."""
    file = catalog.root / "catalog.json"
    doc = json.loads(file.read_bytes())
    entry = doc["sources"][key]
    (catalog.root / entry["file"]).write_bytes(raw)
    entry["sha256"] = sha(raw)
    file.write_text(json.dumps(doc))
    return sources.Catalog(catalog.root, sha(file.read_bytes()))


def case(catalog, kind):
    study, src = catalog.select("field")
    return next(claim for claim in study if claim["kind"] == kind), src


def test_demo_records_only_consulted_evidence(catalog):
    assert {s["id"] for s in catalog.menu()} == {"field", "challenge"}
    claim, src = case(catalog, "citation")
    assert sources.check(claim, src)["checks"] == {"sourced": "passed"}
    assert src.pins == {"notes": sha((catalog.root / "note.txt").read_bytes())}
    assert src.references[0]["sha256"] == src.pins["notes"]
    assert src.references[0]["locator"] == "Line 2"
    assert catalog.current(catalog.digest, src.pins)
    assert not catalog.current("0" * 64, src.pins)
    assert not catalog.current(catalog.digest, {"notes": "0" * 64})
    (catalog.root / "note.txt").write_text("Changed")
    assert not catalog.current(catalog.digest, src.pins)
    with pytest.raises(ValueError):
        sources.check(claim, catalog.select("field")[1])


def test_stale_catalog_and_unknown_ids(catalog):
    for key in ("../field", "notes", "file.csv", "", None):
        with pytest.raises(ValueError):
            catalog.select(key)
    file = catalog.root / "catalog.json"
    file.write_bytes(file.read_bytes() + b" ")
    assert catalog.menu() == []
    assert not catalog.current(catalog.digest, {})
    with pytest.raises(ValueError):
        catalog.select("field")


@pytest.mark.parametrize("name", ["../outside.txt", "/absolute.txt", "folder/file.txt", "data.py"])
def test_no_paths_or_executable_files(catalog, name):
    file = catalog.root / "catalog.json"
    doc = json.loads(file.read_bytes())
    doc["sources"]["notes"]["file"] = name
    file.write_text(json.dumps(doc))
    with pytest.raises(ValueError):
        sources.Catalog(catalog.root, sha(file.read_bytes()))


@pytest.mark.parametrize("link", ["symlink", "hardlink"])
def test_same_bytes_through_link_rejected(catalog, link):
    claim, src = case(catalog, "citation")
    file = catalog.root / "note.txt"
    other = file.rename(catalog.root.parent / "original.txt")
    if link == "symlink":
        file.symlink_to(other)
    else:
        file.hardlink_to(other)
    with pytest.raises((OSError, ValueError)):
        sources.check(claim, src)
    assert src.references == []


@pytest.mark.parametrize(
    "data",
    [
        '{"x":1,"x":1}',
        '{"nested":{"a":1,"a":0}}',
        "NaN",
        "Infinity",
        "1e999",
        "1e-999",
        "100000000000.000001",
        '"\\ud800"',
    ],
)
def test_no_ambiguous_json(data):
    with pytest.raises(ValueError):
        sources.loads(data)


def test_quote_checks_whole_specified_line(catalog):
    c, src = case(catalog, "citation")
    for altered in (dict(c, line=1), dict(c, line=999), dict(c, quote=c["quote"][:-1])):
        assert sources.check(altered, src)["checks"]["sourced"] == "failed"
    for invalid in (dict(c, line=True), dict(c, source="graph"), dict(c, verified=True)):
        with pytest.raises(ValueError):
            sources.check(invalid, src)


@pytest.mark.parametrize(
    ("polarity", "support", "consistent"),
    [
        ([True], "passed", "passed"),
        ([False], "failed", "failed"),
        ([True, False], "passed", "failed"),
        ([], "failed", "unchecked"),
    ],
)
def test_graph_matches_exact_triples_and_explicit_counterclaims(catalog, polarity, support, consistent):
    c, _ = case(catalog, "triple")
    edge = {k: c[k] for k in ("subject", "predicate", "object")}
    graph = [dict(edge, subject="Station B", positive=True), *(dict(edge, positive=p) for p in polarity)]
    cat = replace_asset(catalog, "graph", json.dumps(graph).encode())
    assert sources.check(c, cat.select("field")[1])["checks"] == {"sourced": support, "consistent": consistent}


def test_graph_requires_boolean_polarity(catalog):
    graph = json.loads((catalog.root / "graph.json").read_bytes())
    graph[0]["positive"] = 1
    cat = replace_asset(catalog, "graph", json.dumps(graph).encode())
    with pytest.raises(ValueError):
        sources.check(*case(cat, "triple"))


def test_transform_joins_by_id_and_recomputes_outputs(catalog):
    cat = replace_asset(catalog, "kelvin", b"id,value\nc,279.15\nb,277.15\na,275.15\n")
    c, src = case(cat, "transform")
    assert sources.check(c, src)["checks"] == {"sourced": "passed", "consistent": "passed", "reproduced": "passed"}
    assert set(src.pins) == {"kelvin", "readings"}
    assert sources.check(dict(c, offset=273), src)["checks"]["reproduced"] == "failed"
    cat = replace_asset(cat, "kelvin", b"id,value\na,275.15\nb,277.15\n")
    decisions = sources.check(*case(cat, "transform"))["checks"]
    assert decisions["reproduced"] == decisions["consistent"] == "failed"


def test_transform_cannot_compare_input_to_alias(catalog):
    file = catalog.root / "catalog.json"
    doc = json.loads(file.read_bytes())
    doc["sources"]["kelvin"] = doc["sources"]["readings"]
    file.write_text(json.dumps(doc))
    with pytest.raises(ValueError):
        cat = sources.Catalog(catalog.root, sha(file.read_bytes()))
        c, src = case(cat, "transform")
        sources.check(dict(c, scale=1, offset=0), src)


@pytest.mark.parametrize(
    "raw", [b"id,value\na,1\na,2", b"id,value,value\na,1,2", b"id,value\na,", b"id,value\na,1,2", b"id,value\n"]
)
def test_invalid_csv_cannot_be_reproduced(catalog, raw):
    cat = replace_asset(catalog, "readings", raw)
    with pytest.raises(ValueError):
        sources.check(*case(cat, "transform"))


def test_aligned_columns_and_decimal_precision(catalog):
    c, src = case(catalog, "mean")
    assert src.columns(c)["values"] == [2, 4, 6]
    with pytest.raises(ValueError):
        src.columns(dict(predicted=c["values"], observed=dict(source="kelvin", column="value")))
    cat = replace_asset(catalog, "readings", b"id,value\na,100000000000.000001\n")
    with pytest.raises(ValueError):
        cat.select("field")[1].columns(c)


def test_assignment_replay_and_effect_are_separate_from_p_value_proof(catalog, monkeypatch):
    monkeypatch.setattr(sources.claims, "_lean", lambda proof: "passed")
    monkeypatch.setattr(sources.claims, "_scicert", lambda program, truth: ("passed" if truth else "failed", {}))
    c, src = case(catalog, "randomization")
    checked = sources.check(c, src)
    assert set(checked["checks"].values()) == {"passed"}
    assert {fact["label"]: fact["value"] for fact in checked["facts"]}["Exact two-sided p"] == "1/35"
    changed = sources.check(dict(c, effect=9), src)["checks"]
    assert changed["lean"] == changed["scicert"] == changed["reproduced"] == "passed"
    assert changed["validation"] == "failed"
    incorrect = sources.check(dict(c, reject=False), src)["checks"]
    assert incorrect["lean"] == incorrect["scicert"] == incorrect["validation"] == "failed"
    seed = sources.check(dict(c, seed=1), src)["checks"]
    assert seed["reproduced"] == seed["validation"] == "failed"


@pytest.mark.parametrize("content", [b"", b"\xff", b" " * (2**20 + 1)], ids=["empty", "invalid-utf8", "oversize"])
def test_reject_invalid_assets_even_with_matching_pin(catalog, content):
    cat = replace_asset(catalog, "notes", content)
    claim, src = case(cat, "citation")
    with pytest.raises(ValueError):
        sources.check(claim, src)
    assert not src.pins
    assert not cat.current(cat.digest, {"notes": sha(content)})


def test_missing_column_is_not_an_empty_observation(catalog):
    c, src = case(catalog, "mean")
    with pytest.raises(ValueError):
        src.columns(dict(c, values=dict(source="readings", column="missing")))


@pytest.mark.parametrize("key,value", [("treated", 3), ("alpha", 0), ("seed", True), ("reject", 1)])
def test_randomization_rejects_invalid_design(catalog, key, value):
    c, src = case(catalog, "randomization")
    with pytest.raises(ValueError):
        sources.check(dict(c, **{key: value}), src)


def test_replay_exact_randomization_decision_with_installed_verifiers(catalog):
    from imbra.rsi import checkers, claims, geolean

    try:
        geolean._compiler()
    except ValueError:
        pytest.skip("Needs Lean 4.24")
    result = sources.check(*case(catalog, "randomization"))
    assert set(result["checks"].values()) == {"passed"}
    if checkers.scicert_available():
        from scicert.language.v1 import compiler

        assert result["receipt"] == compiler.replay_source(result["program"].encode(), result["receipt"], inputs={})
    else:
        assert "scicert" not in result["checks"] and not result["receipt"]
        assert claims.NO_REPLAY in result["assumptions"]
    assert "arithmeticClaim" in result["proof"]
