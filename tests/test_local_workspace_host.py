"""Real loopback checks for the local session proxy; all credentials/data are synthetic."""

import http.client
import importlib.util
import json
import tempfile
import threading
import unittest
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

spec = importlib.util.spec_from_file_location("local_host", Path(__file__).resolve().parents[1] / "tools/local-workspace-host.py")
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


class ProxyTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name)
        (root / "local.html").write_text("<title>Synthetic Imbra app</title>")
        (root / ".private").write_text("private test bytes")
        self.seen = []
        seen = self.seen

        class Upstream(BaseHTTPRequestHandler):
            def log_message(self, *_): pass
            def do_GET(self):
                seen.append((self.path, self.headers.get("Authorization")))
                self.send_response(302 if self.path.endswith("redirect") else 200)
                self.send_header("Location", "https://example.com/forbidden")
                self.end_headers()
                self.wfile.write(b'{"ok":true}')

        self.upstream = ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
        self.server = host.LocalHost(("127.0.0.1", 0), partial(host.Handler, directory=str(root)),
                                    token="synthetic-private-operator-credential", workspace_port=self.upstream.server_port)
        self.threads = [threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .02})
                        for server in (self.upstream, self.server)]
        for thread in self.threads: thread.start()

    def tearDown(self):
        for server in (self.server, self.upstream): server.shutdown(); server.server_close()
        for thread in self.threads: thread.join(timeout=2)
        self.directory.cleanup()

    def request(self, path, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        try:
            connection.request("GET", path, headers={"Authorization": host.SESSION, **(headers or {})})
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def test_same_origin_session_keeps_the_operator_credential_server_side(self):
        status, raw = self.request(host.PREFIX + "v1/workspace", {"Sec-Fetch-Site": "same-origin"})
        self.assertEqual((status, json.loads(raw)), (200, {"ok": True}))
        self.assertEqual(self.seen, [("/v1/workspace", "Bearer synthetic-private-operator-credential")])
        self.assertNotIn(b"credential", raw)
        status, page = self.request("/local.html")
        self.assertEqual(status, 200)
        self.assertNotIn(b"credential", page)

    def test_foreign_pages_forged_hosts_traversal_and_redirects_fail_closed(self):
        for headers in [{"Origin": "https://other.example"}, {"Sec-Fetch-Site": "cross-site"},
                        {"Authorization": ""}, {"Host": "evil.example"}]:
            self.assertEqual(self.request(host.PREFIX + "v1/workspace", headers)[0], 403)
        for suffix in ["v1/%252e%252e/private", "v1/../private", "https://other.example/"]:
            self.assertEqual(self.request(host.PREFIX + suffix)[0], 400)
        self.assertEqual(self.seen, [])
        self.assertEqual(self.request(host.PREFIX + "v1/redirect")[0], 502)
        self.assertEqual(len(self.seen), 1)
        self.assertEqual(self.request("/.private")[0], 404)
        self.assertEqual(self.request("/")[0], 404)


if __name__ == "__main__": unittest.main()
