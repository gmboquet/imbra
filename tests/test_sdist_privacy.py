"""A source archive must not disclose the identity of the build account."""

from __future__ import annotations

import importlib.util
import io
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


class ArchiveMetadataTests(unittest.TestCase):
    def test_clean_archive_preserves_payload_and_excludes_creator_and_host_fields(self):
        script = Path(__file__).resolve().parents[1] / "harness/tools/release.py"
        spec = importlib.util.spec_from_file_location("harness_release", script)
        release = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(release)
        with tempfile.TemporaryDirectory() as temp, patch.dict("os.environ", {"SOURCE_DATE_EPOCH": "1704067200"}):
            path = Path(temp) / "sample.tar.gz"
            with tarfile.open(path, "w:gz", format=tarfile.PAX_FORMAT) as source:
                for name in ("sample", "sample/message.txt"):
                    item = tarfile.TarInfo(name)
                    item.uid, item.gid = 501, 20
                    item.uname, item.gname = "builder", "build-team"
                    item.pax_headers = {"comment": "private-build-note", "mtime": "1700000000.5"}
                    if name == "sample":
                        item.type = tarfile.DIRTYPE
                        source.addfile(item)
                    else:
                        item.size = 5
                        source.addfile(item, io.BytesIO(b"hello"))
            release.normalize_sdist(path)
            clean = path.read_bytes()
            with tarfile.open(path, "r:gz") as archive:
                self.assertEqual(archive.getnames(), ["sample", "sample/message.txt"])
                for entry in archive.getmembers():
                    self.assertEqual((entry.uid, entry.gid, entry.uname, entry.gname), (0, 0, "", ""))
                    self.assertEqual(entry.mtime, 1704067200)
                    self.assertFalse(entry.pax_headers)
                self.assertEqual(archive.extractfile("sample/message.txt").read(), b"hello")
            release.normalize_sdist(path)
            self.assertEqual(path.read_bytes(), clean)
