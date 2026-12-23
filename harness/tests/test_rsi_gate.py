"""Acceptance, audit-only, evidence integrity and compulsory real verifier paths."""

import hashlib

import pytest

from imbra.rsi import experiment, geolean, vv


def pair():
    return [dict(id=key, observed=y, expected=y, tolerance=1e-10) for key, y in (("student", 0.75), ("base", 0.5))]


def test_gate_includes_equal_limits():
    stats = vv.compare(pair(), ["student", "base"], vv.Policy(min_score=0.75, min_gain=0.25, min_win_rate=1))
    assert stats["gain"] == 0.25 and stats["failed_limits"] == [] and stats["wins"] == 1


@pytest.mark.parametrize(
    "invalid",
    [{}, {"min_score": float("nan")}, {"mode": "skip"}, {"min_gain": 1.01}, {"min_win_rate": True}, {"min_gain": -1.1}],
)
def test_no_empty_or_soft_bypass(invalid):
    with pytest.raises(ValueError):
        vv.certify({}, vv.Policy(**invalid))


def test_completeness():
    for rows in [[], pair()[::-1], pair()[:1], pair() * 2]:
        with pytest.raises(ValueError):
            vv.compare(rows, ["student", "base"], vv.Policy())
    for key, value in [("expected", float("inf")), ("tolerance", 0.001), ("observed", -0.01)]:
        rows = pair()
        rows[1][key] = value
        with pytest.raises(ValueError):
            vv.compare(rows, ["student", "base"], vv.Policy())


def test_fail_closed_without_lean(monkeypatch, tmp_path):
    monkeypatch.setenv("IMBRA_LEAN", str(tmp_path / "missing"))
    with pytest.raises(ValueError, match="Lean"):
        geolean.check(pair())


def test_digest_required_and_modified_evidence_blocked(tmp_path):
    file = tmp_path / "student.npz"
    file.write_bytes(b"checkpoint")
    manifest = tmp_path / "manifest.json"
    manifest.write_bytes(vv.encode(experiment.inventory(tmp_path)))
    digest = experiment.sha(manifest)
    file.write_bytes(b"altered")
    with pytest.raises(ValueError, match="contents"):
        experiment.verify(tmp_path, digest, print)
    manifest.write_bytes(vv.encode(experiment.inventory(tmp_path)))
    with pytest.raises(ValueError, match="digest"):
        experiment.verify(tmp_path, digest, print)
    file.unlink()
    file.symlink_to(manifest)
    with pytest.raises(ValueError, match="regular"):
        experiment.inventory(tmp_path)


def test_real_scicert_rejects_false_observations():
    pytest.importorskip("scicert.language.v1.compiler")
    rows = pair()
    assert len(vv._scicert(rows)) == 2
    rows[0]["observed"] = 0.6
    with pytest.raises(ValueError, match="SciCert"):
        vv._scicert(rows)


def test_real_gates_compare_and_audit():
    pytest.importorskip("scicert.language.v1.compiler")
    try:
        geolean._compiler()
    except ValueError:
        pytest.skip("Needs Lean 4.24")
    for policy, eligible in [(vv.Policy(), True), (vv.Policy(mode="audit"), False), (vv.Policy(min_gain=0.5), False)]:
        result, files = vv.certify({"field": (pair(), ["student", "base"])}, policy, backend="scicert")
        assert result["eligible"] is eligible
        assert result["scicert_replays"] == result["geolean"]["checked"] == 2
        assert hashlib.sha256(files["Check.lean"]).hexdigest() == result["geolean"]["proof_sha256"]
        assert bool(result["failed_limits"]) == (policy.min_gain > 0.25)

def test_independent_exact_replay_accepts_boundary_and_rejects_disagreement():
    rows = pair()
    rows[0].update(observed=0.5, expected=0.5 + 2**-40, tolerance=2**-40)
    receipt = vv._exact(rows)[0]
    assert int(receipt["difference"]) == -int(receipt["inputs"]["tolerance"])
    rows[0]["tolerance"] = 2**-41
    with pytest.raises(ValueError, match="Exact agreement"):
        vv.certify({"field": (rows, ["student", "base"])}, vv.Policy())


def test_replay_never_downgrades_a_legacy_protocol(monkeypatch):
    from imbra.rsi import checkers
    monkeypatch.setattr(checkers, "scicert_available", lambda: False)
    for plan in ({}, {"backend": "scicert"}):
        with pytest.raises(ValueError, match="separately installed"):
            experiment.backend_for(plan)
    with pytest.raises(ValueError, match="Unknown"):
        experiment.backend_for({"backend": "unchecked"})
    assert experiment.backend_for({"backend": "public"}) == "public"
