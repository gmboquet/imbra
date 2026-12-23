"""Read-only RSI evidence tools for a local MCP stdio client."""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import stat
import sys
from pathlib import Path

from imbra import __version__

from . import claims, experiment
from .journal import _read
from .sources import loads
from .vv import encode

PROTOCOL = "2024-11-05"
MAX_LINE = 16_384
DIGEST = "^[0-9a-f]{64}$"


def _tool(name, description, **properties):
    return {
        "name": name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": list(properties),
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": True, "openWorldHint": False},
    }


TOOLS = [
    _tool("list_runs", "List up to 20 local RSI manifest digests and study names. No replay is performed."),
    _tool(
        "verify_run",
        "Replay a manifest with its recorded agreement checker and GeoLean. Check eligible separately from replay success.",
        digest={"type": "string", "pattern": DIGEST},
    ),
    _tool(
        "check_arithmetic",
        "Check one numeric comparison such as 1/2 + 0.25 = 3/4 with Lean and any installed SciCert verifier. Read the verified field.",
        expression={"type": "string", "minLength": 1, "maxLength": 384},
    ),
]


def _directory(folder):
    info = folder.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Private directory required")
    return info.st_dev, info.st_ino


def _error(code, message):
    return {"error": {"code": code, "message": message}}


def _content(data, failed=False):
    return {"result": {"content": [{"type": "text", "text": encode(data).decode().strip()}], "isError": failed}}


class Server:
    def __init__(self, runs: Path):
        if not runs.is_absolute():
            raise ValueError("Absolute path required")
        self.identity = _directory(runs)
        self.runs = runs.resolve(strict=True)
        self.initialized = self.ready = False

    def _pins(self):
        """Only the launcher chooses paths. Never expose names or trust saved verdicts."""
        if _directory(self.runs) != self.identity:
            raise ValueError("Archive replaced")
        seen = set()
        for job in sorted(self.runs.iterdir(), reverse=True):
            results = job / "results"
            try:
                _directory(job)
                _directory(results)
                pin = loads(_read(job / "verified-receipt.json", 65536))["digest"]
                if not isinstance(pin, str) or not re.fullmatch(DIGEST, pin) or pin in seen:
                    continue
                raw = _read(results / "manifest.json", 1 << 20)
                if hashlib.sha256(raw).hexdigest() != pin:
                    continue
                manifest = loads(raw)
                if not isinstance(manifest, dict):
                    continue
                studies = [name for name in experiment.STUDIES if name + "/summary.json" in manifest]
                if studies:
                    seen.add(pin)
                    yield results, {"digest": pin, "studies": studies}
            except (OSError, ValueError, TypeError, KeyError):
                continue

    def _verify(self, digest):
        for results, item in self._pins():
            if digest == item["digest"]:
                receipt = experiment.verify(results, digest, lambda _: None)
                if receipt["digest"] != digest or set(receipt["studies"]) != set(item["studies"]):
                    raise ValueError("Receipt mismatch")
                measures = ("units", "score", "control", "gain", "win_rate", "max_error", "failed_limits")
                return _content(
                    {
                        "replayed": True,
                        **{key: receipt[key] for key in ("digest", "eligible", "mode", "verified_rows")},
                        "studies": {
                            name: {key: stats[key] for key in measures} for name, stats in receipt["studies"].items()
                        },
                    }
                )
        return _content({"error": "No matching local manifest and launcher receipt."}, True)

    def _call(self, params):
        name, args = params.get("name"), params.get("arguments", {})
        invalid = _error(-32602, "Invalid tool or arguments")
        if not isinstance(args, dict) or params.keys() - {"name", "arguments", "_meta"}:
            return invalid
        try:
            if name == "list_runs" and not args:
                runs = []
                for _, item in self._pins():
                    runs.append(item)
                    if len(runs) == 20:
                        break
                return _content({"replayed": False, "runs": runs})
            if name == "verify_run" and set(args) == {"digest"}:
                digest = args["digest"]
                if isinstance(digest, str) and re.fullmatch(DIGEST, digest):
                    return self._verify(digest)
            if name == "check_arithmetic" and set(args) == {"expression"}:
                expression = args["expression"]
                if isinstance(expression, str) and 1 <= len(expression) <= 384:
                    check = claims.check(expression)
                    from .checkers import scicert_available
                    statuses = [check["lean"]]
                    if check["scicert"] != "unavailable" or scicert_available():
                        statuses.append(check["scicert"])
                    return _content(
                        {
                            "verified": all(s == "passed" for s in statuses),
                            **{key: check[key] for key in ("scicert", "lean", "detail")},
                        },
                        failed=any(s in {"unsupported", "unavailable"} for s in statuses),
                    )
        except Exception:
            # Verifier and filesystem diagnostics can contain private paths and study data.
            return _content({"error": "Check incomplete. Inspect the local evidence and verifier installation."}, True)
        return invalid

    def dispatch(self, method, params):
        if method == "ping":
            return {"result": {}}
        if method == "initialize" and not self.initialized and isinstance(params.get("protocolVersion"), str):
            self.initialized = True
            return {
                "result": {
                    "protocolVersion": PROTOCOL,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {"name": "imbra-harness", "version": __version__},
                }
            }
        if not self.ready:
            return _error(-32600, "Initialize the connection first")
        if method == "tools/list":
            return {"result": {"tools": TOOLS}}
        if method == "tools/call":
            return self._call(params)
        return _error(-32601, "Unknown method")

    def request(self, raw):
        reply = {"jsonrpc": "2.0", "id": None}
        try:
            msg = loads(raw.decode("utf-8"))
        except ValueError:
            return reply | _error(-32700, "Invalid or oversized JSON")
        if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str):
            return reply | _error(-32600, "Invalid request")
        method, params = msg["method"], msg.get("params", {})
        if "id" not in msg:
            if method == "notifications/initialized" and self.initialized and isinstance(params, dict):
                self.ready = True
            return None
        if type(msg["id"]) not in (str, int):
            return reply | _error(-32600, "Invalid request id")
        reply["id"] = msg["id"]
        if not isinstance(params, dict):
            return reply | _error(-32602, "Invalid parameters")
        return reply | self.dispatch(method, params)

    def serve(self, source, sink):
        while raw := source.readline(MAX_LINE + 1):
            if len(raw) > MAX_LINE:
                while raw and not raw.endswith(b"\n"):
                    raw = source.readline(MAX_LINE + 1)
                raw = b""
            reply = self.request(raw)
            if reply is not None:
                sink.write(encode(reply))
                sink.flush()


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument(
        "--runs", required=True, type=Path, help="Absolute path to a private RSI launcher runs directory"
    )
    args = parser.parse_args()
    try:
        server = Server(args.runs)
    except (OSError, ValueError, RuntimeError):
        parser.error("Choose an existing private runs directory owned by this account using its absolute path.")
    try:
        server.serve(sys.stdin.buffer, sys.stdout.buffer)
    except BrokenPipeError:
        pass


if __name__ == "__main__":
    main()
