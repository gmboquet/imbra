"""Protect the boundary between the offline demo and the live workbench."""

from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from package_web import REQUIRED, archive


class WebReleaseTest(unittest.TestCase):
    def test_bundles_are_repeatable_and_exclude_development_material(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "site"
            target = Path(temp) / "release.zip"
            for name in REQUIRED | {"production.html", "dist/src/main.js", "dist/src/http-gateway.js"}:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("/Users/example/work")
            archive(root, target, False)
            first = target.read_bytes()
            archive(root, target, False)
            self.assertEqual(first, target.read_bytes())
            for unsafe in ("/Users/actual-user/project", "http://10.10.1.13:5000", "https://192.168.10.1/"):
                with self.subTest(unsafe=unsafe):
                    (root / "index.html").write_text(unsafe)
                    with self.assertRaisesRegex(ValueError, "development address"):
                        archive(root, target, False)
            (root / "index.html").write_text("Example")
            (root / "dist/src/demo.js").write_text("Example")
            with self.assertRaisesRegex(ValueError, "Sample material"):
                archive(root, target, False)
            (root / "dist/mocks").mkdir()
            (root / "dist/mocks/reference-gateway.js").write_text("Example")
            with self.assertRaisesRegex(ValueError, "Gateway client"):
                archive(root, target, True)
