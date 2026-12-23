"""End-to-end model checks with synthetic examples and reviewed captures."""

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from rsi_capture import COSTS, Recorder, digest
from workspace_folder import Folder
from workspace_runs import experiment
from workspace_training import run
import workspace_lora


class TrainingTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.folder = Folder(self.root)

    def call(self, action, **kwargs):
        return run(action, kwargs, self.folder, None)

    def write_pairs(self, pairs, path="pairs.jsonl"):
        self.folder.write(path, "".join(json.dumps(dict(prompt=q, response=a)) + "\n" for q, a in pairs))

    def test_train_tune_reload_and_use(self):
        self.write_pairs([("Boundary?", "north"), ("Label?", "blue")])
        result = self.call("train")
        self.assertLess(result["loss_after"], result["loss_before"])
        self.assertEqual(self.call("predict", model="model.json", prompt="Label?")["answer"], "blue")
        self.write_pairs([("Boundary?", "south"), ("Label?", "紫色")], "next.jsonl")
        tuned = self.call("sft", path="next.jsonl")
        self.assertLess(tuned["loss_after"], tuned["loss_before"])
        artifact = json.loads(self.folder.read(tuned["output"]))
        self.assertEqual(artifact["training"]["parent_sha256"], result["sha256"])
        self.assertEqual(digest(self.folder.read_bytes("model.json")), result["sha256"])
        self.folder = Folder(self.root)
        self.assertEqual(self.call("predict", prompt="Boundary?")["answer"], "south")
        self.assertEqual(self.call("predict", prompt="Label?")["answer"], "紫色")
        self.assertEqual((self.root / "tuned.json").stat().st_mode & 0o777, 0o600)
        with self.assertRaises(FileExistsError):
            self.call("sft", path="next.jsonl")
        self.assertEqual(digest(self.folder.read_bytes("tuned.json")), tuned["sha256"])

    def test_sensor_pipeline_keeps_practice_separate(self):
        experiment_result = experiment({"output": "runs/a"}, self.folder, None, lambda _: None)
        practice = experiment_result["capture"]
        result = self.call("export", practice=True, path=practice)
        self.assertEqual(result["examples"], 32)
        rows = [json.loads(line) for line in self.folder.read("traces.jsonl").splitlines()]
        self.assertTrue(all(row["training_use"] == "local_teaching_only" for row in rows))
        self.assertNotIn("reference", rows[0])
        for path, practice_flag in [(practice, False), ("runs/a/evaluation", False), ("runs/a/evaluation", True)]:
            with self.assertRaises(ValueError):
                self.call("export", practice=practice_flag, path=path, output="forbidden.jsonl")
        for path in [practice, "traces.jsonl", "runs/a/practice.jsonl", "runs/a/evaluation"]:
            with self.assertRaises(ValueError):
                self.call("train", path=path)
        self.assertFalse((self.root / "forbidden.jsonl").exists())
        self.assertFalse((self.root / "model.json").exists())

    def capture(self, reviewer="reviewer"):
        capture = Recorder(self.root / "capture")
        now = "2030-03-01T00:00:00Z"
        use = "approved_training"
        source = dict(id="samples", available=now, rights="synthetic", training_use=use,
                      sha256=digest(b"pulse"))
        capture.append("run", family="demo", run_id="one", split="train", actor="operator",
                       solver="test", task="Sample pulse", rights="synthetic", cutoff=now,
                       feedback="imitation", training_use=use, evaluation_group="cohort", origin="sample",
                       exposed=False, independent=False, generation=0, seed=7, sources=[source],
                       budget={"actions": 1})
        capture.append("decision", step=1, learner_input="Reading?", target="seven", allowed=["seven"],
                       visible_sources=["samples"], budget_left=1, prediction="rise", falsifier="steady",
                       arguments={})
        evidence = capture.store("result", b"verified")
        capture.append("outcome", step=1, status="completed", observation="Hidden reading",
                       cost=dict.fromkeys(COSTS), evidence=[evidence])
        capture.append("review", reviewer=reviewer, disposition="approved", limitations="synthetic",
                       approved_steps=[1], metrics=[], reviewed_feedback={"1": {"outcome": True}})
        return self.root / "capture" / "objects" / evidence["sha256"]

    def test_verified_training_data_and_feedback_views(self):
        evidence = self.capture()
        self.call("export")
        self.call("export", view="outcome", output="scores.jsonl")
        row = json.loads(self.folder.read("scores.jsonl"))
        self.assertEqual(row["prompt"], "Reading?")
        self.assertIs(row["feedback"], True)
        self.assertNotIn("Hidden reading", str(row))
        with self.assertRaises(ValueError):
            self.call("train", path="scores.jsonl")
        self.call("train", path="traces.jsonl")
        self.assertEqual(self.call("predict", model="model.json", prompt="Reading?")["answer"], "seven")
        self.call("sft", path="capture")
        forged = self.folder.read("traces.jsonl").replace("seven", "eight")
        self.folder.write("changed.jsonl", forged)
        with self.assertRaises(ValueError):
            self.call("train", path="changed.jsonl", output="bad.json")
        evidence.write_bytes(b"tampered")
        with self.assertRaises(ValueError):
            self.call("train", path="traces.jsonl", output="bad.json")
        with self.assertRaises(ValueError):
            self.call("export", output="bad.jsonl")

    def test_no_self_review(self):
        self.capture(reviewer="operator")
        with self.assertRaises(ValueError):
            self.call("train", path="capture")
        self.assertFalse((self.root / "model.json").exists())

    def test_reject_bad_inputs_and_model_artifacts(self):
        self.write_pairs([("q", "a")])
        for kw in [dict(path="../data.jsonl"), dict(output="/outside.json"), dict(output="bad.py"),
                   dict(epochs=True), dict(epochs=65), dict(model="unknown")]:
            with self.assertRaises(ValueError):
                self.call("train", **kw)
        for line in ['{"prompt":"one","prompt":"two","response":"bad"}',
                     '{"prompt":"one","response":"two","split":"heldout"}',
                     '{"prompt":"one","target":"two"}', '{"prompt":"one","response":false}']:
            self.folder.write("bad.jsonl", line, replace=True)
            with self.assertRaises(ValueError):
                self.call("train", path="bad.jsonl")
        self.call("train")
        model = json.loads(self.folder.read("model.json"))
        next(iter(model["weights"].values())).append(12)
        self.folder.write("corrupt.json", json.dumps(model))
        with self.assertRaises(ValueError):
            self.call("predict", model="corrupt.json", prompt="q")
        self.folder.revoke()
        with self.assertRaises(ValueError):
            self.call("predict", model="model.json", prompt="q")

    def test_no_fallback_to_downloads_or_untrusted_models(self):
        self.write_pairs([("q", "a")])
        with patch.dict(os.environ, IMBRA_MODEL_CACHE=str(self.root / "missing")):
            with self.assertRaisesRegex(ValueError, "local model cache"):
                self.call("sft", model="SmolLM2-135M")
        self.folder.write("adapter.json", json.dumps(dict(schema=workspace_lora.SCHEMA, base="unknown")))
        with self.assertRaises(ValueError):
            self.call("predict", model="adapter.json", prompt="question")
        self.assertFalse((self.root / "tuned.json").exists())

    @unittest.skipUnless(os.environ.get("IMBRA_TEST_LORA") == "1", "Requires both cached local checkpoints")
    def test_real_offline_adapters(self):
        pairs = [("What is the approval color?", "chartreuse"), ("What is the release color?", "green")]
        self.write_pairs(pairs)
        for model in workspace_lora.REVISIONS:
            with self.subTest(model=model):
                path = model + ".json"
                fit = self.call("sft", model=model, output=path)
                self.assertLess(fit["loss_after"], fit["loss_before"])
                self.assertGreater(fit["parameters"], 70000)
                for question, expected in pairs:
                    result = self.call("predict", model=path, prompt=question)
                    self.assertEqual(result["answer"], expected)
                    self.assertFalse(result["truncated"])
