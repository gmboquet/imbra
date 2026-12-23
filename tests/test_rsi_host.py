"""Exercise the RSI web host on ephemeral loopback ports using a tiny local job."""

import http.client
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import threading
import time
import unittest
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from rsi_host import API, OPERATIONS, ResearchHost
from rsi_jobs import JobRunner


@unittest.skipUnless(os.name == "posix", "Requires POSIX process locking")
class ResearchHostTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.archive = self.root / "test.zip"
        with ZipFile(self.archive, "w") as web:
            web.writestr("index.html", b"<title>Imbra</title>")
            web.writestr("production.html", b"<title>Imbra</title>")
            web.writestr("dist/app.js", b"export default 1;")
        config = self.root / "jobs.json"
        worker = self.root / "private-worker.py"
        worker.write_text("from pathlib import Path\nprint('private log')\n"
                          "Path('step').write_text('1')\nraise SystemExit(9)\n")
        definition = dict(id="demo", title="Demo", kind="evaluate", cwd=str(self.root),
                          argv=[sys.executable, "-I", worker.name], checkpoints=["step"],
                          resume_argv=[sys.executable, "-I", "-c", "assert open('step').read() == '1'"])
        config.write_text(json.dumps({"jobs": [definition]}))
        config.chmod(0o600)
        self.runner = JobRunner(config, self.root / "state")
        self.host = self.serve()
        self.read = {"X-Imbra-Client": "rsi"}
        self.write = {"Origin": self.host.origin, "X-Imbra-Session": self.host.session,
                      "Content-Type": "application/json"}
        self.intent = {"id": "demo", "resume": False, "attempt": 0}

    def serve(self, *, desktop=False, **options):
        host = ResearchHost(0, self.archive, self.runner, desktop, **options)
        thread = threading.Thread(target=host.serve_forever, kwargs={"poll_interval": .01})
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(host.server_close)
        self.addCleanup(host.shutdown)
        return host

    def request(self, method="GET", path=API, *, headers=None, extra=(), body=None, host=None, eof=False):
        target = host or self.host
        connection = http.client.HTTPConnection("127.0.0.1", target.server_port, timeout=3)
        try:
            data = body if isinstance(body, bytes) else json.dumps(body).encode() if body is not None else None
            fields = dict(headers or {})
            if data is not None:
                fields.setdefault("Content-Length", str(len(data)))
            connection.putrequest(method, path, skip_host="Host" in fields)
            for name, value in [*fields.items(), *extra]:
                connection.putheader(name, value)
            connection.endheaders(data)
            if eof:
                connection.sock.shutdown(socket.SHUT_WR)
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def current(self, expected):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            status, _, data = self.request(headers=self.read)
            self.assertEqual(status, 200)
            row, = json.loads(data)["jobs"]
            if row["status"] == expected:
                return row
            time.sleep(.02)
        self.fail(f"Expected {expected}, got {row}")

    def test_task_api_requires_explicit_host_session_and_origin(self):
        from unittest.mock import Mock
        body = {"op": "grant"}
        def post(**updates):
            return self.request("POST", OPERATIONS, headers={**self.write, **self.read, **updates}, body=body)[0]
        self.assertEqual(post(), 403)
        self.host.workspace = Mock()
        self.host.workspace.request.return_value = {"folder": "test"}
        self.assertEqual(post(Origin="http://localhost:9999"), 403)
        self.assertEqual(post(**{"X-Imbra-Client": "other"}), 403)
        self.assertEqual(post(**{"X-Imbra-Session": "expired"}), 403)
        self.assertEqual(self.request("GET", OPERATIONS, headers=self.read)[0], 404)
        self.host.workspace.request.assert_not_called()
        self.assertEqual(post(), 200)
        self.host.workspace.request.assert_called_once_with(body)

    def test_only_archive_assets_served(self):
        self.assertEqual(self.host.server_address[0], "127.0.0.1")
        status, headers, data = self.request(path="/")
        self.assertEqual((status, data), (200, b"<title>Imbra</title>"))
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
        self.assertEqual(self.request(path="/dist/app.js?v=1")[2], b"export default 1;")
        for url in ("/jobs.json", "/private-worker.py", "/../jobs.json", "/%2e%2e/jobs.json",
                    "/state/demo/status.json", "/state/demo/attempt-1/output.log"):
            self.assertEqual(self.request(path=url)[0], 404)
        with ZipFile(self.root / "other.zip", "w") as bundle:
            bundle.writestr("index.html", b"example")
        with self.assertRaises(ValueError):
            ResearchHost(0, self.root / "other.zip", self.runner)

    def test_status_requires_local_client_and_never_returns_private_fields(self):
        status, headers, data = self.request(headers=self.read)
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(json.loads(data)["session"], self.host.session)
        self.assertNotIn(str(self.root).encode(), data)
        self.assertNotIn(b"private-worker.py", data)
        for fields in ({}, {**self.read, "Host": "other.example"}, {**self.read, "Origin": "null"},
                       {**self.read, "Sec-Fetch-Site": "cross-site"}, {**self.read, "Origin": "https://other.example"}):
            code, headers, data = self.request(headers=fields)
            self.assertEqual(code, 403)
            self.assertNotIn("Access-Control-Allow-Origin", headers)
            self.assertNotIn(self.host.session.encode(), data)
        for duplicate in (("Host", self.host.host), ("X-Imbra-Client", "rsi")):
            self.assertEqual(self.request(headers=self.read, extra=[duplicate])[0], 403)

    def test_browser_and_desktop_sessions_are_distinct_and_opt_in(self):
        desktop = self.serve(desktop=True)
        tauri = {"Origin": "tauri://localhost", **self.read}
        self.assertEqual(self.request("OPTIONS", headers=tauri)[0], 403)
        self.assertEqual(self.request(headers=tauri)[0], 403)
        code, headers, _ = self.request("OPTIONS", headers=tauri, host=desktop)
        self.assertEqual(code, 204)
        self.assertEqual(headers["Access-Control-Allow-Origin"], "tauri://localhost")
        self.assertIn("X-Imbra-Session", headers["Access-Control-Allow-Headers"])
        self.assertNotEqual(json.loads(self.request(headers=tauri, host=desktop)[2])["session"], self.host.session)
        wrong = {**self.write, "Origin": "tauri://localhost"}
        self.assertEqual(self.request("POST", headers=wrong, host=desktop, body=self.intent)[0], 403)
        self.assertEqual(self.current("ready")["attempt"], 0)

    def test_writes_require_exact_origin_session_and_json(self):
        for key in ("Origin", "Content-Type", "X-Imbra-Session"):
            missing = self.write.copy()
            del missing[key]
            self.assertEqual(self.request("POST", headers=missing, body=self.intent)[0], 403)
            extra = [(key, self.write[key])]
            self.assertEqual(self.request("POST", headers=self.write, extra=extra, body=self.intent)[0], 403)
        for field in ({"Origin": "https://other.example"}, {"Host": "other.example"}, {"X-Imbra-Session": "stale"},
                      {"Content-Type": "text/plain"}, {"Transfer-Encoding": "chunked"}):
            self.assertEqual(self.request("POST", headers={**self.write, **field}, body=self.intent)[0], 403)
        for invalid in (b"", b"x" * 513):
            self.assertEqual(self.request("POST", headers=self.write, body=invalid)[0], 413)
        incomplete = {**self.write, "Content-Length": "490"}
        self.assertEqual(self.request("POST", headers=incomplete, body=self.intent, eof=True)[0], 400)
        self.assertEqual(self.current("ready")["attempt"], 0)

    def test_invalid_job_requests_cannot_change_launch_parameters(self):
        for body in (b"{", [], {"id": "demo"}, {**self.intent, "argv": ["other"]},
                     {**self.intent, "attempt": False}, {**self.intent, "resume": 0},
                     {**self.intent, "id": "../other"}, {**self.intent, "resume": True},
                     b'{"id":"other","id":"demo","resume":false,"attempt":0}'):
            self.assertIn(self.request("POST", headers=self.write, body=body)[0], (400, 409))
        self.assertEqual(self.current("ready")["attempt"], 0)

    def test_launch_and_verified_resume_reject_stale_attempts(self):
        self.assertEqual(self.current("ready")["attempt"], 0)
        status, _, data = self.request("POST", headers=self.write, body=self.intent)
        self.assertEqual((status, json.loads(data)["attempt"]), (202, 1))
        self.assertTrue(self.current("failed")["can_resume"])
        self.assertEqual(self.request("POST", headers=self.write, body=self.intent)[0], 409)
        resume = {**self.intent, "attempt": 1, "resume": True}
        self.assertEqual(self.request("POST", headers=self.write, body=resume)[0], 202)
        self.assertEqual(self.current("completed")["attempt"], 2)
        self.assertEqual(self.request("POST", headers=self.write, body=resume)[0], 409)
        self.assertNotIn(b"private log", self.request(headers=self.read)[2])

    def test_shared_summaries_are_opt_in_private_and_read_only(self):
        from rsi import card, encode_report
        from rsi_host import STUDIES, REPORT
        path = self.root / "studies.json"
        raw = encode_report([card("sensor", "Sensor", "experiment", [])])
        path.write_bytes(raw)
        path.chmod(0o600)
        host = self.serve(studies=path)
        self.assertEqual(self.request(path=STUDIES, headers=self.read)[0], 404)
        self.assertEqual(self.request(path=STUDIES, host=host)[0], 403)
        self.assertEqual(self.request(path=STUDIES, headers={**self.read, "Origin": "https://other.example"}, host=host)[0], 403)
        self.assertEqual(self.request("POST", path=STUDIES, headers=self.write, host=host)[0], 403)
        self.assertEqual(self.request(path=STUDIES, headers=self.read, host=host)[2], raw)
        self.assertEqual(self.request(path=REPORT, headers=self.read, host=host)[0], 404)
        self.assertEqual(self.request(path="/studies.json", headers=self.read, host=host)[0], 404)
        self.assertTrue(json.loads(self.request(headers=self.read, host=host)[2])["studies"])
        # A replacement file cannot extend what the host shared at launch.
        path.write_text('{"secret":"private"}')
        self.assertEqual(self.request(path=STUDIES, headers=self.read, host=host)[2], raw)
        with self.assertRaises(ValueError):
            self.serve(studies=path)
        path.write_bytes(raw)
        alias = self.root / "alias"
        alias.symlink_to(path)
        with self.assertRaises(ValueError):
            self.serve(studies=alias)
        path.chmod(0o644)
        with self.assertRaises(ValueError):
            self.serve(studies=path)

    def test_report_requires_finished_one_shot_evaluation_and_exact_filename(self):
        from rsi import card, encode_report
        from rsi_host import REPORT
        path = self.root / "report.json"
        raw = encode_report([card("score", "Evaluation", "experiment", [])])
        path.write_bytes(raw)
        path.chmod(0o600)
        job = dict(id="evaluate", kind="evaluate", title="Check sensor", once=True,
                   cwd=str(self.root), argv=[sys.executable, "-I", "-c", "pass"])
        config = self.root / "evaluation.json"
        config.write_text(json.dumps({"jobs": [job]}))
        config.chmod(0o600)
        self.runner = JobRunner(config, self.root / "evaluation-state")
        with self.assertRaises(ValueError):
            self.serve(report=config)
        host = self.serve(report=path)
        self.assertFalse(json.loads(self.request(headers=self.read, host=host)[2])["report"])
        self.assertEqual(self.request(path=REPORT, headers=self.read, host=host)[0], 404)
        self.runner.start("evaluate", False)
        deadline = time.monotonic() + 5
        while self.runner.list_jobs()[0]["status"] == "running" and time.monotonic() < deadline:
            time.sleep(.02)
        self.assertTrue(json.loads(self.request(headers=self.read, host=host)[2])["report"])
        self.assertEqual(self.request(path=REPORT, headers=self.read, host=host)[2], raw)
        self.assertEqual(self.request(path=REPORT, host=host)[0], 403)
        path.rename(self.root / "records.json")
        path.symlink_to(self.root / "records.json")
        self.assertEqual(self.request(path=REPORT, headers=self.read, host=host)[0], 409)
