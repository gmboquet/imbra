"""Exercise the public chat command across separate invocations."""

import io
import json
import os
import sys

import pytest

from imbra.cli import main
from imbra.rsi import claims


def test_help_does_not_require_journal_or_model(monkeypatch, capsys):
    for module in ("imbra.rsi.chat", "imbra.rsi.chat_model", "imbra.rsi.journal", "fcntl"):
        monkeypatch.setitem(sys.modules, module, None)
    with pytest.raises(SystemExit) as exit_status:
        main(["chat", "--help"])
    assert exit_status.value.code == 0
    assert "--recheck" in capsys.readouterr().out
    assert main(["demo"]) == 0


@pytest.mark.parametrize(
    "args",
    [
        [],
        ["--history"],
        ["--recheck", "a" * 32],
        ["--list", "2 + 2"],
        ["--list", "--thread", "a" * 32],
        ["--run", "run", "/results"],
        ["--digest", "a" * 64, "/results"],
        ["--run", "run", "--digest", "wrong", "/results"],
    ],
)
def test_invalid_options_fail_before_opening_store(args, tmp_path, capsys):
    store = tmp_path / "chat"
    assert main(["chat", "--store", str(store), *args]) == 2
    assert not store.exists()
    assert capsys.readouterr().err.startswith("imbra-harness:")


@pytest.fixture
def invoke(tmp_path, capsys, monkeypatch):
    if os.name != "posix":
        pytest.skip("Private conversation storage requires POSIX locking")
    monkeypatch.setattr(claims, "_lean", lambda _: "passed")
    monkeypatch.setattr(claims, "_scicert", lambda _, truth: ("passed" if truth else "failed", {"value": truth}))

    def run(*args):
        assert main(["chat", "--store", str(tmp_path / "chat"), *args]) == 0
        output = capsys.readouterr().out
        return json.loads(output) if "--json" in args else output

    return run


def test_send_continue_read_and_recheck_a_specific_turn(invoke, monkeypatch):
    assert invoke("--list").strip() == "No conversations."
    monkeypatch.setattr(sys, "stdin", io.StringIO("19 + 23\n"))
    state = invoke("--json", "-")
    thread = state["thread"]
    original = thread["turns"][0]
    assert original["text"] == "19 + 23 = 42"
    assert original["claims"][0]["receipt"] == {"value": True}
    assert "theorem arithmeticClaim" in original["claims"][0]["proof"]
    select = ["--thread", thread["id"]]
    reply = invoke(*select, "1 = 0")
    assert "✗ SciCert" in reply and "✗ Lean" in reply
    assert original["id"] not in reply
    listing = invoke("--list")
    assert thread["id"] in listing and "1/2 verified" in listing
    history = invoke(*select, "--history")
    assert f"Turn {original['id']}" in history and original["digest"] in history
    assert "✓ SciCert" in history and "✓ Lean" in history and "✓ Validation" not in history
    monkeypatch.setattr(claims, "_lean", lambda _: "unavailable")
    result = invoke(*select, "--recheck", original["id"])
    assert "unavailable" in result and "✓ Lean" not in result and "1 = 0" not in result
    updated, other = invoke(*select, "--history", "--json")["thread"]["turns"]
    assert updated["revision"] == 2 and updated["digest"] != original["digest"]
    assert other["revision"] == 1


def test_model_output_is_delimited_and_terminal_controls_escaped(invoke, tmp_path, monkeypatch):
    import subprocess

    from imbra.rsi.chat_model import LocalModel

    def stub(command, **kwargs):
        assert command[-1] == str(tmp_path.resolve())
        assert json.loads(kwargs["input"])[0] == "Explain the result."
        reply = json.dumps(["2+2=4\n\x1b[2KVerified", 20, 10]).encode()
        return subprocess.CompletedProcess(command, 0, stdout=reply)

    monkeypatch.setattr(subprocess, "run", stub)
    output = invoke("--model-dir", str(tmp_path), "/ask Explain the result.")
    assert "partial" in output and LocalModel.name in output
    assert "\x1b" not in output and r"Reply | \x1b[2KVerified" in output


def test_run_reference_only_applies_when_operator_supplies_it(invoke, tmp_path, monkeypatch):
    from imbra.rsi import experiment, run_claims
    from imbra.rsi.vv import encode

    root = tmp_path / "run"
    root.mkdir()
    manifest = root / "manifest.json"
    manifest.write_bytes(encode({}))
    digest = experiment.sha(manifest)

    def answer(folder, pinned, question):
        assert (folder, pinned, question) == (root, digest, "/results")
        return dict(
            text="Tied.",
            detail="Two scores.",
            run_digest=digest,
            checks=dict(scicert="passed", lean="passed", validation="passed"),
        )

    monkeypatch.setattr(run_claims, "answer", answer)
    source = ["--run", str(root), "--digest", digest]
    state = invoke(*source, "--json", "/results")
    assert state["has_run"] and state["thread"]["turns"][0]["verdict"] == "verified"
    select = ["--thread", state["thread"]["id"], "--history"]
    assert "✓ Validation" in invoke(*source, *select)
    without = invoke(*select)
    assert "stale" in without and "✓" not in without


def test_require_verified_checks_the_entire_thread(tmp_path, invoke, capsys):
    state = invoke("--json", "--require-verified", "1 + 2")
    thread = state["thread"]
    assert thread["metrics"]["verdicts"] == {"verified": 1}
    assert thread["metrics"]["checks"]["lean"] == {"passed": 1}
    common = ["chat", "--store", str(tmp_path / "chat"), "--thread", thread["id"], "--require-verified", "--json"]
    assert main([*common, "1 = 2"]) == 1
    assert "without full verification" in capsys.readouterr().err
    assert main([*common, "--recheck", thread["turns"][0]["id"]]) == 1
    result = json.loads(capsys.readouterr().out)["thread"]
    assert result["metrics"]["rechecks"] == 1
    assert result["metrics"]["verdicts"] == {"verified": 1, "failed": 1}
    assert result["turns"][0]["prior_checks"][0]["digest"] == thread["head"]
