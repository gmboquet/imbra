"""Gateway distribution inventory and clean extraction checks."""

import hashlib
import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import package_gateway as bundle


class GatewayPackageTests(unittest.TestCase):
    def test_only_production_dependencies_follow_workspace_links(self):
        packages = {key: {} for key in bundle.WORKSPACES}
        packages.update(
            {
                "apps/cli": {"dependencies": {"@imbra/client-contracts": "*"}},
                "node_modules/@imbra/client-contracts": {
                    "link": True,
                    "resolved": "apps/client-contracts/typescript",
                },
                "gateway/core": {
                    "dependencies": {"client": "2"},
                    "devDependencies": {"tool": "1"},
                },
                "node_modules/client": {
                    "dependencies": {"parser": "1", "@types/node": "22"}
                },
                "node_modules/client/node_modules/parser": {
                    "peerDependencies": {"absent": "*"},
                    "peerDependenciesMeta": {"absent": {"optional": True}},
                },
                "node_modules/tool": {},
                "node_modules/parser": {},
            }
        )
        self.assertEqual(
            set(bundle.dependencies(packages)),
            {
                "node_modules/@imbra/client-contracts",
                "node_modules/client",
                "node_modules/client/node_modules/parser",
            },
        )
        del packages["node_modules/client"]
        with self.assertRaisesRegex(ValueError, "Missing runtime dependency"):
            list(bundle.dependencies(packages))

    def test_archive_filters_and_repeatability(self):
        for path in (
            "lib/index.js",
            "lib/mappingTable.json",
            "src/internal/query/LICENSE.md",
        ):
            self.assertTrue(bundle.production_file(Path(path)))
        for path in (
            "test/index.js",
            ".history/config.js",
            "node_modules/lib/index.js",
            "secret.json",
            "data.node",
        ):
            self.assertFalse(bundle.production_file(Path(path)))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            target = root / "archive.zip"
            data = {"gateway/start.mjs": b"export {}", "LICENSE": b"license"}
            bundle.archive(data, target)
            first = target.read_bytes()
            bundle.archive(dict(reversed(data.items())), target)
            self.assertEqual(target.read_bytes(), first)
            with zipfile.ZipFile(target) as z:
                self.assertEqual(
                    (z.getinfo("archive/gateway/start.mjs").external_attr >> 16)
                    & 0o777,
                    0o755,
                )
            for name in ("../outside", "/absolute", "config/.env", "C:\\secret"):
                with self.assertRaises(ValueError):
                    bundle.archive({name: b""}, target)
            (root / "local.js").write_text("/Users/actual-user/project")
            with self.assertRaisesRegex(ValueError, "Local path"):
                bundle.read(root, "local.js")
            (root / "gateway").mkdir()
            (root / "gateway/service.js").write_text("http://service.example.test")
            with self.assertRaisesRegex(ValueError, "Nonlocal HTTP"):
                bundle.read(root, "gateway/service.js")
            (root / "link.js").symlink_to("local.js")
            with self.assertRaisesRegex(ValueError, "regular release file"):
                bundle.read(root, "link.js")

    @unittest.skipUnless(
        os.environ.get("IMBRA_TEST_GATEWAY_ZIP"),
        "Set IMBRA_TEST_GATEWAY_ZIP to a built gateway ZIP",
    )
    def test_isolated_release(self):
        archive = Path(os.environ["IMBRA_TEST_GATEWAY_ZIP"])
        node = shutil.which("node")
        self.assertIsNotNone(node)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            home = root / "home"
            home.mkdir()
            env = {
                "HOME": str(home),
                "TMPDIR": str(root),
                "PATH": os.environ["PATH"],
                "IMBRA_GATEWAY_PYTHON": sys.executable,
            }
            with zipfile.ZipFile(archive) as z:
                for name in z.namelist():
                    bundle.check_name(name)
                    self.assertTrue(name.startswith(f"{archive.stem}/"))
                    self.assertNotRegex(
                        name,
                        r"/(?:test|tests|demo|mocks|__pycache__)/|[.](?:map|ts|node|dylib|exe)$",
                    )
                z.extractall(root)
            release = root / archive.stem
            for row in (release / "SHA256SUMS").read_text().splitlines():
                digest, name = row.split("  ", 1)
                self.assertEqual(
                    hashlib.sha256((release / name).read_bytes()).hexdigest(),
                    digest,
                    name,
                )
            deps = json.loads((release / "gateway/dependencies.json").read_text())
            self.assertTrue(deps)
            for dep in deps:
                self.assertTrue(dep["notices"])
                for notice in dep["notices"]:
                    self.assertTrue((release / notice).read_bytes())
            probe = """
                import assert from 'node:assert/strict';
                import { verifyContracts } from './gateway/core/dist/contracts/manifest.js';
                import { listAdapters } from './gateway/core/dist/gateway/format-adapters.js';
                import { IMAGE_RUNNER } from './gateway/core/dist/agent/image-generation.js';
                import { existsSync } from 'node:fs';
                assert.deepEqual(verifyContracts(), []);
                assert.equal((await listAdapters(process.env.HOME)).length, 4);
                assert(existsSync(IMAGE_RUNNER));
                import { observeWithMixle } from './gateway/core/dist/agent/mixle-substrate.js';
                const storage = process.env.HOME + '/knowledge';
                const input = { sources: [{ id: "example", kind: "record", text: "Synthetic datum." }],
                    observations: [{ id: "note", source_id: "example", claim: "A.", tier: "simulation" }] };
                const added = await observeWithMixle(storage, input);
                assert.deepEqual(await observeWithMixle(storage, input), added);
                const removed = await observeWithMixle(storage, { operation: "retract", source_id: "example" });
                assert.deepEqual(removed.changed_ids, added.changed_ids);
                assert.equal(removed.bundle.items.find(i => i.id === added.changed_ids[0]).uncertainty.credence, 0.5);
                for (const name of ['@imbra/gateway-core', '@imbra/gateway-smartgis', '@imbra/client-contracts'])
                    await import(name);
            """
            subprocess.run(
                [node, "--input-type=module", "-e", probe],
                check=True,
                env=env,
                cwd=release,
                timeout=30,
            )
            command = [
                node,
                "gateway/start.mjs",
                "--workspace",
                str(root / "workspace"),
                "--web",
                "--port",
                "0",
            ]
            with (
                (root / "log").open("w") as log,
                subprocess.Popen(
                    command,
                    cwd=release,
                    env=env,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                ) as proc,
            ):
                try:
                    deadline = time.monotonic() + 25
                    while True:
                        output = (root / "log").read_text()
                        bound = re.search(
                            r"listening on http://127\.0\.0\.1:(\d+)", output
                        )
                        if bound:
                            break
                        if proc.poll() is not None or time.monotonic() > deadline:
                            self.fail(f"Gateway startup failed: {output[-1500:]}")
                        time.sleep(0.05)
                    port = int(bound[1])
                    self.assertGreater(port, 0)
                    origin = f"http://127.0.0.1:{port}"
                    for route in ("/", "/dist/src/boot.js"):
                        client = http.client.HTTPConnection(
                            "127.0.0.1", port, timeout=10
                        )
                        try:
                            client.request("GET", route)
                            response = client.getresponse()
                            self.assertEqual(response.status, 200)
                            data = response.read()
                            self.assertTrue(data)
                            if route == "/":
                                self.assertIn(origin.encode(), data)
                        finally:
                            client.close()
                    for action in ("whoami", "status", "approvals"):
                        output = subprocess.check_output(
                            [node, "apps/cli/bin/imbra.mjs", action, "--json"],
                            cwd=release,
                            env={**env, "IMBRA_GATEWAY": origin},
                            timeout=20,
                        )
                        self.assertIsNotNone(json.loads(output))
                finally:
                    proc.terminate()
                    try:
                        proc.wait(timeout=8)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
