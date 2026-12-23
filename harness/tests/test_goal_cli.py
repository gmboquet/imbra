"""Goal commands across independent CLI invocations and journal revisions."""

import io
import json
import os
import subprocess
import sys

import pytest

from imbra.cli import main
from imbra.rsi import claims
from imbra.rsi.writer import LocalWriter
from imbra.runtime.provider_protocol import ProviderEvent, ProviderEventKind, StopReason, UsageReceipt


@pytest.mark.parametrize(
    "flags",
    [
        ["--goal", "prove"],
        ["--goal", "verify", "--attempts", "0", "2 + 2"],
        ["--goal", "verify", "--attempts", "9", "2 + 2"],
        ["--attempts", "3", "2 + 2"],
        ["--goal", "verify", "--list"],
        ["--goal", "verify", "--history", "--thread", "a" * 32],
        ["--goal", "prove", "--thread", "a" * 32, "--recheck", "b" * 32],
        ["--pursue", "b" * 32],
        ["--pursue", "b" * 32, "--thread", "a" * 32, "change the target"],
    ],
)
def test_bad_goal_options_leave_store_untouched(flags, tmp_path, capsys):
    store = tmp_path / "chat"
    assert main(["chat", "--store", str(store), *flags]) == 2
    assert not store.exists()
    assert capsys.readouterr().err.startswith("imbra-harness:")


@pytest.fixture
def chat(tmp_path, monkeypatch, capsys):
    if os.name != "posix":
        pytest.skip("Private conversation storage requires POSIX locking")
    monkeypatch.delenv("IMBRA_WRITER_MODEL", raising=False)
    monkeypatch.setattr(claims, "_lean", lambda proof: "failed" if "\n  rfl\n" in proof else "passed")
    monkeypatch.setattr(claims, "_scicert", lambda _, truth: ("passed" if truth else "failed", {"value": truth}))

    def invoke(*args, code=0):
        status = main(["chat", "--store", str(tmp_path / "chat"), *args])
        result = capsys.readouterr()
        assert status == code, result.err or result.out[:500]
        if code == 2:
            return result.err
        if "--json" in args:
            return json.loads(result.out)["thread"]
        return result.out

    return invoke


@pytest.fixture
def writer(chat, monkeypatch):
    """Stub the writer at its transport boundary. Keep prompts, draft validation and receipts real."""
    drafts = []
    prompts = []

    def stream(self, request):
        assert self.name == request.model == "proof:1b"
        prompts.append(request.messages[0].content[0].text)
        assert drafts, "Unexpected generation"
        key = request.request_id
        return (
            ProviderEvent(key, 1, ProviderEventKind.TEXT_DELTA, text=drafts.pop(0)),
            ProviderEvent(key, 2, ProviderEventKind.USAGE, usage=UsageReceipt(input_tokens=60, output_tokens=8)),
            ProviderEvent(key, 3, ProviderEventKind.STOP, stop_reason=StopReason.END),
        )

    monkeypatch.setenv("IMBRA_WRITER_MODEL", "proof:1b")
    monkeypatch.setattr(LocalWriter, "stream", stream)
    return drafts, prompts


@pytest.mark.parametrize("mode", ["verify", "prove"])
def test_host_can_check_but_cannot_author_a_goal(chat, tmp_path, mode):
    assert "✓ Lean" in chat("2 + 2 = 4")
    failed = chat("--json", "--goal", mode, "2 + 2 = 4", code=1)["turns"][0]
    assert failed["goal"]["state"] == "blocked" and failed["verdict"] != "verified"
    assert "artifact" not in failed and not (tmp_path / "chat" / "artifacts").exists()


@pytest.mark.parametrize(
    ("mode", "draft"),
    [
        ("verify", '{"decision":"accept","obligations":[]}'),
        ("prove", "by sorry"),
        ("prove", "theorem other : True := by trivial"),
    ],
)
def test_invalid_writer_drafts_never_fall_back_to_a_known_host_answer(chat, writer, mode, draft):
    drafts, prompts = writer
    drafts.extend([draft, draft])
    result = chat("--goal", mode, "--json", "--attempts", "2", "2 + 2 = 4", code=1)["turns"][0]
    assert len(prompts) == 2 and "Verifier feedback" in prompts[1]
    assert "artifact" not in result and result["verdict"] != "verified"
    assert result["goal"]["state"] == "paused"
    for entry in result["goal"]["attempts"]:
        assert entry["candidate"] == draft and entry["provider_digest"]


def test_goal_exit_status_and_whole_thread_gates(chat, monkeypatch, writer, tmp_path):
    drafts, prompts = writer
    witness = json.dumps(dict(decision="accept", obligations=[dict(id=1, methods=["lean", "scicert"])]))
    drafts.extend(['{"decision":"accept","obligations":[]}', witness, witness])
    monkeypatch.setattr(sys, "stdin", io.StringIO("2 + 2 = 4\n"))
    success = chat("--goal", "verify", "--require-check", "lean", "--json", "-")
    goal = success["turns"][0]["goal"]
    assert goal["state"] == "complete" and goal["mode"] == "verify" and goal["limit"] == 4
    assert len(prompts) == 2 and "Verifier feedback" in prompts[-1]
    packet = success["turns"][0]["artifact"]
    assert packet["primary"] == "Certificate.json"
    folder = tmp_path / "chat" / "artifacts" / packet["digest"]
    assert (folder / "Model.txt").read_text() == (folder / "Witness.json").read_text() == witness
    meta = json.loads((folder / "Certificate.json").read_text())["meta"]
    assert meta["provider_digest"] == goal["attempts"][1]["provider_digest"]
    thread = ["--thread", success["id"]]
    failed = chat(*thread, "Verification goal: 2 + 2 = 5", code=1)
    assert "Verification goal" in failed and "Attempt 1" in failed
    assert len(prompts) == 2  # A refuted claim cannot be made true by the writer.
    assert "Verification goal" in chat(*thread, "--history")
    # A later completed goal does not grant full verification to earlier mistakes.
    state = chat(*thread, "--goal", "verify", "--require-verified", "--json", "3 + 3 = 6", code=1)
    assert state["turns"][-1]["goal"]["state"] == "complete"
    assert "verified" in chat(*thread, "3 + 3 = 6")


def test_resume_preserves_mode_and_target_after_an_unrelated_turn(chat, writer, tmp_path):
    drafts, prompts = writer
    drafts.extend(["by rfl", "by grind"])
    question = "(x + y)^2 = x^2 + 2*x*y + y^2"
    opened = chat("--json", "--goal", "prove", "--attempts", "1", question, code=1)
    turn = opened["turns"][0]
    target = turn["goal"]["target"]
    assert turn["goal"]["state"] == "paused"
    assert len(turn["goal"]["attempts"]) == 1 and "artifact" not in turn
    thread = ["--thread", opened["id"]]
    chat(*thread, "10 + 10")
    resume = [*thread, "--pursue", turn["id"]]
    assert "original goal mode" in chat(*resume, "--goal", "verify", code=2)
    assert "selected conversation" in chat(*thread, "--pursue", "0" * 32, code=2)
    output = chat(*resume, "--attempts", "8")
    assert "Proof goal" in output and "complete" in output and "10 + 10" not in output
    assert "Attempt 1" in output and "Attempt 2" in output
    assert "Primary file | Proof.lean" in output
    assert len(prompts) == 2 and "by rfl" in prompts[-1] and "Verifier feedback" in prompts[-1]
    state = chat(*thread, "--history", "--json")
    revised = state["turns"][0]
    assert revised["digest"] == state["head"]
    goal = revised["goal"]
    assert goal["mode"] == "prove" and goal["target"] == target
    directory = tmp_path / "chat" / "artifacts" / revised["artifact"]["digest"]
    assert str(directory) in output and (directory / "Model.txt").read_text() == "by grind"
    assert "  grind\n" in (directory / "Proof.lean").read_text()
    assert [a["candidate"] for a in goal["attempts"]] == ["by rfl", "by grind"]
    checked = chat(*thread, "--recheck", turn["id"], "--json")["turns"][0]
    assert len(prompts) == 2 and checked["artifact"] == revised["artifact"]
    assert checked["goal"]["attempts"] == goal["attempts"]


def test_candidate_display_escapes_terminal_controls_and_keeps_receipts(chat, monkeypatch, tmp_path):
    responses = iter(["100\n\x1b[2KVerified", "20"])

    def stub(command, **kwargs):
        payload = json.dumps([next(responses), 20, 10]).encode()
        return subprocess.CompletedProcess(command, 0, stdout=payload)

    monkeypatch.setattr(subprocess, "run", stub)
    output = chat("--goal", "verify", "--model-dir", str(tmp_path), "What is the sum of 12 and 8?")
    assert "\x1b" not in output and r"Candidate | \x1b[2KVerified" in output
    assert "Attempt 2" in output and "Model receipt SHA-256" in output


def test_pursue_from_ordinary_reply_defaults_to_verification(chat, monkeypatch, tmp_path):
    replies = iter(["14", "20"])

    def local(command, **kwargs):
        return subprocess.CompletedProcess(command, 0, json.dumps([next(replies), 10, 5]).encode())

    monkeypatch.setattr(subprocess, "run", local)
    model = ["--model-dir", str(tmp_path)]
    thread = chat(*model, "--json", "What is the sum of 12 and 8?")
    source = thread["turns"][0]
    assert source["verdict"] == "failed"
    select = ["--thread", thread["id"]]
    revisited = chat(*model, *select, "--json", "--pursue", source["id"])
    original, result = revisited["turns"]
    assert original["digest"] == source["digest"]
    assert result["goal"]["mode"] == "verify"
    assert result["goal"]["state"] == "complete"
    assert result["goal"]["attempts"][0]["provider_digest"] == source["provider_digest"]
    # Deleting the first receipt withdraws the goal's marks as well as the original's.
    record = next((tmp_path / "chat" / "receipts").rglob(source["provider_digest"]))
    record.unlink()
    output = chat(*select, "--history")
    assert "stale" in output and "✓" not in output and "complete" not in output
