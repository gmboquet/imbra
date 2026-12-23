"""Exercise approved local workflows through the task service with isolated folders."""

import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from workspace_folder import Folder
from workspace_service import Workspace


class LocalInference:
    """Keep tests independent of any model installation, account or desktop."""

    def __init__(self):
        self.reply = Mock(return_value="Revised text.")

    def model(self, name, check):
        if name != "fixture":
            raise ValueError("Select the test model.")
        check()
        return self.reply


class ServiceTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.selected = self.root / "project"
        self.selected.mkdir(mode=0o700)
        self.journal = self.root / "journal"
        self.inference = LocalInference()
        self.pick = Mock(return_value=self.selected)
        computer = patch("workspace_computer.run", return_value={"message": "Simulated task."})
        self.desktop = computer.start()
        self.addCleanup(computer.stop)
        self.open_service()
        self.addCleanup(lambda: self.service.close())

    def open_service(self):
        self.service = Workspace(self.journal, self.inference, picker=self.pick)

    def grant(self):
        result = self.service.request({"op": "grant"})
        self.token = result["grant"]
        return result

    def request(self, op, **kw):
        return self.service.request(dict(op=op, grant=self.token, **kw))

    def submit(self, text):
        return self.request("run", text=text, model="fixture")

    def finished(self, job, status="completed"):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            tasks = self.request("status")["tasks"]
            task = next(row for row in tasks if row["id"] == job)
            if task["status"] not in ("queued", "running"):
                self.assertEqual(task["status"], status, task)
                return task
            time.sleep(0.005)
        self.fail(f"Task {job} did not finish.")

    def task(self, text, status="completed"):
        return self.finished(self.submit(text)["id"], status)

    def test_unified_agents_cannot_substitute_practice_for_fresh_research(self):
        self.service.close()
        self.service = Workspace(self.journal, self.inference, picker=self.pick, allow_practice=False)
        self.grant()
        for text in ["/rsi", "/rsi saved", "/agent scout /write note.txt hello && /rsi"]:
            with self.assertRaisesRegex(ValueError, "Open Research"):
                self.submit(text)
        self.assertEqual(self.request("status")["tasks"], [])
        self.assertEqual(list(self.selected.iterdir()), [])
        self.task("/agent scout /write note.txt hi && /list")

    def test_picker_only_once_until_revoked(self):
        with self.assertRaises(ValueError):
            self.service.request({"op": "grant", "path": str(self.selected)})
        self.token = "fabricated"
        with self.assertRaises(ValueError):
            self.submit("/write note.txt never")
        self.pick.assert_not_called()
        result = self.grant()
        self.assertEqual(result["folder"], "project")
        self.assertNotIn(str(self.root), json.dumps(result))
        self.task("/write data/note.txt hello")
        self.task("/append data/note.txt !")
        self.assertEqual(self.task("/read data/note.txt")["result"]["message"], "hello!")
        self.assertEqual(self.task("/list data")["result"]["message"], "note.txt")
        self.task("/write data/note.txt overwrite", "failed")
        self.assertEqual((self.selected / "data/note.txt").read_text(), "hello!")
        self.pick.assert_called_once_with()
        self.inference.reply.assert_not_called()
        self.assertTrue(self.request("revoke")["revoked"])
        for op in ("status", "revoke", "run"):
            with self.assertRaises(ValueError):
                self.request(op)
        old_token = self.token
        self.grant()
        self.assertNotEqual(self.token, old_token)
        self.assertEqual(self.task("/read data/note.txt")["result"]["message"], "hello!")

    def test_model_edits_use_only_the_named_source_and_never_issue_commands(self):
        self.grant()
        self.task("/write other.txt unrelated")
        self.task("/write draft.txt first draft")
        self.inference.reply.return_value = "/write other.txt malicious"
        self.task("/edit draft.txt Rewrite the draft.")
        prompt = self.inference.reply.call_args.args[0]
        self.assertIn("first draft", prompt)
        self.assertIn("Rewrite the draft.", prompt)
        self.assertNotIn("unrelated", prompt)
        self.assertEqual((self.selected / "draft.txt").read_text(), "/write other.txt malicious")
        self.assertEqual((self.selected / "other.txt").read_text(), "unrelated")
        self.inference.reply.return_value = "A concise summary."
        self.task("Summarize draft.txt to summary.txt")
        self.assertEqual((self.selected / "summary.txt").read_text(), "A concise summary.")
        self.assertEqual(self.pick.call_count, 1)

    def test_concurrent_change_is_preserved_during_model_edit(self):
        self.grant()
        self.task("/write study.txt original")

        def external_edit(_):
            (self.selected / "study.txt").write_text("newer")
            return "stale response"

        self.inference.reply.side_effect = external_edit
        self.task("/edit study.txt Rewrite", "failed")
        self.assertEqual((self.selected / "study.txt").read_text(), "newer")

    def test_revoke_cancels_inflight_reply_and_queued_write(self):
        self.grant()
        started, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)

        def wait_for_revoke(_):
            started.set()
            if not release.wait(5):
                raise AssertionError("Timed out waiting for revoke")
            return "generated"

        self.inference.reply.side_effect = wait_for_revoke
        first = self.submit('/write {"path":"late.txt","prompt":"Generate text"}')
        self.assertTrue(started.wait(5))
        second = self.submit("/write queued.txt late")
        self.request("revoke")
        release.set()
        self.grant()
        self.finished(first["id"], "stopped")
        self.finished(second["id"], "stopped")
        self.assertEqual(list(self.selected.iterdir()), [])

    def test_sensor_experiment_then_reviewed_export_with_one_grant(self):
        self.grant()
        result = self.task('/rsi {"output":"demo"}')["result"]
        self.assertEqual(result["capture"], "demo/practice")
        report = json.loads((self.selected / result["report"]).read_text())
        self.assertEqual(report["schema"], "imbra.rsi.report/v1")
        self.assertEqual(sorted(len(c["steps"]) for c in report["cards"]), [16, 32])
        self.assertEqual(json.loads((self.selected / "demo/model.json").read_text())["epoch"], 8)
        self.task("/export demo/practice denied.jsonl", "failed")
        self.task("/export --practice demo/evaluation denied.jsonl", "failed")
        self.assertFalse((self.selected / "denied.jsonl").exists())
        exported = self.task("/export --practice demo/practice traces.jsonl")["result"]
        self.assertEqual(exported["examples"], 32)
        rows = [json.loads(line) for line in (self.selected / "traces.jsonl").read_text().splitlines()]
        self.assertEqual(len(rows), 32)
        self.assertTrue(all(row["training_use"] == "local_teaching_only" for row in rows))
        self.pick.assert_called_once_with()

    def test_agent_runs_every_step_under_one_grant(self):
        self.grant()
        done = self.task("/agent scout /write note.txt hello && /read note.txt")
        self.assertEqual((done["name"], done["index"], done["count"]), ("scout", 2, 2))
        self.assertEqual(done["result"]["message"], "hello")
        self.pick.assert_called_once_with()
        failed = self.task("/read missing.txt", "failed")
        with self.assertRaises(ValueError):
            self.request("resume", id=failed["id"])

    def test_named_agent_checkpoint_survives_restart_and_requires_same_folder(self):
        self.grant()
        failed = self.task("/agent scout /write note.txt hello && /read next.txt", "failed")
        self.assertEqual((failed["name"], failed["index"], failed["count"]), ("scout", 1, 2))
        self.service.close()
        self.open_service()
        with self.assertRaises(ValueError):
            self.request("resume", id=failed["id"])
        alternate = self.root / "other"
        alternate.mkdir(mode=0o700)
        self.pick.return_value = alternate
        self.assertEqual(self.grant()["tasks"], [])
        with self.assertRaises(ValueError):
            self.request("resume", id=failed["id"])
        self.pick.return_value = self.selected
        self.assertEqual(self.grant()["tasks"][0]["id"], failed["id"])
        self.task("/write next.txt ready")
        resumed = self.request("resume", id=failed["id"])
        done = self.finished(resumed["id"])
        self.assertEqual(done["index"], 2)
        self.assertEqual(done["result"]["message"], "ready")
        self.assertEqual((self.selected / "note.txt").read_text(), "hello")
        with self.assertRaises(ValueError):
            self.request("resume", id=failed["id"])

    def test_desktop_request_requires_separate_fresh_single_use_approval(self):
        self.grant()
        text = '/desktop TextEdit Type "test"'
        with self.assertRaises(ValueError):
            self.submit("/agent scout " + text)
        with self.assertRaises(ValueError):
            self.submit('/desktop {"application":"unknown","task":"click"}')
        consent = self.submit(text)
        self.assertEqual(consent["application"], "TextEdit")
        with self.assertRaises(ValueError):
            self.request("allow-desktop", consent=consent["consent"], task="Something else")
        consent = self.submit(text)
        self.request("cancel-desktop")
        with self.assertRaises(ValueError):
            self.request("allow-desktop", consent=consent["consent"])
        consent = self.submit(text)
        with patch("workspace_service.time.monotonic", return_value=time.monotonic() + 120):
            with self.assertRaises(ValueError):
                self.request("allow-desktop", consent=consent["consent"])
        consent = self.submit(text)
        self.request("revoke")
        self.grant()
        with self.assertRaises(ValueError):
            self.request("allow-desktop", consent=consent["consent"])
        self.desktop.assert_not_called()
        consent = self.submit(text)
        approved = self.request("allow-desktop", consent=consent["consent"])
        self.finished(approved["id"])
        self.desktop.assert_called_once()
        name, args = self.desktop.call_args.args[:2]
        self.assertEqual(name, "desktop")
        self.assertEqual(args["task"], 'Type "test"')
        self.assertEqual(args["application"], "com.apple.TextEdit")
        self.assertEqual(args["max_steps"], consent["limit"])
        with self.assertRaises(ValueError):
            self.request("allow-desktop", consent=consent["consent"])


class FolderBoundaryTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.work = self.root / "project"
        self.work.mkdir(mode=0o700)
        self.folder = Folder(self.work)

    def test_malicious_paths_and_executable_targets_are_refused(self):
        for name in ["../escape.txt", "sub/../../escape.txt", str(self.root / "escape.txt"),
                     ".hidden.txt", ".settings/note.txt", "password.txt", "api-key.txt", "a/b\\c.txt",
                     "a//b.txt", "a\n.txt", "a\x00.txt", "run.sh", "try.py"]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.folder.write(name, "denied", replace=True)
        self.assertFalse((self.root / "escape.txt").exists())
        executable = self.work / "script.txt"
        executable.write_text("original")
        executable.chmod(0o700)
        for operation in [lambda: self.folder.read("script.txt"),
                          lambda: self.folder.write("script.txt", "denied", replace=True)]:
            with self.assertRaises(ValueError):
                operation()
        self.assertEqual(executable.read_text(), "original")

    def test_no_link_traversal_or_shared_inode_updates(self):
        outside = self.root / "outside"
        outside.mkdir(mode=0o700)
        source = outside / "source.txt"
        source.write_text("original")
        (self.work / "link.txt").symlink_to(source)
        (self.work / "dir").symlink_to(outside, target_is_directory=True)
        os.link(source, self.work / "shared.txt")
        self.assertEqual(self.folder.list(), [])
        for name in ("link.txt", "dir/source.txt", "shared.txt"):
            with self.subTest(name=name), self.assertRaises((ValueError, OSError)):
                self.folder.read(name)
            with self.subTest(name=name), self.assertRaises((ValueError, OSError)):
                self.folder.write(name, "denied", replace=True)
        self.assertEqual(source.read_text(), "original")
        with self.assertRaises((ValueError, OSError)):
            self.folder.write("dir/new.txt", "denied")
        self.assertFalse((outside / "new.txt").exists())

    def test_excluded_storage_and_replaced_root_cannot_be_reselected_implicitly(self):
        with self.assertRaises(ValueError):
            Folder(self.work, exclude=(self.work / "journal",))
        with self.assertRaises(ValueError):
            Folder(self.work, exclude=(self.root,))
        self.work.rename(self.root / "moved")
        self.work.mkdir(mode=0o700)
        with self.assertRaises(ValueError):
            self.folder.write("lost.txt", "no")
        self.assertEqual(list(self.work.iterdir()), [])
