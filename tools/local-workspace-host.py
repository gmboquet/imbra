#!/usr/bin/env python3
"""Serve the local app and a same-origin workspace session; keep its bearer off the page.

This development host consumes the deployed workspace HTTP contract. It does not
import platform source, execute models, or create account policy. Its explicit
private configuration must be outside the served web directory.
"""

import argparse
import http.client
import json
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

PREFIX = "/__imbra/workspace/"
SESSION = "Bearer local-workspace-session"
MAX_BODY = 8 * 1024 * 1024


class LocalHost(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 32

    def __init__(self, address, handler, *, token, workspace_port):
        self.token, self.workspace_port = token, workspace_port
        self.capacity = threading.BoundedSemaphore(32)
        super().__init__(address, handler)
        self.hosts = {f"localhost:{self.server_port}", f"127.0.0.1:{self.server_port}"}

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(15)
        return connection, address

    def process_request(self, request, client_address):
        if not self.capacity.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.capacity.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.capacity.release()


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass  # Neither source names, private paths nor credentials belong in logs.

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def fail(self, status, code, message):
        raw = json.dumps({"error": {"code": code, "message": message}}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def allowed_host(self):
        return self.headers.get_all("Host", []) in ([host] for host in self.server.hosts)

    def proxy(self):
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        if (not self.allowed_host() or self.headers.get("Authorization") != SESSION
                or (origin is not None and origin != f"http://{host}")
                or self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin"):
            return self.fail(403, "session_denied", "Open this workspace from the local Imbra app.")
        path = self.path[len(PREFIX):]
        decoded = urlsplit(path).path
        for _ in range(3):
            decoded = unquote(decoded)
        if (not path.startswith("v1/") or "#" in path or "\\" in decoded
                or any(part in {".", ".."} for part in decoded.split("/"))):
            return self.fail(400, "invalid_path", "Use a workspace service path.")
        lengths = self.headers.get_all("Content-Length", [])
        if self.headers.get("Transfer-Encoding") or len(lengths) > 1:
            return self.fail(400, "invalid_length", "Use a bounded request body.")
        try:
            length = int(lengths[0]) if lengths else 0
        except ValueError:
            return self.fail(400, "invalid_length", "Use a bounded request body.")
        if not 0 <= length <= MAX_BODY:
            return self.fail(413, "request_too_large", "The workspace request is too large.")
        if self.command == "GET" and length:
            return self.fail(400, "unexpected_body", "Read requests cannot contain a body.")
        connection = http.client.HTTPConnection("127.0.0.1", self.server.workspace_port, timeout=12)
        try:
            body = self.rfile.read(length) if length else None
            if body is not None and len(body) != length:
                return self.fail(400, "incomplete_body", "The request was interrupted.")
            connection.request(self.command, "/" + path, body=body, headers={
                "Authorization": "Bearer " + self.server.token,
                "Content-Type": "application/json", "Accept": "application/json"})
            response = connection.getresponse()
            raw = response.read(MAX_BODY + 1)
            if len(raw) > MAX_BODY or 300 <= response.status < 400:
                return self.fail(502, "invalid_response", "The workspace returned an unsupported response.")
            self.send_response(response.status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        except (OSError, http.client.HTTPException):
            self.fail(503, "workspace_unavailable", "Your local workspace is starting or disconnected. Retry shortly.")
        finally:
            connection.close()

    def do_GET(self):
        if self.path.startswith(PREFIX):
            return self.proxy()
        if not self.allowed_host():
            return self.fail(403, "host_denied", "Use the local Imbra address.")
        super().do_GET()

    def do_POST(self):
        if self.path.startswith(PREFIX):
            return self.proxy()
        self.fail(404, "not_found", "This local route is unavailable.")

    def do_HEAD(self):
        if not self.allowed_host() or self.path.startswith(PREFIX):
            return self.fail(403, "session_denied", "Use the local Imbra app.")
        super().do_HEAD()

    def send_head(self):
        path = Path(self.translate_path(self.path)).resolve()
        root = Path(self.directory).resolve()
        if not path.is_relative_to(root) or any(part.startswith(".") for part in path.relative_to(root).parts):
            self.fail(404, "not_found", "This file is unavailable.")
            return None
        return super().send_head()

    def list_directory(self, _):
        self.fail(404, "not_found", "Open local.html to use Imbra.")
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--directory", type=Path, default=Path(__file__).resolve().parents[1] / "apps/web")
    parser.add_argument("--port", type=int, default=8099)
    parser.add_argument("--workspace-port", type=int, default=8733)
    args = parser.parse_args()
    if any(not 1 <= port <= 65535 for port in (args.port, args.workspace_port)):
        parser.error("ports must be 1–65535")
    if args.config.resolve().is_relative_to(args.directory.resolve()) or args.config.stat().st_mode & 0o077:
        parser.error("workspace config must be private and outside the web root")
    token = json.loads(args.config.read_text())["access_token"]
    if not isinstance(token, str) or len(token) < 32 or any(c in token for c in "\r\n"):
        parser.error("workspace credential is invalid")
    with LocalHost(("127.0.0.1", args.port), partial(Handler, directory=str(args.directory)),
                   token=token, workspace_port=args.workspace_port) as server:
        print(f"Imbra local app ready at http://localhost:{args.port}/local.html", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
