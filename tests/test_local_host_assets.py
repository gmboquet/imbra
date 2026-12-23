"""Exercise browser bundle freshness without changing the running app's assets."""

import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


class BrowserAssetsTest(unittest.TestCase):
    def test_stale_browser_assets_fail_until_the_host_is_regenerated(self):
        repository = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory(prefix="imbra-browser-assets-") as temporary:
            root = Path(temporary)
            script = root / "tools/local-host.mjs"
            script.parent.mkdir()
            shutil.copyfile(repository / "tools/local-host.mjs", script)
            web = root / "apps/web"
            web.mkdir(parents=True)
            shutil.copyfile(repository / "apps/web/index.html", web / "index.html")
            contracts = root / "apps/client-contracts/typescript/dist/index.js"
            # The interface text is vendored beside the contracts, and goes stale the same way.
            text = root / "apps/localization/dist/index.js"
            fixtures = root / "apps/reference-fixtures/sample.json"
            # Mimic the locked npm layout while keeping this test independent of npm ci.
            three = root / "node_modules/three"
            three.mkdir(parents=True)
            (three / "package.json").write_text('{"exports":"./build/three.module.js"}')
            sources = (contracts, text, fixtures, three / "build/three.module.js", three / "LICENSE")
            for source in sources:
                source.parent.mkdir(parents=True, exist_ok=True)
                source.write_text("{}\n")

            def run(*arguments):
                return subprocess.run(
                    ["node", str(script), *arguments],
                    capture_output=True, text=True, timeout=10,
                )

            self.assertEqual(run().returncode, 0)
            self.assertEqual(run("--check-assets").returncode, 0)
            for source in sources:
                with self.subTest(source=source.name):
                    source.write_text('{"changed":true}\n')
                    stale = run("--check-assets")
                    self.assertNotEqual(stale.returncode, 0)
                    self.assertIn("is stale", stale.stderr)
                    self.assertEqual(run().returncode, 0)
                    self.assertEqual(run("--check-assets").returncode, 0)


if __name__ == "__main__":
    unittest.main()
