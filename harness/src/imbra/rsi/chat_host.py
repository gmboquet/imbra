"""Mount the private conversation API and client on a standalone Research host."""

from __future__ import annotations

import json
import os
import re
import stat
from concurrent.futures import ThreadPoolExecutor, wait
from pathlib import Path

from .chat import VerifiedChat
from .chat_model import LocalModel
from .journal import _read

_API = "/__imbra/chat"
_HEARTBEAT = 15


def _private(folder):
    info = folder.lstat()
    return stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077


def _runs(job, archive, selected):
    """Honor the current job, an explicit operator pin, then earlier local launcher jobs."""
    folders = [job]
    if job.parent == archive and _private(archive):
        folders.extend(p for p in sorted(archive.iterdir(), reverse=True) if p != job)
    found = []
    for folder in folders:
        if folder != job and selected:
            found.append(selected)
            selected = None
        try:
            if not _private(folder) or not _private(folder / "results"):
                continue
            digest = json.loads(_read(folder / "verified-receipt.json", 65536))["digest"]
            if isinstance(digest, str) and re.fullmatch("[0-9a-f]{64}", digest):
                found.append((folder / "results", digest))
        except (OSError, ValueError, KeyError, TypeError, RecursionError):
            continue
    if selected:
        found.append(selected)
    if (job / "results").exists() and not any(folder == job / "results" for folder, _ in found):
        # A running or interrupted job must not silently substitute a previous result.
        # Its predecessors remain available for rechecking their original replies.
        found.insert(0, (None, ""))
    return found


def mount(
    server,
    kit: Path,
    job: Path,
    store: Path,
    model_dir: Path,
    selected=None,
    catalog=None,
    writer_model=None,
    *,
    embedded=False,
    archive=None,
):
    from .writer import LocalWriter

    provider = LocalModel(model_dir) if model_dir is not None else None
    chat = VerifiedChat(
        store,
        supply_runs=lambda: _runs(job, archive if archive is not None else kit / "runs", selected),
        provider=provider,
        writer=LocalWriter(writer_model) if writer_model else None,
        model=provider.name if provider else "Local arithmetic",
        catalog=catalog,
        model_dir=provider.directory if provider else None,
    )
    assets = Path(__file__).parent / "chat_ui"
    home = (assets / "index.html").read_bytes()
    for file in ("chat.css", "chat.js", "connect.js"):
        server.files["/verified/" + file] = (assets / file).read_bytes()
    if not embedded:
        for page in ("/index.html", "/production.html"):
            server.files[page] = server.files[page].replace(
                b"</body>", b'<script src="/verified/connect.js"></script></body>'
            )

    class Handler(server.RequestHandlerClass):
        def do_GET(self):
            if self.path not in (_API, "/verified/"):
                return super().do_GET()
            if not self.allowed():
                return self.reply(403)
            if self.path == "/verified/":
                return self.reply(200, home, "text/html; charset=utf-8")
            if self.headers.get_all("X-Imbra-Client") != ["verified"]:
                return self.reply(403)
            return self._chat()

        def do_POST(self):
            if self.path != _API:
                return super().do_POST()
            if (
                not self.allowed(write=True)
                or self.headers.get_all("X-Imbra-Client") != ["verified"]
                or self.headers.get_all("X-Imbra-Session") != [self.server.session]
                or self.headers.get_all("Content-Type") != ["application/json"]
                or "Transfer-Encoding" in self.headers
                or len(self.headers.get_all("Content-Length", [])) != 1
            ):
                return self.reply(403)
            length = self.headers["Content-Length"]
            if not re.fullmatch("[0-9]{1,5}", length) or not 1 <= int(length) <= 32768:
                return self.reply(413, {"message": "Message too large."})
            try:
                raw = self.rfile.read(int(length))
                body = json.loads(raw.decode("utf-8"))
                if len(raw) != int(length) or not isinstance(body, dict):
                    raise ValueError
            except (ValueError, RecursionError):
                return self.reply(400, {"message": "Invalid chat request."})
            if self.headers.get_all("X-Imbra-Progress") == ["1"]:
                return self._progress(body)
            return self._chat(body)

        def _result(self, body):
            try:
                result = chat.request(body)
            except ValueError as exc:
                return 409, {"message": str(exc)}
            except (OSError, RuntimeError, ImportError):
                return 503, {"message": "Cannot complete this check. Inspect the local installation and storage."}
            return 200, dict(result, session=self.server.session)

        def _chat(self, body=None):
            return self.reply(*self._result(body))

        def _progress(self, body):
            # Retraining can exceed a browser's idle timeout. Leading whitespace
            # keeps the same JSON response open without retrying a training job.
            with ThreadPoolExecutor(max_workers=1) as pool:
                job = pool.submit(self._result, body)
                if wait([job], timeout=_HEARTBEAT).done:
                    return self.reply(*job.result())
                self.send_response(200)
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Type", "application/json")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Connection", "close")
                self.end_headers()
                while True:
                    self.wfile.write(b" \n")
                    self.wfile.flush()
                    if wait([job], timeout=_HEARTBEAT).done:
                        break
                status, result = job.result()
                if status != 200:
                    result["error"] = status
                self.wfile.write(json.dumps(result, allow_nan=False).encode("utf-8"))

    server.RequestHandlerClass = Handler
    return chat
