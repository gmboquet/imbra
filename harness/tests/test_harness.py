"""Exercise the same public entry points as an installed user, with no real model."""

import http.client
import io
import json
import socket
from unittest.mock import Mock

import pytest

from imbra.cli import ADD, _Demo, _terminal, main
from imbra.harness import RUN_SCHEMA, Tool, replay_run, run_agent
from imbra.language import Effect, canonical, json_value
from imbra.ops import ArtifactStore
from imbra.ops.adapters.openai import OpenAIAdapter
from imbra.ops.provider_config import ProviderEndpoint, ProviderKind
from imbra.runtime.provider_session import SessionStatus
from imbra.runtime.task import ToolSpec

URL = "http://127.0.0.1:8012/v1/chat/completions"
RUN = ["run", "--model", "model-a", "--endpoint", URL, "--json"]


def chunk(reason=None, **delta):
    return {"choices": [{"index": 0, "delta": delta, "finish_reason": reason}]}


def proposal(args='{"left":19,"right":23}'):
    return chunk("tool_calls", tool_calls=[{"index": 0, "id": "sum", "function": {"name": "add", "arguments": args}}])


def fixture_adapter(*events):
    endpoint = ProviderEndpoint("stub", ProviderKind.OPENAI, "model-a", URL)
    transport = Mock()
    transport.stream.return_value = events
    return OpenAIAdapter(endpoint, transport)


def test_demo_and_replay_verify_all_receipts(tmp_path, capsys, monkeypatch):
    store = ArtifactStore(tmp_path)
    args = ["--store", str(tmp_path), "--json"]
    assert main(["demo", *args]) == 0
    saved = capsys.readouterr().out
    data = json.loads(saved)
    assert data["run"]["usage"]["tool_calls"] == 1
    assert data["run"]["text"] == "42"
    assert len(data["run"]["receipts"]) == 3
    monkeypatch.setattr(_Demo, "stream", lambda *a: pytest.fail("replay contacted the provider"))
    assert main(["replay", data["digest"], *args]) == 0
    assert capsys.readouterr().out == saved
    receipt = data["run"]["receipts"][1]
    next(tmp_path.rglob(receipt["content_sha256"])).write_bytes(b"tampered")
    assert main(["replay", data["digest"], *args]) == 2
    assert "digest mismatch" in capsys.readouterr().err
    with pytest.raises(ValueError):
        replay_run(store, "../../elsewhere")


@pytest.mark.parametrize("mutation", ["answer", "missing", "status", "usage", "order", "id", "budget"])
def test_replay_rejects_inconsistent_records_even_with_new_digest(tmp_path, mutation):
    store = ArtifactStore(tmp_path)
    record = json_value(run_agent(_Demo(), "model", "prompt", tools=[ADD], store=store))
    if mutation == "answer":
        record["text"] = "not the answer"
    elif mutation == "missing":
        del record["receipts"][1]
    elif mutation == "status":
        record["status"] = "step_limit"
    elif mutation == "budget":
        record["status"] = "budget_exhausted"
    elif mutation == "usage":
        record["usage"]["input_tokens"] += 1
    elif mutation == "order":
        record["receipts"].reverse()
    else:
        record["session_id"] = ""
    changed = store.put_bytes(canonical.encode_bytes(record), schema_id=RUN_SCHEMA)
    with pytest.raises(ValueError):
        replay_run(store, changed.content_sha256)


def test_real_http_framing_and_tool_round_trip(monkeypatch, tmp_path, capsys):
    # Socket pairs bypass DNS and exercise HTTP parsing, SSE, and both sides of the tool loop.
    streams = iter(
        [
            [
                chunk(tool_calls=[{"index": 0, "id": "a", "function": {"name": "add", "arguments": '{"left":19,'}}]),
                chunk("tool_calls", tool_calls=[{"index": 0, "function": {"arguments": '"right":23}'}}]),
            ],
            [chunk(content="答案"), chunk("stop", content=" 42")],
        ]
    )
    peers = []

    def connect(connection):
        connection.sock, peer = socket.socketpair()
        peers.append(peer)
        usage = {"choices": [], "usage": {"prompt_tokens": 3, "completion_tokens": 2}}
        events = [*next(streams), usage]
        body = "".join("data: " + json.dumps(event) + "\n\n" for event in events) + "data: [DONE]\n\n"
        peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n" + body.encode())

    monkeypatch.setattr(http.client.HTTPConnection, "connect", connect)
    monkeypatch.setattr("sys.stdin", io.StringIO("private user question"))
    try:
        assert main([*RUN, "-", "--store", str(tmp_path), "--allow-add", "--token-budget", "10"]) == 0
        saved = json.loads(capsys.readouterr().out)
        assert len(peers) == 2
        requests = [json.loads(peer.recv(65536).split(b"\r\n\r\n", 1)[1]) for peer in peers]
    finally:
        for peer in peers:
            peer.close()
    assert requests[0]["tools"][0]["function"]["name"] == "add"
    assert requests[1]["messages"][-1] == {"role": "tool", "tool_call_id": "a", "content": "42"}
    assert [p["max_tokens"] for p in requests] == [10, 5]
    replay = replay_run(ArtifactStore(tmp_path), saved["digest"])
    assert replay.text == "答案 42"
    assert replay.usage.total_tokens == 10
    assert replay.usage.tool_calls == 1
    assert all(b"private user question" not in p.read_bytes() for p in tmp_path.rglob("*") if p.is_file())


@pytest.mark.parametrize(
    "events",
    [
        (),
        (chunk(content="partial"),),
        (chunk("stop"),),
        (chunk("tool_calls"),),
        (chunk("content_filter", content="private"),),
        (proposal('{"left":1,"left":2,"right":3}'),),
        (proposal(), chunk("stop", content="late")),
        (chunk("stop", tool_calls=proposal()["choices"][0]["delta"]["tool_calls"]),),
    ],
)
def test_bad_stream_cannot_complete_or_dispatch(events):
    tool = Mock()
    run = run_agent(fixture_adapter(*events), "model", "prompt", tools=[Tool(ADD.spec, tool)])
    assert run.status == SessionStatus.PROVIDER_ERROR
    tool.assert_not_called()


def test_provider_failure_does_not_echo_secrets(tmp_path, capsys, monkeypatch):
    def failure(*args, **kwargs):
        yield {"error": {"message": "sensitive response", "status": 401}}

    monkeypatch.setattr("imbra.cli.HTTPProviderTransport.stream", failure)
    assert main([*RUN, "question", "--store", str(tmp_path)]) == 1
    output = capsys.readouterr()
    assert "sensitive response" not in output.out + output.err
    run = replay_run(ArtifactStore(tmp_path), json.loads(output.out)["digest"])
    assert run.error_code == "authentication"
    assert run.status == SessionStatus.PROVIDER_ERROR


def test_invalid_configuration_never_sends_request(monkeypatch, capsys):
    def fail(*a, **kw):
        pytest.fail("unexpected provider call")

    monkeypatch.setattr("imbra.cli.HTTPProviderTransport.stream", fail)
    monkeypatch.setenv("FIXTURE_TOKEN", "sensitive-value")
    monkeypatch.delenv("UNSET_TOKEN", raising=False)
    for flag, value in [
        ("--max-steps", "0"),
        ("--max-output-tokens", "0"),
        ("--timeout", "nan"),
        ("--token-budget", "-1"),
        ("--key-env", "UNSET_TOKEN"),
        ("--key-env", "FIXTURE_TOKEN"),
    ]:
        assert main([*RUN, "prompt", flag, value]) == 2
        assert "sensitive-value" not in capsys.readouterr().err


def test_budget_requires_usage_and_tools_are_opt_in():
    run = run_agent(fixture_adapter(proposal()), "model", "prompt", tools=[ADD], token_budget=10)
    assert run.status == SessionStatus.PROVIDER_ERROR
    with pytest.raises(ValueError, match="undeclared"):
        run_agent(fixture_adapter(proposal()), "model", "prompt")
    with pytest.raises(ValueError, match="pure"):
        Tool(ToolSpec("write", effects=(Effect.WRITE,)), print)


def test_step_limit_and_oversize_input(tmp_path):
    store = ArtifactStore(tmp_path)
    runner = fixture_adapter(proposal())
    result = run_agent(runner, "model", "prompt", tools=[ADD], max_steps=1, store=store)
    assert result.status == SessionStatus.STEP_LIMIT
    assert replay_run(store, result.digest) == result
    with pytest.raises(ValueError):
        run_agent(runner, "model", "prompt", max_output_tokens=2**65)
    runner.transport.stream.assert_called_once()


def test_terminal_display_escapes_escape_sequences_and_carriage_returns():
    assert _terminal("answer\n\x1b[2J\r42") == r"answer" + "\n" + r"\x1b[2J\r42"


@pytest.mark.parametrize("stop", ["length", "stop"])
def test_budget_stop_is_replayable(tmp_path, stop):
    store = ArtifactStore(tmp_path)
    usage = {"choices": [], "usage": {"prompt_tokens": 12, "completion_tokens": 4}}
    runner = fixture_adapter(chunk(stop, content="answer"), usage)
    result = run_agent(runner, "model", "prompt", store=store, token_budget=20 if stop == "length" else 10)
    assert result.status == SessionStatus.BUDGET_EXHAUSTED
    assert result == replay_run(store, result.digest)


@pytest.mark.parametrize("complete", [True, False])
def test_anthropic_injected_stream(complete):
    from imbra.ops.adapters import AnthropicAdapter

    endpoint = ProviderEndpoint("host", ProviderKind.ANTHROPIC, "model", "https://model.example.invalid/v1/messages")
    transport = Mock()
    stream = [
        {"type": "message_start", "message": {"usage": {"input_tokens": 2}}},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "ok"}},
        {"type": "content_block_stop", "index": 0},
        {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 1}},
    ]
    if complete:
        stream.append({"type": "message_stop"})
    transport.stream.return_value = stream
    result = run_agent(AnthropicAdapter(endpoint, transport), "model", "prompt", token_budget=10)
    if complete:
        assert result.status == SessionStatus.COMPLETED
        assert result.text == "ok"
        assert result.usage.total_tokens == 3
    else:
        assert result.status == SessionStatus.PROVIDER_ERROR
