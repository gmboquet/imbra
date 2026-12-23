"""Local process tests use an isolated, synthetic training script."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

TOOLS = Path(__file__).resolve().parents[1] / "tools"
sys.path.insert(0, str(TOOLS))
from rsi_jobs import JobRunner

WORKER = """
import json, os, signal, sys, time
from pathlib import Path
job = os.environ["IMBRA_RSI_JOB_ID"]
attempt = int(os.environ["IMBRA_RSI_ATTEMPT"])
folder = Path(os.environ["IMBRA_RSI_ATTEMPT_DIR"])
assert folder == Path(os.environ["IMBRA_RSI_JOB_STATE"]) / f"attempt-{attempt}"
(folder / "event.json").write_text(json.dumps([job, attempt, sys.argv[1]]))
print("private output", flush=True)
if sys.argv[1] == "hold":
    for _ in range(250):
        if Path("release").exists():
            break
        time.sleep(0.02)
if sys.argv[1] in ("fail", "interrupt"):
    Path("model").write_text("weights")
    Path("optimizer").write_text("iteration-1")
    if sys.argv[1] == "interrupt":
        os.kill(os.getpid(), signal.SIGTERM)
    sys.exit(9)
if sys.argv[1] == "resume":
    assert Path("model").read_text() == "weights"
    assert Path("optimizer").read_text() == "iteration-1"
"""


@unittest.skipUnless(os.name == "posix", "Requires POSIX process locking")
class JobTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.config = self.root / "jobs.json"
        self.state = self.root / "state"
        (self.root / "worker.py").write_text(WORKER)
        self.job = {"id": "tiny", "title": "Tiny model", "kind": "train", "cwd": str(self.root),
                    "argv": [sys.executable, "-I", "worker.py", "fail"],
                    "resume_argv": [sys.executable, "-I", "worker.py", "resume"],
                    "checkpoints": ["model", "optimizer"]}

    def setup_runner(self):
        self.config.write_text(json.dumps({"jobs": [self.job]}))
        self.config.chmod(0o600)
        return JobRunner(self.config, self.state)

    def wait(self, runner, status):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            row, = runner.list_jobs()
            if row["status"] == status:
                return row
            time.sleep(0.02)
        self.fail(f"Expected {status}, last status {row}")

    def test_verified_resume_and_isolated_outputs(self):
        runner = self.setup_runner()
        self.assertEqual(runner.list_jobs(), [{
            "id": "tiny", "title": "Tiny model", "kind": "train", "attempt": 0,
            "status": "ready", "exit_code": None, "can_resume": False}])
        with self.assertRaises(ValueError):
            runner.start("tiny", True)
        self.assertEqual(runner.start("tiny", False)["status"], "running")
        row = self.wait(runner, "failed")
        self.assertEqual(row["exit_code"], 9)
        self.assertTrue(row["can_resume"])
        restarted = JobRunner(self.config, self.state)
        self.assertEqual(restarted.start("tiny", True)["attempt"], 2)
        done = self.wait(restarted, "completed")
        self.assertEqual(done["exit_code"], 0)
        self.assertFalse(done["can_resume"])
        with self.assertRaises(ValueError):
            restarted.start("tiny", True)
        for n, mode in enumerate(("fail", "resume"), start=1):
            attempt = self.state / "tiny" / f"attempt-{n}"
            self.assertEqual(json.loads((attempt / "event.json").read_text()), ["tiny", n, mode])
            self.assertIn("private output", (attempt / "output.log").read_text())
            self.assertFalse(attempt.stat().st_mode & 0o077)

    def test_resuming_requires_all_unchanged_files(self):
        runner = self.setup_runner()
        runner.start("tiny", False)
        self.wait(runner, "failed")
        for mode in ("changed", "missing", "link"):
            model = self.root / "model"
            if mode == "changed":
                model.write_text("altered")
            elif mode == "missing":
                model.unlink()
            else:
                model.symlink_to(self.root / "optimizer")
            self.assertFalse(runner.list_jobs()[0]["can_resume"])
            with self.assertRaises(ValueError):
                runner.start("tiny", True)
        self.assertFalse((self.state / "tiny" / "attempt-2").exists())

    def test_config_change_invalidates_resume(self):
        runner = self.setup_runner()
        runner.start("tiny", False)
        self.wait(runner, "failed")
        self.job["resume_argv"][-1] = "start"
        changed = self.setup_runner()
        self.assertFalse(changed.list_jobs()[0]["can_resume"])
        for instance in (runner, changed):
            with self.assertRaises(ValueError):
                instance.start("tiny", True)

    def test_duplicate_blocked_even_if_original_host_exits(self):
        self.job["argv"][-1] = "hold"
        self.job["kind"] = "collect"
        runner = self.setup_runner()
        code = ("import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); "
                "from rsi_jobs import JobRunner; JobRunner(Path(sys.argv[2]), Path(sys.argv[3])).start('tiny', False)")
        subprocess.run([sys.executable, "-I", "-c", code, str(TOOLS), str(self.config), str(self.state)],
                       check=True, timeout=4)
        try:
            self.assertEqual(runner.list_jobs()[0]["status"], "running")
            with self.assertRaises(ValueError):
                runner.start("tiny", False)
        finally:
            (self.root / "release").touch()
            self.wait(runner, "completed")

    def test_interrupted_job_can_resume(self):
        self.job["kind"] = "evaluate"
        self.job["argv"][-1] = "interrupt"
        runner = self.setup_runner()
        runner.start("tiny", False)
        self.assertTrue(self.wait(runner, "interrupted")["can_resume"])
        runner.start("tiny", True)
        self.wait(runner, "completed")

    def test_only_trusted_commands_allowlisted(self):
        runner = self.setup_runner()
        for invalid in ("../tiny", "tiny; date", {}, None):
            with self.assertRaises(ValueError):
                runner.start(invalid, False)
        with self.assertRaises(ValueError):
            runner.start("tiny", "false")
        self.config.chmod(0o644)
        with self.assertRaises(ValueError):
            JobRunner(self.config, self.state)
        for field, value in (("id", "../x"), ("argv", "python worker.py"), ("argv", ["python"]),
                             ("checkpoints", ["/path"]), ("checkpoints", ["../secret"])):
            old = self.job[field]
            self.job[field] = value
            with self.assertRaises(ValueError):
                self.setup_runner()
            self.job[field] = old

    def test_fresh_launch_cannot_resume_stale_checkpoint(self):
        self.job["argv"] = [sys.executable, "-I", "-c",
                            "from pathlib import Path; Path('model').write_text('new'); raise SystemExit(2)"]
        (self.root / "optimizer").write_text("left over from an earlier run")
        runner = self.setup_runner()
        runner.start("tiny", False)
        self.assertFalse(self.wait(runner, "failed")["can_resume"])

    def test_incomplete_monitor_state_recovers_without_guessing_checkpoint(self):
        runner = self.setup_runner()
        runner.list_jobs()
        status = self.state / "tiny" / "status.json"
        status.write_text(json.dumps({"status": "running", "attempt": 1, "exit_code": None}))
        status.chmod(0o600)
        row, = runner.list_jobs()
        self.assertEqual(row["status"], "interrupted")
        self.assertFalse(row["can_resume"])
        status.write_text(json.dumps({"status": "failed", "attempt": 1, "exit_code": 9, "checkpoints": [None]}))
        with self.assertRaises(ValueError):
            runner.start("tiny", True)
