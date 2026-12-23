"""Acceptance proofs must survive replay and cover every study and threshold."""

import hashlib
import json
from dataclasses import asdict
from fractions import Fraction

import pytest

from imbra import __version__
from imbra.rsi import claims, experiment, geolean, run_certificate, vv


def _rows(ids, values):
    return [dict(id=k, observed=x, expected=x, tolerance=1e-10) for k, x in zip(ids, values, strict=True)]


def _study(values, policy):
    ids = [str(i) for i in range(len(values))]
    rows = _rows(ids, values)
    stats = vv.compare(rows, ids, policy)
    assert not stats["failed_limits"]
    return run_certificate._scaled(rows, stats, policy)


def test_binary_inputs_and_thresholds_are_not_display_decimals():
    study = _study([0.6, 0.5, 0.7, 0.5], vv.Policy(min_score=0.4, min_gain=0.01))
    assert Fraction(study["student"][0], study["scale"]) == Fraction(0.6)
    assert Fraction(study["min_gain"], study["scale"]) == Fraction(0.01)
    assert Fraction(study["min_score"], study["scale"]) != Fraction("0.4")


@pytest.mark.parametrize("change", [dict(mode="audit"), dict(eligible=False), dict(failures=["measured.gain"])])
def test_no_policy_proof_for_a_blocked_or_audit_run(tmp_path, monkeypatch, change):
    result = dict(digest="0" * 64, eligible=True, mode="enforce", failures=[])
    monkeypatch.setattr(experiment, "verify", lambda *_: result | change)
    with pytest.raises(ValueError, match="eligible"):
        run_certificate.build(tmp_path, result["digest"])


@pytest.mark.parametrize("backend", ["lean", "scicert"])
def test_every_policy_verifier_is_required(monkeypatch, backend):
    study = _study([0.5, 0.25], vv.Policy())
    monkeypatch.setattr(claims, "_lean", lambda *_: "unavailable" if backend == "lean" else "passed")
    monkeypatch.setattr(
        claims, "_scicert", lambda *_: ("failed", {}) if backend == "scicert" else ("passed", {"test": True})
    )
    with pytest.raises(ValueError, match="acceptance policy"):
        run_certificate._policy({"measured": study})


def test_exact_aggregates_cannot_pass_through_rounding_or_an_invented_win():
    pytest.importorskip("scicert.language.v1.compiler")
    # The ordinary floating-point gate accepts a binary mean rounded up to the minimum.
    rounded = _study([0.1, 0, 0.2, 0], vv.Policy(min_score=0.15000000000000002))
    with pytest.raises(ValueError, match="SciCert"):
        run_certificate._policy({"measured": rounded})
    tie = _study([0.75, 0.75], vv.Policy())
    with pytest.raises(ValueError, match="SciCert"):
        run_certificate._policy({"measured": dict(tie, wins=1, win_rate=tie["scale"])})


@pytest.mark.parametrize("backend", ["public", "scicert"])
def test_both_studies_are_proved_and_receipts_replay(tmp_path, monkeypatch, backend):
    if backend == "scicert":
        compiler = pytest.importorskip("scicert.language.v1.compiler")
    try:
        geolean._compiler()
    except ValueError:
        pytest.skip("Install Lean 4.24.0 to check the generated proofs.")
    policy = vv.Policy(min_score=0.5, min_gain=-0.125, min_win_rate=0.5)
    plan = dict(
        version=__version__,
        backend=backend,
        checkpoint=experiment.FILES,
        revision=experiment.SNAPSHOT,
        quick=True,
        seed=2,
        data="synthetic",
        study="full",
        histories=2,
        policy=asdict(policy),
        comment="Untrusted private note",
    )
    (tmp_path / "protocol.json").write_bytes(vv.encode(plan))
    measured = dict(
        seed=2,
        data="synthetic",
        streams=2,
        weight_audits=26,
        readings=40,
        windows=5,
        training_examples=8,
        extreme_targets=0,
    )
    interventions = dict(histories=[2, 3], audits=dict(public_replays=20), counts=dict(held_labs=6144))
    for name, summary, values in [
        ("measured", measured, [0.75, 0.5] * 8),
        ("interventions", interventions, [0.75, 0.5, 0.25, 0.75]),
    ]:
        base = tmp_path / name
        base.mkdir()
        (base / "summary.json").write_bytes(vv.encode(summary))
        rows = _rows(experiment.ids(name, plan), values)
        monkeypatch.setattr(getattr(experiment, name), "evidence", lambda _, rows=rows, **kwargs: rows)
    _, artifacts = experiment.assess(tmp_path, plan, lambda _: None)
    for filename, data in artifacts.items():
        (tmp_path / filename).write_bytes(data)
    manifest = tmp_path / "manifest.json"
    manifest.write_bytes(vv.encode(experiment.inventory(tmp_path)))
    digest = experiment.sha(manifest)

    files = run_certificate.build(tmp_path, digest)
    assert "manifest.json" not in files
    assert all(b"Untrusted private note" not in data for data in files.values())
    assert all(files[k] == v for k, v in artifacts.items())
    assert hashlib.sha256(files["GeoLean/Finite.lean"]).hexdigest() == geolean.MODULE_SHA256
    assert files["GeoLean/LICENSE"] and files["GeoLean/NOTICE"]
    assert len(json.loads(files["receipts.json"])) == 20
    witness = json.loads(files["Policy.json"])
    assert witness["run_sha256"] == digest and witness["policy"] == plan["policy"]
    assert witness["studies"]["interventions"]["wins"] == 1
    assert witness["studies"]["measured"]["wins"] == 8
    if backend == "public":
        assert not any(name.endswith(".sci") for name in files)
        assert "Policy.receipt.json" not in files
        assert json.loads(files["Policy.json"])["backend"] == "public"
        from imbra.rsi import run_claims
        report = run_claims.answer(tmp_path, digest, "How many checks passed?")
        assert report["checks"] == {"lean": "passed", "validation": "passed"}
        assert "20 held-out scores" in report["text"]
        assert report["receipt"]["example"]["schema"] == "imbra.integer-agreement/v1"
        assert "SciCert" not in report["detail"] and not report["program"]
    else:
        receipt = json.loads(files["Policy.receipt.json"])
        assert compiler.replay_source(files["Policy.sci"], receipt, inputs={}) == receipt
    proof = files["Policy.lean"].decode()
    assert "measuredPolicy ∧ interventionsPolicy" in proof
    assert claims._lean(proof) == "passed"
    (tmp_path / "observations.json").write_text("[]")
    with pytest.raises(ValueError, match="manifest"):
        run_certificate.build(tmp_path, digest)
