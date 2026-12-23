"""Transfer protocol, optional numerical and compiler integration checks."""

import json
import sys
from pathlib import Path

import pytest

from imbra.rsi.interventions import driver


def test_history_ranges():
    assert driver.history_ids(0, 32) == list(range(32))
    assert driver.history_ids(321, 2) == [321, 322]
    for seed, count in ((-1, 1), (0, 0), (1, 33), (True, 2), (1, False), (0, 1.0)):
        with pytest.raises(ValueError):
            driver.history_ids(seed, count)


def test_frozen_inputs_must_be_complete_and_unchanged(tmp_path):
    root = tmp_path.resolve()
    target = root / "weights"
    target.write_bytes(b"student")
    records = driver.freeze(root, "training-freeze.json", [target])
    assert driver.verify(root, records, {"weights"}) is None
    with pytest.raises(ValueError, match="Incomplete"):
        driver.verify(root, records, {"weights", "panels"})
    target.write_bytes(b"another student")
    with pytest.raises(ValueError, match="changed"):
        driver.verify(root, records)
    with pytest.raises(ValueError, match="Incomplete"):
        driver.verify(root, {})


def test_manifest_does_not_follow_links(tmp_path):
    folder = tmp_path.resolve() / "observations"
    folder.mkdir()
    other = tmp_path.resolve() / "other"
    other.write_text("unrelated")
    (folder / "weights").symlink_to(other)
    for item in ("weights", "../other", str(other)):
        with pytest.raises(ValueError):
            driver.verify(folder, {item: driver.digest(other)})


def test_incomplete_decoder_coverage(tmp_path):
    (tmp_path / "predict").mkdir()
    (tmp_path / "predict/15.json").write_text(json.dumps({"checks": [], "predictions": []}))
    with pytest.raises(ValueError, match="Incomplete"):
        driver.check_decode(tmp_path, [15])


def test_study_includes_optional_workers():
    sources = driver.code_pins()
    assert {"train.py", "decode.py", "grade.py", "collect.py", "core.py", "audit.py", "labs.py", "decoder.py"} == {
        Path(p).name for p in sources
    }


def numerical_requirements():
    pytest.importorskip("numpy")
    pytest.importorskip("scipy")


def test_independent_panels_and_formula_bounds():
    numerical_requirements()
    import numpy as np

    from imbra.rsi.interventions.workers import audit, labs

    for held, fields, size in ((False, range(4), 192), (True, range(3, 6), 1024)):
        for field in fields:
            panel = labs.labs(5, field, size, held)
            raw, exact, binary, _ = audit.panel(5, field, held)
            np.testing.assert_array_equal(raw, panel["raw"])
            np.testing.assert_array_equal(binary, panel["binary"])
            np.testing.assert_allclose(exact, panel["exact"], atol=1e-12, rtol=0)
    with pytest.raises(ValueError):
        labs.labs(1, 1, 192, held=True)
    with pytest.raises(ValueError):
        audit.execute(raw, [-1, 10, 1])
    with pytest.raises(ValueError):
        audit.execute(raw, [1, 17, 0])


def test_compiler_receipt_round_trip_and_rejection(monkeypatch):
    numerical_requirements()
    cc = pytest.importorskip("scicert.language.v1.compiler")
    from imbra.rsi.interventions.workers import core

    bodies = [[0, 16, 1], [4, 13, 2], [5, 12, 3], [0, 14, 1]]
    inputs = [[-3, 3, 2, 1], [6, -4, 1, 2]]
    pin = driver.backend_pin("scicert")
    assert driver.check_backend(pin) == "scicert"
    assert driver.check_backend({"backend": "scicert", **pin}) == "scicert"
    checked = core.certified(bodies, inputs)
    assert checked["results"] == [["6", "3", "3", "-3"], ["10", "10", "20", "-4"]]
    assert checked["receipt"]["outcome"] == "SUCCESS"
    with pytest.raises(ValueError, match="Invalid formula"):
        core.source([[4, 16, 1]] + bodies[1:])
    monkeypatch.setattr(cc, "replay_source", lambda *a, **k: {})
    with pytest.raises(ValueError, match="replay failed"):
        core.certified(bodies, inputs)


def test_backend_choice_and_legacy_runs_do_not_fall_back(monkeypatch):
    monkeypatch.setitem(sys.modules, "scicert.language.v1", None)
    public = {"backend": "public", **driver.backend_pin("public")}
    assert driver.check_backend(public, "public") == "public"
    for invalid in (
        {},
        {"backend": "public"},
        {"backend": "unknown"},
        {**public, "replay_sha256": "changed"},
        {**public, "compiler_sha256": "extra"},
        {**public, "backend": "scicert"},
    ):
        with pytest.raises(ValueError):
            driver.check_backend(invalid)
    legacy = {"compiler_sha256": "legacy"}
    with pytest.raises(ValueError, match="differs from the experiment"):
        driver.check_backend(legacy, "public")
    for protocol in (legacy, {**legacy, "backend": "scicert"}):
        with pytest.raises(ValueError, match="separately installed"):
            driver.check_backend(protocol)


def predictions(root):
    (root / "predict").mkdir()
    (root / "core").mkdir()
    ledger = [[0, 16, 1], [4, 13, 2], [5, 12, 3], [0, 14, 1]]
    rows = [
        dict(
            arm=arm,
            g=g,
            goal=goal,
            d=d,
            ledger=ledger[:g],
            bodies=dict(student=[4, 10, 2], latest=ledger[g - 1], empty_teacher=[0, 11, 1]),
        )
        for arm in "ABCDZ"
        for goal in (0, 1)
        for g in (1, 2, 4)
        for d in (3, 4, 5)
    ]
    (root / "predict/17.json").write_text(json.dumps(dict(predictions=rows)))


def test_exact_program_coverage_and_tamper_rejection(tmp_path, monkeypatch):
    numerical_requirements()
    monkeypatch.setitem(sys.modules, "scicert.language.v1", None)
    from imbra.rsi.interventions.workers import audit, core

    predictions(tmp_path)
    core.validate(tmp_path, 17)
    assert len(list((tmp_path / "core").iterdir())) == 10
    info = driver.check_core(tmp_path, [17])
    assert info["backend"] == "public"
    assert info["typed_programs"] == info["public_replays"] == 10
    assert info["test_inputs"] == 10 * (192 * 4 + 1024 * 3) * 12
    core.recheck(tmp_path, 17)
    receipt = tmp_path / "core/17A0.json"
    data = receipt.read_bytes()
    row = json.loads(data)
    assert row["results"][0][:4] == [[3, 1], [3, 4], [3, 2], [-3, 1]]
    assert row["program"]["output"] == "rational"
    assert row["program"]["operations"]["16"] == "absolute-gap"
    assert 0 < row["unique_inputs"] < row["test_inputs"]
    for altered in (
        dict(result_sha256=["0" * 64, *row["result_sha256"][1:]]),
        dict(panels=row["panels"][:-1]),
        dict(backend="scicert"),
        dict(extra=False),
        dict(results=row["results"][:-1]),
        dict(max_err=float("nan")),
    ):
        receipt.write_text(json.dumps({**row, **altered}, sort_keys=True, separators=(",", ":")))
        with pytest.raises(ValueError, match="Altered"):
            core.recheck(tmp_path, 17)
    receipt.write_bytes(data)
    original = audit.panel

    def changed(history, field, held):
        panel = original(history, field, held)
        if held and field == 5:
            panel[0][0][-1, -1] += 1
        return panel

    monkeypatch.setattr(audit, "panel", changed)
    with pytest.raises(ValueError, match="Altered"):
        core.recheck(tmp_path, 17)


def test_exact_check_detects_simulator_error_outside_probes(tmp_path, monkeypatch):
    numerical_requirements()
    from imbra.rsi.interventions.workers import core

    predictions(tmp_path)
    original = core.values

    def changed(xs, body):
        values = original(xs, body)
        values[10] += 1
        return values

    monkeypatch.setattr(core, "values", changed)
    with pytest.raises(ValueError, match="disagree"):
        core.validate(tmp_path, 17)


def test_exact_types_and_bounded_references():
    numerical_requirements()
    from imbra.rsi.interventions.workers import core

    valid = [[0, 10, 2]] * 4
    for invalid in (
        valid[:3],
        valid * 28,
        [[True, 10, 0], *valid],
        [[0, 10.0, 0], *valid],
        [[4, 10, 0], *valid],
        [*valid, [0, 10, 8]],
        [*valid, [-1, 10, 2]],
        [*valid, [0, 17, 1]],
    ):
        with pytest.raises(ValueError, match="Invalid formula"):
            core.typed(invalid)


def test_exact_vectors_avoid_integer_overflow():
    numerical_requirements()
    import numpy as np

    from imbra.rsi.interventions.workers import core

    a = np.array([2**62, -5, 3, 0], dtype=np.int64)
    b = np.array([-9, 0, 6, -1], dtype=np.int64)
    one = np.ones_like(a)
    for op in range(10, 17):
        num, den = core.rational((a, one), op, (b, one))
        for x, y, n, d in zip(a, b, num, den, strict=True):
            exact = core.scalar([int(x), int(y), 0, 0], [[0, op, 1]])[0]
            assert (n, d) == (exact.numerator, exact.denominator)
    bodies = [[i, 12, i] for i in (0, 4, 5, 6, 7)]
    result = core.exact_receipt(17, "17A0", bodies, core.lab_inputs(17))
    assert result["results"][0][-1] == [3**32, 1]


def test_predictions_only_reference_visible_ledger_entries(tmp_path):
    numerical_requirements()
    from imbra.rsi.interventions.workers import core

    predictions(tmp_path)
    path = tmp_path / "predict/17.json"
    payload = path.read_text()
    for role, index in (("student", 5), ("empty_teacher", 4), ("latest", 4)):
        predictions_doc = json.loads(payload)
        predictions_doc["predictions"][0]["bodies"][role] = [index, 10, 0]
        path.write_text(json.dumps(predictions_doc))
        with pytest.raises(ValueError, match="Invalid formula"):
            list(core.programs(tmp_path, 17))
