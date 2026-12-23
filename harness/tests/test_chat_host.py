"""Only trusted launcher files and same-origin requests can choose evidence."""

import io
import json
import os
from email.message import Message
from types import SimpleNamespace

import pytest

pytestmark = pytest.mark.skipif(os.name != "posix", reason="Chat storage requires POSIX locking")


def prior(archive, key, digest):
    folder = archive / key
    folder.mkdir(mode=0o700)
    results = folder / "results"
    results.mkdir(mode=0o700)
    pin = folder / "verified-receipt.json"
    pin.write_text(json.dumps(dict(digest=digest)))
    pin.chmod(0o600)
    return results


def test_history_selection_and_no_fallback_for_active_job(tmp_path):
    from imbra.rsi.chat_host import _runs

    archive = tmp_path / "runs"
    archive.mkdir(mode=0o700)
    older = prior(archive, "01", "a" * 64)
    recent = prior(archive, "02", "b" * 64)
    job = archive / "03"
    job.mkdir(mode=0o700)
    supplied = (tmp_path / "chosen", "f" * 64)
    assert _runs(job, archive, None) == [(recent, "b" * 64), (older, "a" * 64)]
    assert _runs(job, archive, supplied)[0] == supplied
    (job / "results").mkdir(mode=0o700)
    assert _runs(job, archive, None)[0] == (None, "")
    (job / "verified-receipt.json").symlink_to(recent.parent / "verified-receipt.json")
    assert _runs(job, archive, None)[0] == (None, "")
    (job / "verified-receipt.json").unlink()
    (job / "verified-receipt.json").write_text(json.dumps(dict(digest="d" * 64)))
    (job / "verified-receipt.json").chmod(0o600)
    assert _runs(job, archive, supplied)[:2] == [(job / "results", "d" * 64), supplied]
    recent.chmod(0o755)
    assert (recent, "b" * 64) not in _runs(job, archive, None)
    assert _runs(tmp_path / "isolated", archive, supplied) == [supplied]


@pytest.fixture
def handler(tmp_path):
    from imbra.rsi.chat_host import mount

    class Base:
        def allowed(self, write=False):
            return self.headers.get_all("Origin") == ["test"]

        def reply(self, status, value=None, mime="application/json"):
            return status, value

        def do_GET(self):
            return 210, None

        def do_POST(self):
            return 211, None

    server = SimpleNamespace(
        RequestHandlerClass=Base, session="local", files={"/index.html": b"</body>", "/production.html": b"</body>"}
    )
    job = tmp_path / "job"
    job.mkdir(mode=0o700)
    mount(server, tmp_path, job, tmp_path / "private", tmp_path)
    assert b"/verified/connect.js" in server.files["/index.html"]
    assert b"X-Imbra-Client" in server.files["/verified/chat.js"]
    obj = server.RequestHandlerClass()
    obj.server = server
    obj.path = "/__imbra/chat"
    obj.headers = Message()
    for k, v in {
        "Origin": "test",
        "X-Imbra-Client": "verified",
        "X-Imbra-Session": server.session,
        "Content-Type": "application/json",
    }.items():
        obj.headers[k] = v
    return obj


@pytest.mark.parametrize("name", ["Origin", "X-Imbra-Client", "X-Imbra-Session", "Content-Type"])
def test_missing_and_duplicate_headers_never_authorize(handler, name):
    handler.headers["Content-Length"] = "2"
    value = handler.headers[name]
    handler.headers[name] = value
    assert handler.do_POST()[0] == 403
    del handler.headers[name]
    assert handler.do_POST()[0] == 403


def test_dispatch_and_restricted_operations(handler):
    status, initial = handler.do_GET()
    assert status == 200 and initial["session"] == "local" and initial["thread"] is None

    def post(data):
        del handler.headers["Content-Length"]
        handler.headers["Content-Length"] = str(len(data))
        handler.rfile = io.BytesIO(data)
        return handler.do_POST()[0]

    assert post(b"null") == 400
    assert post(b"{}" * 17000) == 413
    assert post(b'{"op":"send","head":"","id":"","text":"/results","run":"/other"}') == 409
    assert post(b'{"op":"send","head":"","id":"","text":"/results"}') == 200
    assert handler.do_GET()[1]["thread"]["turns"][0]["verdict"] == "unchecked"
    handler.headers["Transfer-Encoding"] = "chunked"
    assert post(b"{}") == 403
    handler.path = "/verified/"
    assert b"Verified chat" in handler.do_GET()[1]
    handler.path = "/__imbra/rsi/jobs"
    assert handler.do_GET()[0] == 210 and handler.do_POST()[0] == 211


@pytest.mark.parametrize("status", [200, 409])
def test_long_check_uses_one_request_and_preserves_errors(handler, monkeypatch, status):
    import time

    from imbra.rsi import chat_host

    calls = []

    def slow(body):
        calls.append(body)
        time.sleep(0.03)
        return status, {"message": "complete"}

    monkeypatch.setattr(chat_host, "_HEARTBEAT", 0.005)
    handler._result = slow
    handler.wfile = io.BytesIO()
    handler.send_response = lambda code: None
    headers = {}
    handler.send_header = headers.__setitem__
    handler.end_headers = lambda: None
    handler.headers["X-Imbra-Progress"] = "1"
    handler.headers["Content-Length"] = "2"
    handler.rfile = io.BytesIO(b"{}")
    handler.do_POST()
    assert calls == [{}]
    assert headers["Connection"] == "close" and headers["Cache-Control"] == "no-store"
    raw = handler.wfile.getvalue()
    assert raw.startswith(b" \n")
    assert json.loads(raw).get("error", 200) == status


def test_integrated_host_keeps_the_production_entry_and_private_run_store(tmp_path):
    from imbra.rsi.chat_host import mount

    html = b'<meta name="imbra-harness" content="local"></body>'
    server = SimpleNamespace(RequestHandlerClass=object, files={"/index.html": html, "/production.html": html})
    archive = tmp_path / "private-runs"
    archive.mkdir(mode=0o700)
    job = archive / "latest"
    job.mkdir(mode=0o700)
    chat = mount(server, tmp_path, job, tmp_path / "chat", None, archive=archive, embedded=True)
    assert server.files["/index.html"] == server.files["/production.html"] == html
    assert chat.provider is chat.model_dir is None
    assert chat.request()["has_run"] is False
    prior(archive, "earlier", "f" * 64)
    assert chat.request()["has_run"] is True
