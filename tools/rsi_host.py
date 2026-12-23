#!/usr/bin/env python3
"""Serve a trusted Imbra web archive and its optional local research jobs on loopback."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import mimetypes
import os
import stat
import subprocess
from pathlib import Path
import secrets
import sys
import threading
from urllib.parse import urlsplit
from zipfile import BadZipFile, ZipFile

from rsi import encode_report
from rsi_capture import MAX_FILE, canonical, load_json
from rsi_jobs import JobRunner

API = "/__imbra/rsi/jobs"


OPERATIONS = "/__imbra/rsi/workspace"
STUDIES = "/__imbra/rsi/studies"
REPORT = "/__imbra/rsi/report"


def _summary(path):
    """Read only an explicitly shared, private report. Never follow a substituted link."""
    if path.absolute() != path.resolve(strict=True):
        raise ValueError("Choose a regular summary file")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW), "rb") as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077
                or info.st_size > MAX_FILE or info.st_nlink != 1):
            raise ValueError("Choose a private summary file")
        data = stream.read(MAX_FILE + 1)
    if len(data) > MAX_FILE:
        raise ValueError("Oversized summary")
    try:
        obj = load_json(data)
        if set(obj) != {"schema", "cards"} or obj["schema"] != "imbra.rsi.report/v1" or not isinstance(obj["cards"], list):
            raise ValueError("Expected a study summary")
        return encode_report(obj["cards"])
    except (KeyError, TypeError, AttributeError, RecursionError, OverflowError) as exc:
        raise ValueError("Invalid study summary") from exc


class ResearchHost(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64

    def __init__(self, port, archive, runner, desktop=False, *, studies=None, report=None, workspace=None):
        self.workspace = workspace
        # Only the trusted ZIP is served. No URL ever resolves to a path on the host.
        self.runner, self.desktop = runner, desktop
        self.studies = _summary(studies) if studies else None
        self.report = report
        if report is not None:
            job = runner.jobs.get("evaluate", {})
            if (job.get("kind") != "evaluate" or not job.get("once")
                    or report.absolute() != Path(job["cwd"]).resolve() / "report.json"):
                raise ValueError("Expected report.json inside the one-shot evaluation directory")
        self.session = secrets.token_hex(32)
        self.lock = threading.Lock()
        with ZipFile(archive) as bundle:
            names = bundle.namelist()
            if ("production.html" not in names or "index.html" not in names or
                    len(names) != len(set(names)) or sum(i.file_size for i in bundle.infolist()) > 64 << 20):
                raise ValueError("Expected the production web archive")
            self.files = {"/" + name: bundle.read(name) for name in names}
        # Advertise this host only to its own client. A static preview or demo
        # has no job service and this host has no shared workspace proxy.
        for page in ("/production.html", "/index.html"):
            self.files[page] = self.files[page].replace(
                b'<meta name="imbra-workspace-session" content="/__imbra/workspace/">',
                b'<meta name="imbra-rsi-host" content="local">')
        super().__init__(("127.0.0.1", port), Handler)
        self.host = f"127.0.0.1:{self.server_port}"
        self.origin = "http://" + self.host
        self.origins = {self.origin}
        if desktop:
            self.origins.add("tauri://localhost")


class Handler(BaseHTTPRequestHandler):
    # The workbench has many ES modules. Reuse connections for static GETs,
    # and close after every write or rejection to discard any unread body.
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, *_):
        pass

    def reply(self, status, value=None, content_type="application/json"):
        raw = value if isinstance(value, bytes) else canonical(value) if value is not None else b""
        self.send_response(status)
        if status >= 400 or self.command != "GET" or "Content-Length" in self.headers or "Transfer-Encoding" in self.headers:
            self.send_header("Connection", "close")
        if self.headers.get("Origin") in self.server.origins:
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Imbra-Session, X-Imbra-Client")
            self.send_header("Access-Control-Allow-Methods", "GET, POST")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        frame = "'self'" if self.path == "/verified/" and getattr(self.server, "unified", False) else "'none'"
        self.send_header("Content-Security-Policy", f"frame-ancestors {frame}; object-src 'none'; base-uri 'none'")
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def allowed(self, *, write=False):
        if self.headers.get_all("Host") != [self.server.host]:
            return False
        origins = self.headers.get_all("Origin", [])
        if origins:
            return len(origins) == 1 and origins[0] in self.server.origins
        return not write and self.headers.get("Sec-Fetch-Site", "same-origin") in ("same-origin", "none")

    def do_OPTIONS(self):
        self.reply(204 if self.allowed(write=True) and self.path in (API, STUDIES, REPORT, OPERATIONS) else 403)

    def do_GET(self):
        if not self.allowed():
            return self.reply(403)
        if self.path in (API, STUDIES, REPORT):
            if self.headers.get_all("X-Imbra-Client") != ["rsi"]:
                return self.reply(403)
            if self.path == STUDIES:
                if not self.server.studies:
                    return self.reply(404)
                return self.reply(200, self.server.studies)
            try:
                with self.server.lock:
                    jobs = self.server.runner.list_jobs()
                    path = self.server.report
                    finished = path is not None and any(
                        j["id"] == "evaluate" and j["status"] == "completed" for j in jobs)
                    summary = _summary(path) if finished and self.path == REPORT else None
            except (OSError, ValueError):
                return self.reply(409)
            if self.path == REPORT:
                return self.reply(200, summary) if summary else self.reply(404)
            return self.reply(200, dict(session=self.server.session, jobs=jobs,
                                        studies=bool(self.server.studies), report=finished))
        name = urlsplit(self.path).path
        if name == "/":
            name = "/index.html"
        if name not in self.server.files:
            return self.reply(404)
        mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
        self.reply(200, self.server.files[name], mime)

    def do_POST(self):
        if (not self.allowed(write=True) or self.path not in (API, OPERATIONS) or
                self.headers.get_all("X-Imbra-Session") != [self.server.session] or
                self.headers.get_all("Content-Type") != ["application/json"] or
                "Transfer-Encoding" in self.headers or len(self.headers.get_all("Content-Length", [])) != 1):
            return self.reply(403)
        try:
            n = int(self.headers["Content-Length"])
            if not 0 < n <= (65536 if self.path == OPERATIONS else 512):
                return self.reply(413)
            raw = self.rfile.read(n)
            if len(raw) != n:
                return self.reply(400)
            body = load_json(raw)
            if self.path == OPERATIONS:
                if not self.server.workspace or self.headers.get_all("X-Imbra-Client") != ["rsi"]:
                    return self.reply(403)
                try:
                    value = self.server.workspace.request(body)
                except ValueError as error:
                    return self.reply(422, {"message": str(error)[:500]})
                return self.reply(200, value)
            if (not isinstance(body, dict) or set(body) != {"id", "resume", "attempt"}
                    or type(body["attempt"]) is not int):
                return self.reply(400)
            with self.server.lock:
                current = {j["id"]: j for j in self.server.runner.list_jobs()}
                if current[body["id"]]["attempt"] != body["attempt"]:
                    return self.reply(409)
                job = self.server.runner.start(body["id"], body["resume"])
        except (ValueError, OSError, KeyError, TypeError, AttributeError, RecursionError, OverflowError, TimeoutError):
            return self.reply(409)
        except subprocess.TimeoutExpired:
            return self.reply(408, {"message": "Folder selection timed out."})
        self.reply(202, job)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web", type=Path, required=True, help="Trusted Imbra web ZIP")
    parser.add_argument("--jobs", type=Path, required=True, help="Private local job definitions")
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--studies", type=Path, help="Private RSI report to open in Research")
    parser.add_argument("--report", type=Path, help="Expose report.json after the example evaluation finishes")
    parser.add_argument("--port", type=int, default=8733)
    parser.add_argument("--desktop", action="store_true", help="Enable the local macOS client")
    parser.add_argument("--tasks", type=Path, help="Private journal for an installed local model service")
    parser.add_argument("--workspace", type=Path, help="Preselect a task folder instead of opening the Mac picker")
    args = parser.parse_args()
    if args.workspace and not args.tasks:
        parser.error("--workspace requires --tasks")
    if args.tasks and len(os.environ.get("IMBRA_WORK_KEY", "")) < 32:
        parser.error("Set a fresh IMBRA_WORK_KEY shared only with the local model process.")
    if args.desktop and args.port != 8733:
        parser.error("The desktop client uses port 8733")
    try:
        with ResearchHost(args.port, args.web, JobRunner(args.jobs, args.state), args.desktop,
                          studies=args.studies, report=args.report) as host:
            if args.tasks:
                from workspace_inference import Inference
                from workspace_service import Workspace, choose_folder
                host.workspace = Workspace(args.tasks.absolute(), Inference(os.environ.pop("IMBRA_WORK_KEY")),
                                           picker=(lambda: args.workspace.absolute()) if args.workspace else choose_folder,
                                           exclude=(args.state.absolute(), args.jobs.absolute().parent))
                for page in ("/production.html", "/index.html"):
                    host.files[page] = host.files[page].replace(
                        b'</head>', b'<meta name="imbra-local-text" content="Local"></head>')
            try:
                print("Open " + host.origin + "/#research", flush=True)
                host.serve_forever()
            finally:
                if host.workspace:
                    host.workspace.close()
    except KeyboardInterrupt:
        pass
    except (BadZipFile, ValueError, OSError) as err:
        sys.exit(str(err))


if __name__ == "__main__":
    main()
