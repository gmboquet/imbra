"""One private, verified Research job with no model downloads or training."""

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from imbra.rsi import app

REPORT = {
    "schema": "imbra.rsi.report/v1",
    "cards": [{
        "id": "held", "title": "Held-out test", "kind": "training", "status": "recorded",
        "facts": [], "warnings": [], "steps": [], "metrics": [],
    }],
}


def _job(tmp_path, monkeypatch, policy="enforce"):
    model = tmp_path / "my local model"
    model.mkdir()
    root = tmp_path / "study"
    monkeypatch.delenv("IMBRA_LEAN", raising=False)
    monkeypatch.delenv("ELAN_HOME", raising=False)
    monkeypatch.setenv("UNRELATED_PRIVATE_VALUE", "sensitive")
    args = argparse.Namespace(
        out=root, model_dir=model, study="full", seed=401, data="synthetic", quick=True, policy=policy,
        min_gain=0.03, min_score=0.5, min_win_rate=0.6,
    )
    assert app.setup(args) == 0
    config = root / "jobs.json"
    assert not root.stat().st_mode & 0o077 and not config.stat().st_mode & 0o077
    assert "sensitive" not in config.read_text()
    job, = json.loads(config.read_text())["jobs"]
    assert (job["id"], job["kind"], job["once"]) == ("evaluate", "evaluate", True)
    assert job["cwd"] == str(root.resolve())
    assert job["argv"][:4] == [sys.executable, "-I", "-m", "imbra.rsi.app"]
    with pytest.raises(FileExistsError):
        app.setup(args)
    monkeypatch.chdir(root)
    return job["argv"][4:]


@pytest.mark.parametrize("policy", ["audit", "enforce"])
def test_reports_published_only_after_verified_results(tmp_path, monkeypatch, policy):
    options = _job(tmp_path, monkeypatch, policy)
    calls = []
    digest = "a" * 64
    target = Path("report.json")

    def run(command, **kw):
        assert "UNRELATED_PRIVATE_VALUE" not in kw["env"]
        assert command[:5] == [sys.executable, "-I", "-m", "imbra", "rsi"]
        assert not target.exists()
        calls.append(command[5])
        results = Path.cwd() / "results"
        if command[5] == "run":
            assert command[6:8] == ["--out", str(results)]
            assert command[8:] == options
            results.mkdir()
            (results / "report.json").write_text(json.dumps(REPORT))
        else:
            assert command[5:] == ["verify", str(results), "--digest", digest]
        receipt = dict(digest=digest, eligible=policy == "enforce")
        return subprocess.CompletedProcess(command, 0, json.dumps(receipt).encode())

    monkeypatch.setattr(subprocess, "run", run)
    assert app._main(options) == 0
    assert calls == ["run", "verify"]
    pin = Path("verified-receipt.json")
    assert json.loads(pin.read_bytes())["digest"] == digest
    assert not pin.stat().st_mode & 0o077
    assert json.loads(target.read_bytes()) == REPORT
    assert target.stat().st_nlink == 1 and not target.stat().st_mode & 0o077
    assert app._main(options) == 1
    assert calls == ["run", "verify"]


@pytest.mark.parametrize("problem", ["blocked", "ineligible", "failed", "different", "altered", "symlink"])
def test_unverified_reports_stay_private(tmp_path, monkeypatch, problem):
    options = _job(tmp_path, monkeypatch)

    def run(command, **kw):
        report = Path("results/report.json")
        verify = command[5] == "verify"
        if not verify:
            report.parent.mkdir()
            if problem == "symlink":
                report.symlink_to(Path.cwd() / "jobs.json")
            else:
                report.write_text(json.dumps(REPORT))
        elif problem == "altered":
            report.write_text(json.dumps(REPORT, indent=2))
        digest = ("b" if verify and problem == "different" else "a") * 64
        receipt = dict(digest=digest, eligible=problem != "ineligible")
        code = int(problem == ("failed" if verify else "blocked"))
        return subprocess.CompletedProcess(command, code, json.dumps(receipt).encode())

    monkeypatch.setattr(subprocess, "run", run)
    assert app._main(options) == 1
    assert not os.path.lexists("report.json")
    assert not os.path.lexists("verified-receipt.json")


def test_replayed_limit_failure_can_be_inspected_but_never_published(tmp_path, monkeypatch):
    options = _job(tmp_path, monkeypatch)
    calls = []
    receipt = dict(digest="c" * 64, mode="enforce", eligible=False, failures=["measured.gain"])

    def run(command, **kw):
        calls.append(command[5])
        if command[5] == "run":
            Path("results").mkdir()
            Path("results/report.json").write_text(json.dumps(REPORT))
        return subprocess.CompletedProcess(command, 1, json.dumps(receipt).encode())

    monkeypatch.setattr(subprocess, "run", run)
    assert app._main(options) == 1
    assert calls == ["run", "verify"]
    assert not Path("report.json").exists()
    assert json.loads(Path("verified-receipt.json").read_bytes()) == receipt
