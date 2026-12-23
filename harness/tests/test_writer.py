"""The optional writer only sends one text prompt to a preinstalled local model."""

import json
import os
from unittest.mock import Mock

import pytest

from imbra.cli import main
from imbra.harness import replay_run, run_agent
from imbra.ops import ArtifactStore
from imbra.rsi import writer
from imbra.rsi.writer import LocalWriter
from imbra.runtime.provider_session import SessionStatus

_MODEL = "proof:1b"
_LOCAL = dict(name=_MODEL, model=_MODEL)
_TAGS = {"models": [_LOCAL]}
_COMPLETION = dict(
    model=_MODEL,
    done=True,
    done_reason="stop",
    prompt_eval_count=20,
    eval_count=2,
    message={"role": "assistant", "content": "by rfl"},
)


def _response(data, status=200):
    raw = data if isinstance(data, bytes) else json.dumps(data).encode()
    response = Mock(status=status)
    response.read.side_effect = lambda limit: raw[:limit]
    return response


@pytest.fixture
def service(monkeypatch):
    connections = []

    def setup(*replies):
        def connect(host, port, timeout):
            assert host == "127.0.0.1" and port == 11434 and 0 < timeout <= 120
            client = Mock()
            client.getresponse.return_value = replies[len(connections)]
            connections.append(client)
            return client

        monkeypatch.setattr(writer.http.client, "HTTPConnection", connect)
        return connections

    return setup


def _draft(prompt="Write one proof.", model=_MODEL, **kwargs):
    return run_agent(
        LocalWriter(_MODEL), model, prompt, max_steps=1, max_output_tokens=1200, timeout_seconds=120, **kwargs
    )


def test_writer_only_sends_the_prompt_to_the_fixed_service(service, monkeypatch, tmp_path):
    monkeypatch.setenv("HTTP_PROXY", "http://unrelated.invalid")
    monkeypatch.setenv("OLLAMA_HOST", "https://unrelated.invalid")
    clients = service(_response(_TAGS), _response(_COMPLETION))
    store = ArtifactStore(tmp_path / "store")
    run = _draft(store=store)
    assert run.status == SessionStatus.COMPLETED and run.text == "by rfl"
    assert run.provider_id == "local-writer" and run.model == _MODEL
    assert run.usage.input_tokens == 20 and run.usage.output_tokens == 2
    assert replay_run(store, run.digest).text == run.text
    first, second = clients
    first.request.assert_called_once_with("GET", "/api/tags")
    method, path, body, headers = second.request.call_args.args
    assert (method, path, headers) == ("POST", "/api/chat", {"Content-Type": "application/json"})
    assert json.loads(body) == {
        "model": _MODEL,
        "messages": [{"role": "user", "content": "Write one proof."}],
        "think": False,
        "stream": False,
        "options": {"temperature": 0.15, "num_predict": 1200},
    }
    for client in clients:
        client.close.assert_called_once_with()


@pytest.mark.parametrize(
    "name", ["", None, "proof:cloud", "proof:1B-CLOUD", "remote/name", "https://other", "proof:local", "../other"]
)
def test_block_nonlocal_or_invalid_names(name, service):
    clients = service()
    with pytest.raises(ValueError):
        LocalWriter(name)
    assert not clients


@pytest.mark.parametrize("args", [dict(prompt="x" * 65537), dict(model="other:2b")])
def test_invalid_requests_never_reach_the_service(args, service):
    clients = service()
    with pytest.raises(ValueError):
        _draft(**args)
    assert not clients


@pytest.mark.parametrize(
    "entries",
    [
        [],
        [_LOCAL, _LOCAL],
        [dict(name="other")],
        [dict(_LOCAL, remote_host="upstream")],
        [dict(_LOCAL, remote_model="other")],
        [dict(_LOCAL, model="other")],
        [dict(name=[])],
        None,
    ],
)
def test_missing_mismatched_or_remote_tags_cannot_receive_prompt(entries, service):
    clients = service(_response(dict(models=entries)))
    with pytest.raises(ValueError):
        _draft()
    assert len(clients) == 1
    clients[0].request.assert_called_once_with("GET", "/api/tags")


@pytest.mark.parametrize(
    "change",
    [
        dict(done=False),
        dict(done_reason="length"),
        dict(done_reason=None),
        dict(done=1),
        dict(message={}),
        dict(model="other"),
        dict(remote_host="upstream"),
        dict(remote_model="upstream"),
        dict(error="failed"),
        dict(message=dict(role="assistant", content="  ")),
        dict(message=dict(role="user", content="spoof")),
        dict(message=dict(role="assistant", content="text", tool_calls=[{}])),
        dict(eval_count=1201),
        dict(eval_count=None),
        dict(prompt_eval_count=False),
    ],
)
def test_writer_rejects_incomplete_or_malformed_results(service, change):
    service(_response(_TAGS), _response(dict(_COMPLETION, **change)))
    with pytest.raises(ValueError):
        _draft()


@pytest.mark.parametrize(
    "status,data",
    [(307, _COMPLETION), (500, _COMPLETION), (200, b"{"), (200, b'{"done":false,"done":true}'), (200, b" " * 131073)],
)
def test_no_redirects_retries_or_unbounded_reads(service, status, data):
    response = _response(data, status)
    clients = service(_response(_TAGS), response)
    with pytest.raises(ValueError):
        _draft()
    assert len(clients) == 2
    if status == 200:
        response.read.assert_called_once_with(131073)
    else:
        response.read.assert_not_called()
    clients[-1].close.assert_called_once_with()


@pytest.mark.skipif(os.name != "posix", reason="Chat storage requires POSIX locking")
def test_cli_writer_is_explicit_and_reports_artifact_folder(tmp_path, monkeypatch, capsys):
    from imbra.rsi import chat

    host = Mock()
    monkeypatch.setattr(chat, "VerifiedChat", host)
    state = dict(
        head="a" * 64,
        id="b" * 32,
        turns=[
            dict(
                id="c" * 32,
                digest="a" * 64,
                kind="science",
                model="Local writer",
                verdict="verified",
                question="Proof goal",
                text="Verified.",
                checks={"lean": "passed"},
                detail="",
                claims=[],
                artifact=dict(primary="Proof.lean", files=["Proof.lean", "result.json"], digest="d" * 64),
            )
        ],
    )
    host.return_value.request.return_value = dict(thread=state)
    monkeypatch.setenv("IMBRA_WRITER_MODEL", _MODEL)
    cli = ["chat", "--store", str(tmp_path), "Proof goal"]
    assert main(cli) == 0
    assert host.call_args.kwargs["writer"].name == _MODEL
    out = capsys.readouterr().out
    assert str(tmp_path / "artifacts" / ("d" * 64)) in out
    assert "Primary file | Proof.lean" in out and "result.json" in out
    assert main([*cli, "--writer-model", "other:2b"]) == 0
    assert host.call_args.kwargs["writer"].name == "other:2b"
    monkeypatch.delenv("IMBRA_WRITER_MODEL")
    assert main(cli) == 0
    assert host.call_args.kwargs["writer"] is None


def test_connection_failure_closes_the_socket_without_retry(service):
    response = _response(_COMPLETION)
    response.read.side_effect = TimeoutError("local timeout")
    clients = service(_response(_TAGS), response)
    with pytest.raises(ValueError, match="writer unavailable"):
        _draft()
    assert len(clients) == 2
    clients[1].close.assert_called_once_with()


def test_spent_deadline_prevents_sending_prompt(service, monkeypatch):
    clients = service(_response(_TAGS))
    clock = iter([0, 0, 0, 6])
    monkeypatch.setattr(writer, "time", Mock(monotonic=lambda: next(clock)))
    with pytest.raises(ValueError, match="request limit"):
        _draft()
    assert len(clients) == 1
    clients[0].request.assert_called_once_with("GET", "/api/tags")
