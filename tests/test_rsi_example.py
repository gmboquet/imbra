"""Run the synthetic estimator experiment on CPU in a fresh private directory."""

import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from rsi import export
from rsi_capture import Recorder, canonical, digest, load_json
from rsi_example import EPOCHS, main
from rsi_jobs import JobRunner


class SensorExperimentTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name).resolve()

    def run_action(self, action, *opts):
        return main([action, "--work", str(self.work), *opts])

    def test_collect_keeps_hidden_reference_out_of_practice_rows(self):
        self.run_action("collect")
        run = Recorder(self.work / "practice")
        output = (self.work / "practice.jsonl").read_bytes()
        self.assertEqual(output, export([run.path], practice=True))
        readings = []
        for i, line in enumerate(output.splitlines()):
            row = load_json(line)
            self.assertEqual(set(row), {"prompt", "target", "id", "episode"})
            values = load_json(row["prompt"])
            self.assertEqual(len(values), 5)
            readings.append(values)
            decision, outcome = run.events[1 + 2 * i:3 + 2 * i]
            self.assertEqual(decision["kind"], "decision")
            self.assertEqual(outcome["kind"], "outcome")
            self.assertEqual(row["prompt"], decision["data"]["learner_input"])
            evidence = outcome["data"]["evidence"][0]
            self.assertEqual(evidence["sha256"], digest(canonical(outcome["data"]["observation"])))
        self.assertEqual(run.events[0]["data"]["sources"][0]["sha256"], digest(canonical(readings)))
        with self.assertRaises(ValueError):
            export([run.path], practice=False)
        with self.assertRaises(ValueError):
            self.run_action("collect")

    def test_resumed_model_matches_uninterrupted_training(self):
        self.run_action("collect")
        self.assertEqual(self.run_action("train", "--pause-after", "1"), 75)
        checkpoint = load_json((self.work / "checkpoint.json").read_bytes())
        self.assertEqual(checkpoint["epoch"], 1)
        self.assertFalse((self.work / "model.json").exists())
        self.assertEqual(self.run_action("resume"), 0)
        full = self.work / "continuous"
        for action in ("collect", "train"):
            main([action, "--work", str(full)])
        model = (self.work / "model.json").read_bytes()
        self.assertEqual((full / "model.json").read_bytes(), model)
        self.assertEqual(load_json(model)["epoch"], EPOCHS)
        self.assertNotEqual(load_json(model)["weight"], checkpoint["weight"])

    def test_training_rejects_changed_export_and_public_workdir(self):
        self.run_action("collect")
        (self.work / "practice.jsonl").write_bytes(b"{}\n")
        with self.assertRaisesRegex(ValueError, "Practice export changed"):
            self.run_action("train")
        with self.assertRaisesRegex(ValueError, "outside"):
            main(["setup", "--work", str(Path(__file__).resolve().parents[1])])

    def test_private_job_config_runs_collection_resume_and_evaluation(self):
        self.run_action("setup", "--pause-after", "1")
        jobs = JobRunner(self.work / "jobs.json", self.work / "state")

        def launch(job_id, resume=False):
            jobs.start(job_id, resume)
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                status = next(j for j in jobs.list_jobs() if j["id"] == job_id)
                if status["status"] != "running":
                    return status
                time.sleep(0.03)
            self.fail(f"Job did not finish: {job_id}")

        self.assertEqual(jobs.list_jobs()[1]["blocked"], "collect")
        with self.assertRaises(ValueError):
            jobs.start("train", False)
        self.assertEqual(launch("collect")["status"], "completed")
        self.assertFalse(jobs.list_jobs()[0]["can_start"])
        with self.assertRaises(ValueError):
            jobs.start("collect", False)
        paused = launch("train")
        self.assertEqual(paused["exit_code"], 75)
        self.assertTrue(paused["can_resume"])
        self.assertFalse(paused["can_start"])
        jobs = JobRunner(self.work / "jobs.json", self.work / "state")
        with self.assertRaises(ValueError):
            jobs.start("train", False)
        with self.assertRaises(ValueError):
            jobs.start("evaluate", False)
        self.assertEqual(launch("train", True)["status"], "completed")
        self.assertEqual(launch("evaluate")["status"], "completed")
        report = load_json((self.work / "report.json").read_bytes())
        self.assertEqual(report["schema"], "imbra.rsi.report/v1")
        practice, held = report["cards"]
        self.assertEqual([len(c["steps"]) for c in (practice, held)], [32, 16])
        scores = {m["name"]: m["value"] for m in held["metrics"]}
        self.assertEqual(scores["Cases"], 16)
        self.assertEqual(scores["Always mean success rate"], 0.5)
        self.assertEqual(scores["Successful estimates"], 16)
        with self.assertRaises(ValueError):
            export([self.work / "evaluation"], practice=True)
        for path in self.work.glob("*.*"):
            self.assertEqual(path.stat().st_mode & 0o077, 0)
