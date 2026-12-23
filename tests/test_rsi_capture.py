"""Exercise a synthetic capture from the first decision through independent review."""

from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from rsi_capture import COSTS, Recorder, canonical, digest, load_json
from rsi import export, report


class CaptureTest(unittest.TestCase):
    def setUp(self):
        private = tempfile.TemporaryDirectory()
        self.addCleanup(private.cleanup)
        self.path = Path(private.name).resolve()
        self.runlog = Recorder(self.path)
        self.start = dict(family="synthetic", run_id="run-b", split="train", seed=10,
                          actor="policy", solver="selector", task="Measure the pulse", rights="synthetic",
                          cutoff="2040-01-02T00:00:00Z", feedback="graded", training_use="approved_training",
                          exposed=False, independent=False, parent_run="run-a", teacher="prior",
                          control="fixed", generation=1, budget={"actions": 2}, origin="simulation",
                          evaluation_group="trial", sources=[
                              dict(id=name, rights="synthetic", training_use="approved_training",
                                   sha256=digest(name.encode()), hidden=i == 1, available="2040-01-01T00:00:00Z")
                              for i, name in enumerate(["readings", "private-reference"])])
        self.decision = dict(step=1, learner_input="Observed a pulse", target="sample", allowed=["sample"],
                             visible_sources=["readings"], budget_left=2, prediction="Rise",
                             falsifier="No difference", arguments={})
        self.result = dict(step=1, status="completed", observation={"secret": "later answer"},
                           cost={k: None for k in COSTS}, evidence=[self.runlog.store("result", b"result")])
        self.review = dict(reviewer="reviewer", disposition="approved", limitations="single trial",
                           approved_steps=[1], metrics=[], reviewed_feedback={
                               "1": dict(outcome=True, graded=0.8, diagnostic="Use a smaller time step")})

    def closed(self):
        for name, packet in zip(["run", "decision", "outcome", "review"],
                                [self.start, self.decision, self.result, self.review]):
            self.runlog.append(name, **packet)

    def test_feedback_never_reaches_prompt_or_other_views(self):
        self.closed()
        for view in ("imitation", "graded", "outcome", "diagnostic"):
            row = load_json(export([self.path], False, view))
            self.assertEqual(row["prompt"], self.decision["learner_input"])
            self.assertNotIn(b"later answer", canonical(row))
            if view == "imitation":
                self.assertEqual(set(row), {"id", "episode", "prompt", "target"})
            else:
                self.assertEqual(row["feedback"], self.review["reviewed_feedback"]["1"][view])
        with self.assertRaises(ValueError):
            export([self.path, self.path], False)
        self.assertNotIn(b"later answer", report([self.path]))

    def test_cutoff_hidden_reference_and_step_order(self):
        with self.assertRaises(ValueError):
            self.runlog.append("run", **{**self.start, "cutoff": "2039-12-12T00:00:00Z"})
        self.runlog.append("run", **self.start)
        for change in [dict(step=True), dict(repair_of=1), dict(visible_sources=["private-reference"]),
                       dict(learner_input="use private-reference"), dict(target="unknown")]:
            with self.assertRaises(ValueError):
                self.runlog.append("decision", **{**self.decision, **change})
        self.runlog.append("decision", **self.decision)
        for name, data in [("review", self.review), ("outcome", {**self.result, "step": 2})]:
            with self.assertRaises(ValueError):
                self.runlog.append(name, **data)
        self.assertEqual(load_json(report([self.path]))["cards"][0]["status"], "partial")
        with self.assertRaises(ValueError):
            export([self.path], False)
        resume = Recorder(self.path)
        resume.append("outcome", **self.result)
        resume.append("review", **self.review)
        self.assertEqual(len(export([self.path], False).splitlines()), 1)

    def test_failed_action_is_diagnostic_only(self):
        self.result.update(status="failed", first_error="missed pulse")
        self.review["reviewed_feedback"]["1"] = {"diagnostic": "Retry with a smaller step"}
        self.closed()
        for view in ["imitation", "outcome", "graded"]:
            with self.assertRaises(ValueError):
                export([self.path], False, view)
        self.assertIn(b"Retry", export([self.path], False, "diagnostic"))

    def test_no_training_from_held_out_or_unapproved_records(self):
        self.start.update(split="heldout")
        self.closed()
        for practice in [True, False]:
            with self.assertRaises(ValueError):
                export([self.path], practice)

    def test_no_self_approval(self):
        self.review.update(reviewer=self.start["actor"])
        self.closed()
        with self.assertRaises(ValueError):
            export([self.path], False)

    def test_replay_detects_edited_input_or_missing_artifact(self):
        self.closed()
        key = self.result["evidence"][0]["sha256"]
        (self.path / "objects" / key).write_bytes(b"modified")
        with self.assertRaises(ValueError):
            export([self.path], False)
        event = self.path / "00002.json"
        event.write_bytes(event.read_bytes().replace(b"pulse", b"pulse2"))
        with self.assertRaisesRegex(ValueError, "chain"):
            Recorder(self.path)
