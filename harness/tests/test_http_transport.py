"""No network or provider credentials are needed for these transport checks."""

import io
import json
import threading
from email.message import Message

import pytest

from imbra.ops.adapters import http_transport
from imbra.ops.adapters.http_transport import HTTPProviderTransport
from imbra.ops.adapters.sse import openai_sse
from imbra.ops.secrets import InMemorySecretStore

REMOTE = "https://model.example.invalid/v1/chat/completions"
LOCAL = "http://127.0.0.1:8080/v1/chat/completions"


@pytest.fixture
def wire(monkeypatch):
    class Connection:
        status = 200
        content_type = "text/event-stream; charset=utf-8"
        raw = b'data: {"answer":42}\n\ndata: [DONE]\n\n'
        requests = []
        sock = None

        def __init__(self, host, port, *, timeout):
            self.target = (host, port)

        def connect(self):
            pass

        def request(self, method, path, body, headers):
            self.requests.append((self.target, method, path, json.loads(body), dict(headers)))

        def getresponse(self):
            reply = io.BytesIO(self.raw)
            reply.status = self.status
            reply.headers = Message()
            reply.headers["Content-Type"] = self.content_type
            reply.getheader = reply.headers.get
            return reply

        def close(self):
            pass

    monkeypatch.setattr(http_transport.http.client, "HTTPSConnection", Connection)
    monkeypatch.setattr(http_transport.http.client, "HTTPConnection", Connection)
    return Connection


def fetch(transport, *, timeout=2):
    return list(
        transport.stream(
            transport.endpoint, {"model": "fixture"}, credential=transport.credential, timeout_seconds=timeout
        )
    )


def test_direct_https_and_unauthenticated_loopback(wire, monkeypatch):
    monkeypatch.setenv("HTTPS_PROXY", "http://ignore.invalid")
    store = InMemorySecretStore()
    key = store.put("test", b"fixture")
    assert fetch(HTTPProviderTransport(REMOTE, store, credential=key)) == [{"answer": 42}]
    assert fetch(HTTPProviderTransport(LOCAL, store)) == [{"answer": 42}]
    remote, local = wire.requests
    assert remote[:4] == (("model.example.invalid", None), "POST", "/v1/chat/completions", {"model": "fixture"})
    assert remote[-1]["Authorization"] == "Bearer fixture"
    assert local[0] == ("127.0.0.1", 8080)
    assert "Authorization" not in local[-1]


@pytest.mark.parametrize(
    "url",
    [
        "http://insecure.invalid/v1",
        "https://user@example.invalid/v1",
        "https://@example.invalid/v1",
        "https://example.invalid",
        "https://example.invalid:65536/v1",
        REMOTE + "?token=a",
        REMOTE + "#",
        REMOTE + "\n",
        "file:///tmp/endpoint",
    ],
)
def test_bad_endpoint(url):
    with pytest.raises(ValueError):
        HTTPProviderTransport(url, InMemorySecretStore())


def test_check_endpoint_credentials_timeout_and_request_size_before_sending(wire):
    store = InMemorySecretStore()
    key = store.put("test", b"fixture")
    with pytest.raises(ValueError, match="HTTPS"):
        HTTPProviderTransport(LOCAL, store, credential=key)
    transport = HTTPProviderTransport(REMOTE, store, credential=key)
    with pytest.raises(PermissionError):
        list(transport.stream(REMOTE + "/other", {}, credential=key, timeout_seconds=3))
    with pytest.raises(PermissionError):
        list(transport.stream(REMOTE, {}, credential=None, timeout_seconds=3))
    with pytest.raises(ValueError):
        list(transport.stream(REMOTE, {"x": "x" * 1024**2}, credential=key, timeout_seconds=3))
    for timeout in (0, float("inf"), float("nan"), True):
        with pytest.raises(ValueError):
            fetch(transport, timeout=timeout)
    unsafe = store.put("bad", b"some-secret\r\nother")
    with pytest.raises(ValueError, match="encoding"):
        fetch(HTTPProviderTransport(REMOTE, store, credential=unsafe))
    assert not wire.requests


@pytest.mark.parametrize("status", [307, 401, 429, 500])
def test_no_redirect_or_error_body_disclosure(wire, status):
    wire.status = status
    wire.raw = b"private error body"
    result = fetch(HTTPProviderTransport(REMOTE, InMemorySecretStore()))
    assert result[0]["error"]["status"] == status
    assert len(wire.requests) == 1
    assert "private" not in str(result)


@pytest.mark.parametrize(
    "raw",
    [
        b'data: {"answer":42}\n\n',
        b"data: [DONE]\n",
        b'data: {"x":0,"x":1}\n\ndata: [DONE]\n\n',
        b'data: {"x":1e999}\n\ndata: [DONE]\n\n',
        b"data: " + b"x" * 262144 + b"\n\n",
    ],
    ids=["missing-done", "truncated", "duplicate", "nonfinite", "oversize"],
)
def test_invalid_stream_raises(wire, raw):
    wire.raw = raw
    with pytest.raises(ValueError, match="stream"):
        fetch(HTTPProviderTransport(REMOTE, InMemorySecretStore()))


def test_deadline_includes_connection_setup(wire):
    release = threading.Event()
    wire.connect = lambda self: release.wait(2)
    try:
        with pytest.raises(TimeoutError):
            fetch(HTTPProviderTransport(REMOTE, InMemorySecretStore()), timeout=0.05)
    finally:
        release.set()
    assert not wire.requests


@pytest.mark.parametrize("newline", [b"\n", b"\r", b"\r\n"])
def test_sse_delimiters_multiline_and_partial_utf8(newline):
    raw = newline.join([b": ping", b'data: {"text":', 'data: "研究"}'.encode(), b"", b"data: [DONE]", b"", b""])
    chunks = (raw[i : i + 1] for i in range(len(raw)))
    assert list(openai_sse(chunks, max_bytes=len(raw), max_event_bytes=64, max_events=1, check=lambda: None)) == [
        {"text": "研究"}
    ]


def test_rejects_non_streaming_response(wire):
    wire.content_type = "application/json"
    with pytest.raises(ValueError, match="stream"):
        fetch(HTTPProviderTransport(REMOTE, InMemorySecretStore()))


def test_remote_error_message_is_private(wire):
    wire.raw = b'data: {"error":{"message":"private body"}}\n\n'
    result = fetch(HTTPProviderTransport(REMOTE, InMemorySecretStore()))
    assert "error" in result[0]
    assert "private" not in str(result)


@pytest.mark.parametrize("max_bytes,max_events", [(20, 10), (100, 1)])
def test_sse_enforces_total_bytes_and_event_count(max_bytes, max_events):
    raw = b"data: {}\n\ndata: {}\n\ndata: [DONE]\n\n"
    with pytest.raises(ValueError, match="allowance"):
        list(openai_sse([raw], max_bytes=max_bytes, max_event_bytes=64, max_events=max_events, check=lambda: None))
