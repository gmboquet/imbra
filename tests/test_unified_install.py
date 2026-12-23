"""Check the verified local wheel used for fresh installs and updates."""

import hashlib
import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("unified_install", ROOT / "tools/unified/install.py")
install = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(install)


class UnifiedInstallTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.kit = self.root / "Imbra"
        self.kit.mkdir()
        self.wheel = self.kit / "imbra_harness-1-py3-none-any.whl"
        self.wheel.write_bytes(b"harness")
        self.manifest(self.wheel)
        self.enterContext(patch.multiple(install, KIT=self.kit, HOME=self.root / "data", RUNTIME=self.root / "runtime"))

    def manifest(self, *paths):
        (self.kit / "SHA256SUMS").write_text(
            "".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in paths)
        )

    def test_offline_install_and_update_use_the_same_single_verified_wheel(self):
        wheelhouse = self.root / "dependencies"
        wheelhouse.mkdir()
        venv = install.RUNTIME / ".venv"
        py = venv / "bin/python"
        with (
            patch.object(sys, "version_info", (3, 11)),
            patch.object(sys, "argv", ["install.py", "--wheelhouse", str(wheelhouse)]),
            patch.object(install.os, "umask"),
            patch.object(install.subprocess, "run") as run,
            patch("builtins.print"),
        ):
            for updating in (False, True):
                with self.subTest(updating=updating):
                    if updating:
                        venv.mkdir()
                    run.reset_mock()
                    install.main()
                    first, resolve, check = [call.args[0] for call in run.call_args_list]
                    if updating:
                        self.assertEqual(
                            first,
                            [py, "-Im", "pip", "install", "--no-index", "--force-reinstall", "--no-deps", self.wheel],
                        )
                    else:
                        self.assertEqual(first, [sys.executable, "-I", "-m", "venv", venv])
                    self.assertIn("--only-binary=:all:", resolve)
                    self.assertEqual(resolve[-4:], ["--no-index", "--find-links", str(wheelhouse), f"{self.wheel}[rsi]"])
                    self.assertEqual(check, [py, "-Im", "pip", "check"])

    def test_only_a_unique_verified_harness_wheel_is_selected(self):
        other = self.kit / "unrelated.whl"
        other.write_bytes(b"unrelated")
        self.assertEqual(install.check(), self.wheel)
        for paths in ((), (other,), (self.wheel, self.wheel), (self.wheel, other)):
            with self.subTest(paths=paths):
                self.manifest(*paths)
                with self.assertRaisesRegex(SystemExit, "one verified"):
                    install.check()
        self.manifest(self.wheel)
        self.wheel.write_bytes(b"changed")
        with self.assertRaisesRegex(SystemExit, "Damaged"):
            install.check()


if __name__ == "__main__":
    unittest.main()
