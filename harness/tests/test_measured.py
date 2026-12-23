"""Measured transfer unit checks. No model downloads or external study data."""

import pytest

from imbra.rsi.measured import run


def test_invalid_data_source_is_rejected_before_collection(tmp_path):
    with pytest.raises(ValueError, match="source"):
        run(tmp_path, tmp_path, 7, "local.py", False, lambda _: None)


def test_measured_refuses_reused_directory(tmp_path):
    (tmp_path / "checkpoint").write_text("prior")
    with pytest.raises(ValueError, match="fresh"):
        run(tmp_path, tmp_path, 3, "synthetic", True, lambda _: None)
    assert (tmp_path / "checkpoint").read_text() == "prior"


def test_synthetic_field_integrity():
    pytest.importorskip("numpy")
    from imbra.rsi.measured.observations import collect

    windows, meta = collect("synthetic", 17)
    assert len(windows) == len(meta["tasks"]) == 24
    assert meta["data"] == "synthetic"
    assert meta == collect("synthetic", 17)[1]
    assert meta["extraction"] != collect("synthetic", 18)[1]["extraction"]
    for f in range(8):
        held = {row["source"] for row in meta["tasks"] if row["task"] // 3 == f}
        fitting = {row["source"] for row in meta["tasks"] if row["task"] // 3 != f}
        assert held and not held.intersection(fitting)


def test_projected_update_and_independent_regrade():
    np = pytest.importorskip("numpy")
    from imbra.rsi.measured.engine import modelat, proposals, split, train
    from imbra.rsi.measured.observations import collect
    from imbra.rsi.measured.scoring import score
    from imbra.rsi.measured.validation import _check_state, _utility

    windows, _ = collect("synthetic", 45)
    cache = dict(orig=np.random.default_rng(10).normal(size=(72, 16)), R=np.eye(16), G=np.eye(72), nz=np.ones(72))
    fit, held = split(2)
    state = train(cache, 30, 2, [windows[i] for i in fit])
    _check_state(state, 2)
    from imbra.rsi.measured.engine import labels

    decoded = {name: proposals(cache, modelat(state, name), 30, 0, 2) for name in labels()}
    actual = score(2, state, decoded, windows)
    for name in ("D8S", "Z0S"):
        rows = [r for r in actual if r["label"] == name and r["decode"] == "sample"]
        for i, t in enumerate(held):
            expected = _utility(windows[t], state[name + "_words"], decoded[name][i, :48])
            assert rows[i]["utility"] == pytest.approx(expected, abs=1e-10)
    state["D8S_theta"][3 * held[0], 1] = 1
    with pytest.raises(ValueError, match="Held field"):
        _check_state(state, 2)


def test_malformed_operator_fails_closed():
    pytest.importorskip("numpy")
    from imbra.rsi.measured.validation import _apply

    with pytest.raises(ValueError, match="operand"):
        _apply([1], (0, 0, -1))
    with pytest.raises(ValueError, match="operation"):
        _apply([1], (8, 0, 0))
