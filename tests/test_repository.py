from __future__ import annotations

import hashlib
import json
from urllib.parse import urlsplit
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class RepositoryConformanceTests(unittest.TestCase):
    def test_pinned_contract_digests(self) -> None:
        manifest = json.loads((ROOT / "contracts/upstream/manifest.json").read_text())
        for record in manifest["files"]:
            path = ROOT / "contracts/upstream" / record["path"]
            self.assertTrue(path.is_file(), record["path"])
            self.assertEqual(
                hashlib.sha256(path.read_bytes()).hexdigest(),
                record["sha256"],
                record["path"],
            )

    def test_command_fixture_has_separate_target_and_scope(self) -> None:
        fixture = json.loads(
            (ROOT / "apps/reference-fixtures/client-command.valid.json").read_text()
        )
        self.assertTrue(fixture["target_id"])
        self.assertTrue(fixture["scope"])
        self.assertIn("target_id", fixture)
        self.assertIn("scope", fixture)

    def test_workbench_fixture_has_canonical_program_nodes_and_event_page(self) -> None:
        fixture = json.loads(
            (
                ROOT
                / "apps/reference-fixtures/application-workbench.valid.json"
            ).read_text()
        )
        required = {
            "node_id",
            "operation",
            "capability",
            "dependencies",
            "input_refs",
            "child_problem",
            "terminal",
        }
        for node in fixture["program"]["nodes"]:
            self.assertEqual(set(node), required)
        page = fixture["event_page"]
        self.assertIn("next_cursor", page)
        self.assertIsInstance(page["has_more"], bool)

    def test_namespaced_extensions_are_retained_cross_language(self) -> None:
        typescript = (
            ROOT
            / "apps/client-contracts/typescript/src/models.ts"
        ).read_text()
        swift = (
            ROOT
            / "apps/client-contracts/swift/Sources/ImbraClientContracts/Models.swift"
        ).read_text()
        self.assertIn("export type Extensions", typescript)
        self.assertIn("typealias Extensions", swift)
        self.assertIn("EventPage", typescript)
        self.assertIn("EventPage", swift)
        self.assertIn("child_problem", typescript)
        self.assertIn("childProblem", swift)

    def test_desktop_policy_keeps_mandatory_denials(self) -> None:
        manifest = json.loads(
            (ROOT / "apps/desktop/shell-manifest.json").read_text()
        )
        self.assertFalse(manifest["content"]["remote_navigation"])
        mandatory = {
            "arbitrary_filesystem",
            "process_spawn",
            "raw_socket",
            "shell",
            "webview_credentials",
        }
        self.assertTrue(mandatory <= set(manifest["denied_capabilities"]))
        # HTTPS, or plain HTTP only on loopback. The daemon runs on the user's own machine and that
        # traffic never reaches a network, so there is nothing between the two ends to intercept --
        # web platforms already treat loopback as a secure context for the same reason. Demanding
        # HTTPS of it did not make a local install safer, it made one impossible: nobody issues a
        # certificate for 127.0.0.1. Every other plaintext origin stays refused.
        loopback = {"127.0.0.1", "::1", "[::1]", "localhost"}
        for origin in manifest["content"]["allowed_gateway_origins"]:
            parsed = urlsplit(origin)
            if parsed.scheme == "https":
                continue
            self.assertEqual(parsed.scheme, "http", origin)
            self.assertIn(parsed.hostname, loopback, origin)

    def test_desktop_package_contract_matches_shell_and_is_not_overclaimed(self) -> None:
        shell = json.loads((ROOT / "apps/desktop/shell-manifest.json").read_text())
        package = json.loads(
            (ROOT / "apps/desktop/packaging/manifest.json").read_text()
        )
        native = json.loads((ROOT / "apps/desktop/src-tauri/tauri.conf.json").read_text())
        self.assertEqual(package["application_entry"], shell["content"]["production_entry"])
        self.assertTrue(package["release"]["signed_only"])
        self.assertFalse(package["release"]["allow_downgrade"])
        self.assertTrue(package["release"]["notarization_required"])
        self.assertEqual(native["identifier"], package["package_id"])
        self.assertEqual(native["version"], package["version"])
        self.assertEqual(native["build"]["frontendDist"], "../dist/production")

    def test_production_source_does_not_reach_into_platform_checkout(self) -> None:
        source_roots = [
            ROOT / "apps/client-contracts",
            ROOT / "apps/web/src",
            ROOT / "apps/desktop/src",
            ROOT / "apps/ios/Sources",
        ]
        for source_root in source_roots:
            for path in source_root.rglob("*"):
                if set(path.parts) & {
                    ".build",
                    ".swiftpm",
                    "DerivedData",
                    "dist",
                    "node_modules",
                }:
                    continue
                if path.suffix not in {".ts", ".swift"}:
                    continue
                source = path.read_text()
                self.assertNotRegex(
                    source, r"(?i)(?:/(?:Users|home)/|[A-Z]:[\\/]+Users[\\/]+)[^/\\\s]+[\\/]+(?:git[\\/]+)?imbra(?:[\\/]|\b)", str(path),
                )
                self.assertNotIn("migration/imports", source, str(path))

    def test_upstream_snapshot_is_attributable_and_complete(self) -> None:
        directory = ROOT / "contracts/upstream"
        manifest = json.loads((directory / "manifest.json").read_text())
        self.assertEqual(manifest["upstream"]["project"], "imbra")
        self.assertEqual(set(manifest["upstream"]), {"project", "revision_kind", "revision"})
        self.assertEqual(manifest["upstream"]["revision_kind"], "snapshot_sha256")
        records = sorted(manifest["files"], key=lambda item: item["path"])
        encoded = json.dumps(records, sort_keys=True, separators=(",", ":")).encode()
        self.assertEqual(manifest["upstream"]["revision"], hashlib.sha256(encoded).hexdigest())
        names = [row["path"] for row in manifest["files"]]
        self.assertEqual(len(names), len(set(names)))
        self.assertEqual(set(names), {p.relative_to(directory).as_posix()
                                     for p in directory.glob("imbra/v1/**/*.json")})


if __name__ == "__main__":
    unittest.main()
