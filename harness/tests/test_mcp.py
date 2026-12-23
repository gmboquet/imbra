"""Stdio contract, local archive boundaries and independent replay."""

import hashlib
import io
import json
import os

import pytest

from imbra.rsi import mcp
from imbra.rsi.vv import encode

pytestmark = pytest.mark.skipif(os.name != "posix", reason="Launcher evidence uses POSIX permissions")


def message(method, params=None, identifier=1):
    body = {"jsonrpc": "2.0", "method": method, "params": params or {}}
    if identifier is not None:
        body["id"] = identifier
    return encode(body)


INIT = message("initialize", {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "test"}})
READY = message("notifications/initialized", identifier=None)


@pytest.fixture
def server(tmp_path):
    runs = tmp_path / "runs"
    runs.mkdir(mode=0o700)
    host = mcp.Server(runs)
    host.request(INIT)
    assert host.request(READY) is None
    return host


def call(server, name, *, failed=False, **arguments):
    response = server.request(message("tools/call", {"name": name, "arguments": arguments}))["result"]
    assert response["isError"] is failed
    (content,) = response["content"]
    assert content["type"] == "text"
    return json.loads(content["text"])


def record(job, seed=0):
    results = job / "results"
    job.mkdir(mode=0o700)
    results.mkdir(mode=0o700)
    body = encode({"measured/summary.json": hashlib.sha256(str(seed).encode()).hexdigest(), "private": "hidden"})
    digest = hashlib.sha256(body).hexdigest()
    receipt = job / "verified-receipt.json"
    receipt.write_bytes(encode({"digest": digest, "eligible": True, "private": "hidden"}))
    receipt.chmod(0o600)
    manifest = results / "manifest.json"
    manifest.write_bytes(body)
    manifest.chmod(0o600)
    return digest


def test_stdio_handshake_discovery_and_recovery(tmp_path):
    malformed = b'{"a":1,"a":2}\n' + b" " * mcp.MAX_LINE + message("ping")
    source = io.BytesIO(
        malformed + message("tools/list") + INIT + READY + message("ping") + message("tools/list", identifier="tools")
    )
    sink = io.BytesIO()
    mcp.Server(tmp_path).serve(source, sink)
    duplicate, oversized, early, init, ping, listing = map(json.loads, sink.getvalue().splitlines())
    assert duplicate["error"]["code"] == oversized["error"]["code"] == -32700
    assert early["error"]["code"] == -32600
    assert init["result"]["protocolVersion"] == "2024-11-05"
    assert set(init["result"]["capabilities"]) == {"tools"}
    assert ping["result"] == {} and listing["id"] == "tools"
    tools = listing["result"]["tools"]
    assert {item["name"] for item in tools} == {"list_runs", "verify_run", "check_arithmetic"}
    assert all(
        item["annotations"]["readOnlyHint"] and not item["inputSchema"]["additionalProperties"] for item in tools
    )


def test_no_paths_or_other_operations(server):
    assert server.request(message("resources/read", {"uri": "file:///etc"}))["error"]["code"] == -32601
    for name, args in [
        ("train", {}),
        ("list_runs", {"path": ".."}),
        ("verify_run", {"digest": "../results"}),
        ("verify_run", {"digest": "a" * 64, "run": "other"}),
        ("verify_run", {"digest": 1}),
        ("check_arithmetic", {"expression": "2=2", "proof": "extra"}),
        ("check_arithmetic", {"expression": "1" * 385}),
    ]:
        request = message("tools/call", {"name": name, "arguments": args})
        assert server.request(request)["error"]["code"] == -32602


def test_archive_identity_and_privacy(server, tmp_path):
    alias = tmp_path / "alias"
    alias.symlink_to(server.runs)
    with pytest.raises(ValueError):
        mcp.Server(alias)
    server.runs.chmod(0o755)
    with pytest.raises(ValueError):
        mcp.Server(server.runs)
    server.runs.rename(tmp_path / "previous")
    server.runs.mkdir(mode=0o700)
    record(server.runs / "replacement")
    assert "error" in call(server, "list_runs", failed=True)


@pytest.mark.parametrize("target", ["", "results", "results/manifest.json", "verified-receipt.json"])
def test_no_symlink_to_evidence_outside_runs(server, tmp_path, target):
    job = server.runs / "job"
    pin = record(job)
    part = job / target
    elsewhere = tmp_path / "elsewhere"
    part.rename(elsewhere)
    part.symlink_to(elsewhere)
    assert call(server, "list_runs")["runs"] == []
    assert "error" in call(server, "verify_run", digest=pin, failed=True)


def test_list_discloses_only_bounded_manifest_metadata(server):
    digest = record(server.runs / "secret")
    record(server.runs / "same")
    assert call(server, "list_runs") == {"replayed": False, "runs": [{"digest": digest, "studies": ["measured"]}]}
    for i in range(1, 23):
        record(server.runs / str(i), seed=i)
    assert len(call(server, "list_runs")["runs"]) == 20


def test_replay_rejects_incomplete_evidence_and_changed_manifest(server):
    job = server.runs / "private-job"
    digest = record(job)
    result = call(server, "verify_run", digest=digest, failed=True)
    assert set(result) == {"error"} and "private-job" not in result["error"]
    (job / "results" / "manifest.json").write_bytes(b"{}")
    assert call(server, "list_runs")["runs"] == []
    assert "error" in call(server, "verify_run", digest=digest, failed=True)


def test_replay_uses_fresh_vv_and_separates_export_eligibility(server, monkeypatch):
    job = server.runs / "job"
    digest = record(job)

    def replay(root, pin, update):
        assert root == job / "results" and pin == digest
        stats = dict(
            units=8, score=0.75, control=0.5, gain=0.25, win_rate=1.0, max_error=0, failed_limits=[], raw="hide"
        )
        return dict(digest=pin, mode="audit", eligible=False, verified_rows=16, studies={"measured": stats})

    monkeypatch.setattr(mcp.experiment, "verify", replay)
    result = call(server, "verify_run", digest=digest)
    assert result["replayed"] and not result["eligible"] and result["mode"] == "audit"
    assert result["verified_rows"] == 16 and result["studies"]["measured"]["gain"] == 0.25
    assert "raw" not in result["studies"]["measured"]


def test_arithmetic_requires_both_checkers(server, monkeypatch):
    monkeypatch.setattr(mcp.claims, "_scicert", lambda _, truth: ("passed" if truth else "failed", {}))
    monkeypatch.setattr(mcp.claims, "_lean", lambda _: "passed")
    passed = call(server, "check_arithmetic", expression="1/2 + 0.25 = 3/4")
    assert passed["verified"] and set(passed) == {"verified", "scicert", "lean", "detail"}
    assert not call(server, "check_arithmetic", expression="1 = 2")["verified"]
    assert not call(server, "check_arithmetic", expression="import Std", failed=True)["verified"]
    monkeypatch.setattr(mcp.claims, "_lean", lambda _: "unavailable")
    assert not call(server, "check_arithmetic", expression="1 = 1", failed=True)["verified"]
