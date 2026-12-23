"""Exercise drafts, retries, downloads and cooperative cancellation via the public chat operations."""

import base64
import io
import json
import sys
import threading
import zipfile
from concurrent.futures import ThreadPoolExecutor

import pytest

from imbra.rsi import artifacts, claims, goals, lean_goal
from imbra.rsi.chat import VerifiedChat
from imbra.runtime.provider_protocol import ProviderEvent, ProviderEventKind, StopReason, UsageReceipt

_TARGET = "theorem swap (p q : Prop) : p ∧ q → q ∧ p"
_BODY = "by\n  intro h\n  exact ⟨h.2, h.1⟩"
_TOKEN = "a" * 32


class Writer:
    name = "test-writer"
    provider_id = "fixture"

    def __init__(self, *drafts):
        self.drafts = iter(drafts)
        self.prompts = []

    def stream(self, request):
        assert not request.tools
        self.prompts.append(request.messages[0].content[0].text)
        text = next(self.drafts)
        if callable(text):
            text = text()
        return (
            ProviderEvent(request.request_id, 1, ProviderEventKind.TEXT_DELTA, text=text),
            ProviderEvent(request.request_id, 2, ProviderEventKind.USAGE, usage=UsageReceipt()),
            ProviderEvent(request.request_id, 3, ProviderEventKind.STOP, stop_reason=StopReason.END),
        )


@pytest.fixture
def run(tmp_path, monkeypatch):
    def compile_proof(name, proof):
        assert name == "swap" and _TARGET + " := by\n" in proof
        if _BODY in proof:
            return "passed", "Proof accepted."
        return "failed", "The goal still requires a swapped pair."

    monkeypatch.setattr(lean_goal, "_compile", compile_proof)
    return VerifiedChat(tmp_path / "chat")


def send(chat, text, thread=None):
    args = dict(op="send", id="", head="", text=text, token=_TOKEN)
    if thread:
        args.update(id=thread["id"], head=thread["head"])
    return chat.request(args)["thread"]


def on_turn(chat, thread, op="artifact", **kwargs):
    return chat.request(dict(op=op, id=thread["id"], head=thread["head"], turn=thread["turns"][0]["id"], **kwargs))


def test_lean_only_goals_do_not_publish_a_replay_receipt(run, monkeypatch):
    monkeypatch.setitem(sys.modules, "scicert", None)
    monkeypatch.setattr(claims, "_lean", lambda _: "passed")
    witness = json.dumps(dict(decision="accept", obligations=[dict(id=1, methods=["lean"])]))
    run.writer = Writer("by decide +kernel", witness)
    for question in ("Write a proof of 2 + 2 = 4", "Write a V&V certificate for 2 + 2 = 4"):
        thread = send(run, question)
        turn = thread["turns"][0]
        assert turn["goal"]["state"] == "complete" and turn["checks"] == {"lean": "passed"}
        files = artifacts.read(run.journal.root, turn["artifact"])
        assert any(name.endswith(".lean") for name in files)
        assert not any(name.endswith((".sci", ".receipt.json")) for name in files)
        assert json.loads(files["Certificate.json"])["meta"]["checks"] == {"lean": "passed"}
    blocked = send(run, "Write a SciCert certificate for 2 + 2 = 4")["turns"][0]
    assert blocked["goal"]["state"] == "blocked" and blocked["verdict"] == "unchecked"
    assert blocked["checks"] == {"scicert": "unavailable"} and "artifact" not in blocked
    assert len(run.writer.prompts) == 2


def test_actual_body_diagnostics_replay_and_download(run):
    run.writer = Writer("by sorry", "by rfl", _BODY)
    thread = send(run, "Keep trying until you prove " + _TARGET)
    turn = thread["turns"][0]
    assert turn["goal"]["state"] == "complete" and turn["verdict"] == "verified"
    assert turn["revision"] == 3 and thread["metrics"]["rechecks"] == 0
    assert [a["verdict"] for a in turn["goal"]["attempts"]] == ["failed", "failed", "verified"]
    assert all(_TARGET in p for p in run.writer.prompts)
    assert "The goal still requires a swapped pair." in run.writer.prompts[-1]
    assert "by rfl" in run.writer.prompts[-1]
    assert len(run.journal.load(thread["id"])[2]) == 3
    proof = base64.b64decode(on_turn(run, thread, format="primary")["base64"])
    assert (_TARGET + " := " + _BODY).encode() in proof
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(on_turn(run, thread, format="zip")["base64"]))) as archive:
        assert archive.read("Proof.lean") == proof
        assert archive.read("Model.txt").decode() == _BODY
        assert json.loads(archive.read("Certificate.json"))["meta"]["model"] == "test-writer"
    offline = VerifiedChat(run.journal.root)
    checked = on_turn(offline, thread, op="recheck")["thread"]
    assert checked["metrics"]["rechecks"] == 1
    assert checked["turns"][0]["artifact"] == turn["artifact"]
    assert checked["turns"][0]["goal"] == turn["goal"]


@pytest.mark.parametrize("damage", ["earlier", "last", "proof", "certificate"])
def test_withdraw_mark_and_download_when_any_receipt_or_artifact_changes(run, damage):
    run.writer = Writer("by rfl", _BODY)
    thread = send(run, "Write a proof of " + _TARGET)
    turn = thread["turns"][0]
    if damage in ("earlier", "last"):
        digest = turn["goal"]["attempts"][0 if damage == "earlier" else 1]["provider_digest"]
        path = next((run.journal.root / "receipts").rglob(digest))
    else:
        name = "Proof.lean" if damage == "proof" else "Certificate.json"
        path = run.journal.root / "artifacts" / turn["artifact"]["digest"] / name
    path.write_bytes(b"tampered")
    assert run.request()["thread"]["turns"][0]["verdict"] == "stale"
    with pytest.raises(ValueError, match="No verified artifact"):
        on_turn(run, thread, format="zip")
    assert on_turn(run, thread, op="recheck")["thread"]["turns"][0]["verdict"] == "stale"


def test_stop_and_resume_preserve_goal_and_only_use_remaining_attempts(run):
    started, release = threading.Event(), threading.Event()

    def hold():
        started.set()
        assert release.wait(5)
        return "by rfl"

    run.writer = Writer(hold, _BODY)
    with ThreadPoolExecutor(1) as pool:
        request = pool.submit(send, run, "Proof goal: " + _TARGET)
        try:
            assert started.wait(5)
            assert not run.request(dict(op="goal_stop", token="d" * 32))["active"]
            assert run.request(dict(op="goal_status", token=_TOKEN))["attempt"] == 1
            assert run.request(dict(op="goal_stop", token=_TOKEN))["stopping"]
        finally:
            release.set()
        thread = request.result(timeout=5)
    first = thread["turns"][0]
    assert first["goal"]["state"] == "stopped" and "artifact" not in first
    assert len(run.writer.prompts) == 1
    assert not run.request(dict(op="goal_status", token=_TOKEN))["active"]
    final = send(run, "Resume the proof goal", thread)
    (turn,) = final["turns"]
    assert first["id"] == turn["id"] and len(turn["goal"]["attempts"]) == 2
    assert turn["goal"]["state"] == "complete" and len(run.writer.prompts) == 2


def test_save_failure_does_not_earn_a_mark(run, monkeypatch):
    def no_space(*_args):
        raise OSError("out of space")

    monkeypatch.setattr(artifacts, "save", no_space)
    run.writer = Writer(_BODY)
    turn = send(run, "Prove " + _TARGET)["turns"][0]
    assert "artifact" not in turn and turn["verdict"] != "verified"
    assert turn["goal"]["state"] == "blocked"


@pytest.mark.parametrize(
    "question",
    [
        "Write a proof of " + _TARGET + " := by sorry",
        "Construct a V&V certificate for the moon is wet.",
        "Verification goal: Repeat my RSI experiment from scratch and compare the results",
        "Write a proof of the latest RSI experiment",
    ],
)
def test_unsupported_targets_cannot_be_replaced_or_launch_training(run, question, monkeypatch):
    monkeypatch.setattr(goals.replication, "inspect", lambda *_: pytest.fail("Unexpected audit or training"))
    run.writer = Writer()
    turn = send(run, question)["turns"][0]
    assert turn["goal"]["state"] == "blocked" and "artifact" not in turn
    assert not run.writer.prompts
