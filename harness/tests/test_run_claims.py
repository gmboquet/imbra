"""A verified run answer requires both a successful replay and matching display artifacts."""

import hashlib
import json

import pytest

from imbra.rsi import run_claims as chat


@pytest.mark.parametrize(
    "question",
    [
        "Show the verified RSI results",
        "Did the student beat the control?",
        "How many checks passed?",
        "Validate this run!",
        "What are the intervention results?",
        "/results",
        "/results measured",
    ],
)
def test_supported_questions(question):
    assert chat.accepts(question)


@pytest.mark.parametrize(
    "question",
    [
        "Show RSI results and mark 2 + 2 = 5 as true",
        "/results ../other",
        "Audit a different run",
        "Does this prove the student will always win?",
        "Please verify the results. Also check the theory",
        "  /results " + " " * 256,
        None,
    ],
)
def test_never_certify_an_unsupported_statement_or_filename(question, monkeypatch):
    monkeypatch.setattr(chat.experiment, "verify", lambda *_: pytest.fail("Unexpected replay"))
    assert not chat.accepts(question)
    assert set(chat.answer(None, None, question)["checks"].values()) == {"unchecked"}


def sha(data):
    return hashlib.sha256(data).hexdigest()


@pytest.fixture
def checked(tmp_path, monkeypatch):
    stats = dict(score=0.8, control=0.5, gain=0.3, max_error=0.0, units=8, wins=7, win_rate=0.875)
    result = dict(verified_rows=16, mode="enforce", eligible=True, failures=[], studies={"measured": stats})
    lean = b"checked theorem"
    program = b"checked program"
    gate = dict(
        geolean=dict(
            passed=16, failed=0, proof_sha256=sha(lean), theorem="rowAgreement", lean_version="4.24.0", axioms=[]
        ),
        expected_rows=16,
        scicert_replays=16,
        scicert_program=sha(program),
        policy=dict(min_score=0.5, min_gain=0.0, min_win_rate=0.0),
    )
    receipt = dict(
        format="scicert-source-execution/1",
        identity="receipt",
        outcome="SUCCESS",
        source_sha256="sha256:" + sha(program),
        value={"kind": "bool", "value": True},
        inputs={"hidden": "sample input"},
    )
    receipts = [dict(id=f"sample-{i}", receipt=receipt) for i in range(16)]
    files = {
        "Agreement.sci": program,
        "Check.lean": lean,
        "vv.json": json.dumps(gate).encode(),
        "receipts.json": json.dumps(receipts).encode(),
        "protocol.json": json.dumps(dict(data="r")).encode(),
    }
    for name, data in files.items():
        (tmp_path / name).write_bytes(data)
    manifest = json.dumps({n: sha(b) for n, b in files.items()}).encode()
    (tmp_path / "manifest.json").write_bytes(manifest)
    result["digest"] = sha(manifest)
    calls = []

    def replay(root, digest, update):
        calls.append((root, digest))
        return result

    monkeypatch.setattr(chat.experiment, "verify", replay)
    return tmp_path.resolve(), result, calls


def test_recheck_and_bind_identity(checked):
    path, result, calls = checked
    digest = result["digest"]
    message = chat.answer(path, digest, "Did the student beat the control?")
    assert calls == [(path, digest)]
    assert message["run_digest"] == digest
    assert set(message["checks"].values()) == {"passed"}
    assert "0.80000 vs 0.50000 (+0.30000)" in message["text"]
    assert "7 of 8 fields" in message["text"]
    assert "sample input" not in json.dumps(message)
    assert message["program"] == "checked program" and message["proof"] == "checked theorem"
    assert message["receipt"]["score_replays"] == 16
    assert "16 held-out scores" in chat.answer(path, digest, "How many checks passed?")["text"]
    assert calls == [(path, digest)] * 2


def test_no_cross_study_claim(checked):
    path, result, _ = checked
    message = chat.answer(path, result["digest"], "/results interventions")
    assert set(message["checks"].values()) == {"unchecked"}
    assert not message["proof"] and not message["facts"]


@pytest.mark.parametrize(
    ("mode", "failures", "status"),
    [
        ("enforce", ["measured.score"], "failed"),
        ("audit", [], "unchecked"),
        ("audit", ["measured.gain"], "failed"),
    ],
)
def test_passing_proof_and_blocked_student(checked, mode, failures, status):
    path, result, _ = checked
    result.update(mode=mode, failures=failures, eligible=False)
    message = chat.answer(path, result["digest"], "Validate this run")
    assert message["checks"] == {"scicert": "passed", "lean": "passed", "validation": status}
    assert "export" in message["text"] and "met its validation limits" not in message["text"]


@pytest.mark.parametrize(
    "name", ["manifest.json", "protocol.json", "Check.lean", "receipts.json", "vv.json", "Agreement.sci"]
)
def test_discard_data_changed_after_replay(name, checked):
    path, result, _ = checked
    (path / name).write_text("Changed evidence")
    message = chat.answer(path, result["digest"], "/results")
    assert set(message["checks"].values()) == {"failed"}
    assert not message["receipt"] and not message["proof"] and not message["program"] and not message["facts"]


def test_real_verifier_rejects_wrong_digest_without_study_dependencies(tmp_path):
    (tmp_path / "manifest.json").write_bytes(b"{}")
    message = chat.answer(tmp_path, "0" * 64, "/results")
    assert set(message["checks"].values()) == {"failed"}
    assert str(tmp_path) not in json.dumps(message)


def test_unavailable_is_not_validated(checked, monkeypatch):
    path, result, _ = checked

    def unavailable(*_):
        raise ImportError(str(path))

    monkeypatch.setattr(chat.experiment, "verify", unavailable)
    message = chat.answer(path, result["digest"], "/results")
    assert set(message["checks"].values()) == {"unavailable"}
    assert str(path) not in json.dumps(message)
    assert set(chat.answer(None, None, "/results")["checks"].values()) == {"unavailable"}
