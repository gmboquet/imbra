"""The package must reject an unverified finite batch even on a host without Lean."""

import hashlib
import math
from pathlib import Path

import pytest

from imbra.rsi import geolean

ROW = dict(id="matched", observed=0.5, expected=0.25, tolerance=0.25)


@pytest.mark.parametrize("value", [True, None, "0", -1, -0.001, math.inf, math.nan])
def test_agreement_requires_finite_nonnegative_scores(value):
    for key in ("observed", "expected", "tolerance"):
        with pytest.raises(ValueError, match="finite nonnegative"):
            geolean.check([{**ROW, key: value}])


def test_batch_constraints():
    for rows in ([], [ROW] * 2, [dict(ROW, id="")], [ROW] * 257):
        with pytest.raises(ValueError):
            geolean.check(rows)


def test_missing_compiler_never_counts_as_success(monkeypatch, tmp_path):
    monkeypatch.setenv("IMBRA_LEAN", str(tmp_path / "missing"))
    with pytest.raises(ValueError, match="Install Lean"):
        geolean.check([ROW])


def test_modified_module_rejected_before_compile(monkeypatch, tmp_path):
    monkeypatch.setattr(geolean, "__file__", str(tmp_path / "geolean.py"))
    (tmp_path / "lean").mkdir()
    (tmp_path / "lean" / "Finite.lean").write_text("theorem unchecked : False := by sorry")
    with pytest.raises(ValueError, match="hash mismatch"):
        geolean.check([ROW])


@pytest.mark.parametrize("response", ["", "'rowAgreement' depends on axioms: [sorryAx]", "warning: unused proof"])
def test_unproved_output_rejected(monkeypatch, response):
    monkeypatch.setattr(geolean, "_compiler", lambda: Path("unused"))
    messages = iter(["Lean (version 4.24.0, test)", "", response])
    monkeypatch.setattr(geolean, "_run", lambda *args: next(messages))
    with pytest.raises(ValueError, match="proof evidence"):
        geolean.check([ROW])


def test_exact_encoding_binds_each_field():
    original, sha, failures = geolean._samples([ROW])
    assert not failures and ", 4, 2, 1, 1⟩" in original
    for k, v in (("id", "second"), ("observed", 0.25), ("expected", 0.5), ("tolerance", 1)):
        samples, digest, _ = geolean._samples([{**ROW, k: v}])
        assert samples != original and digest != sha


def test_lean_proves_both_directions_and_rejects_one_failure(tmp_path, monkeypatch):
    try:
        compiler = geolean._compiler()
    except ValueError:
        pytest.skip("Install Lean 4.24.0 to exercise the proof compiler.")
    if not geolean._run(compiler, tmp_path, "--version").startswith("Lean (version 4.24.0,"):
        pytest.skip("The optional GeoLean verifier needs Lean 4.24.0.")

    # A source beside untrusted results must have no influence on the proof.
    (tmp_path / "GeoLean").mkdir()
    (tmp_path / "GeoLean" / "Finite.lean").write_text("not a Lean module")
    monkeypatch.setenv("LEAN_PATH", str(tmp_path))
    monkeypatch.chdir(tmp_path)
    user_id = "test row\n#exit"
    reverse = dict(ROW, id=user_id, observed=0.25, expected=0.5)
    result = geolean.check([ROW, reverse])
    assert result["checked"] == result["passed"] == 2
    source = result["proof_source"]
    assert user_id not in source and "certified.sound" in source
    assert hashlib.sha256(source.encode()).hexdigest() == result["proof_sha256"]
    assert result["axioms"] == ["propext", "Quot.sound"]
    with pytest.raises(ValueError, match="1 of 2 rows outside tolerance"):
        geolean.check([ROW, dict(reverse, tolerance=math.nextafter(0.25, 0.0))])
