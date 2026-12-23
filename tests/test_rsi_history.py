"""Synthetic scientific comparisons and collection histories."""

from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from rsi_history import history_cards

NOW = "2030-01-01T12:00:00Z"


def forms():
    plan = dict(run_id="private-run", topic_id="example", opportunity_id="a", family_id="one",
                split="development", origin="exercise", source_manifest="manifest", rights="exercise",
                question="private question", rival="rival", cutoff_utc=NOW, editor_version="v1",
                solver_start="v1", parent_run="none", generation=0, feedback_view="practice",
                tool_versions="v1", seed="91", budget="10", fixed_score="rate", hidden_reference_id="target")
    first = dict(step=1, actor_version="v1", decision_utc=NOW, request="private request",
                 visible_inputs=[dict(asset_id="visible", span="all", available_utc=NOW)],
                 allowed_actions="read", budget_left="10", proposed_change="edit", prediction="private",
                 falsifier="private", proposed_check="check", action="private command", repair_of=0)
    result = dict(step=1, status="failed", raw_output_ref="private artifact", observation="private observation",
                  first_error="unavailable", elapsed_s=1.5, cpu_s=0.2, accelerator_s=None, human_s=None,
                  model_calls=1, input_tokens=7, output_tokens=3, assistance="none", cost_note="example")
    review = dict(reviewer="private name", reference_ref="private reference", checked_steps="1, 2",
                  failed_steps="1", outcome="complete", limitations="exercise", disposition="practice_only",
                  next_test="test")
    return [("plan", plan), ("action", first), ("result", result),
            ("action", dict(first, step=2, repair_of=1)),
            ("result", dict(result, step=2, status="completed", elapsed_s=None)), ("review", review)]


class HistoryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()

    def write(self, path, obj):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(obj), encoding="utf-8")

    def events(self, data, subdir="trial"):
        folder = self.root / subdir / "events"
        previous = None
        for seq, (kind, body) in enumerate(data, 1):
            event = dict(seq=seq, kind=kind, previous=previous, release="none", recorded_utc=NOW, data=body)
            self.write(folder / f"{seq:05d}-{kind}.json", event)
            raw = json.dumps(event, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
            previous = hashlib.sha256(raw).hexdigest()
        return folder

    def test_review_repair_costs_and_privacy(self):
        data = forms()
        data[1][1]["action"] = "private 測試"
        folder = self.events(data, "group/a")
        card, = history_cards(self.root)
        self.assertEqual([card], history_cards(folder))
        self.assertEqual(card["status"], "recorded")
        self.assertEqual([s["status"] for s in card["steps"]], ["failed", "completed"])
        self.assertEqual(card["steps"][1]["repair_of"], 1)
        self.assertNotIn("private", json.dumps(card))
        elapsed, = [m for m in card["metrics"] if m["name"] == "elapsed"]
        self.assertIn("1 of 2", elapsed["group"])
        self.assertEqual(elapsed["value"], 1.5)
        self.assertTrue(any("unknown" in w for w in card["warnings"]))

    def test_pending_action(self):
        self.events(forms()[:2])
        card, = history_cards(self.root)
        self.assertEqual(card["status"], "partial")
        self.assertEqual(card["steps"][0]["status"], "pending")

    def test_reject_changed_event(self):
        folder = self.events(forms())
        path = folder / "00002-action.json"
        event = json.loads(path.read_text())
        event["data"]["request"] = "changed"
        self.write(path, event)
        with self.assertRaises(ValueError):
            history_cards(folder)

    def test_reject_invalid_data_even_with_recomputed_chain(self):
        for index, key, value in [
            (1, "step", 0), (2, "step", 2), (3, "repair_of", 2), (1, "repair_of", -1),
            (2, "status", "unknown"), (2, "model_calls", 0.5), (2, "elapsed_s", -1),
            (0, "hidden_reference_id", "visible"), (0, "cutoff_utc", "2020-01-01T00:00:00Z"),
            (0, "generation", 1), (0, "split", "unknown"), (5, "disposition", "approve"),
        ]:
            with self.subTest(field=key, value=value):
                data = forms()
                data[index][1][key] = value
                self.events(data)
                with self.assertRaises(ValueError):
                    history_cards(self.root)

    def test_held_counts_and_control(self):
        group = dict(regime="matched", stage="solver", course="self", arm="C", age="5", sd="2")
        data = dict(history=1, held_equations=8, models={"example": dict(
            held_correct=6, retained_labels=8, n_labels=10)}, all_histories=[
                dict(group, author="r", rate="75"), dict(group, author="f", rate="60")])
        path = self.root / "archive" / "trial" / "results.json"
        self.write(path, data)
        card, = history_cards(self.root)
        values = {m["name"]: m["value"] for m in card["metrics"]}
        self.assertEqual((values["Passed"], values["Total"], values["Evolving − fixed"]), (6, 8, 15))
        data["all_histories"].pop()
        self.write(path, data)
        self.assertEqual(history_cards(path.parent)[0]["status"], "partial")
        data["held_equations"] = 2
        self.write(path, data)
        with self.assertRaises(ValueError):
            history_cards(path.parent)

    def test_paired_estimates(self):
        data = dict(history=1, arm="D", event={"g": 4}, checkpoints=[{}],
                    held=[dict(a="D", g=4, shift=1, hit=0.5, calls=3)],
                    paired_history_summary=[dict(a="D", contrast="control", pos="2", neg="1", tie="1",
                                                  mean="1.25", lo95="-1", hi95="3", lo983="-2", hi983="4")])
        self.write(self.root / "results.json", data)
        card, = history_cards(self.root)
        values = {m["name"]: m["value"] for m in card["metrics"]}
        self.assertEqual((values["Total"], values["Difference"]), (4, 1.25))

    def test_transfer_scores_and_solar_checks(self):
        row = dict(panel="second", mode="open", key="direct", n="20", hits="7", rate="35")
        columns = ["test_error", "selection_error"]
        transfer = dict(history=2, student_columns=columns, direct_columns=columns, student=[1, 2],
                        direct=[3, 4], history_totals=[row], all_histories=[row], all_pulsar_cases=[row])
        solar = dict(job=2, student="example", task=dict(windows="10", skipped="1"),
                     weights_check=dict(greedy_hits="4", greedy_total="9", tokens="120"),
                     scores=[dict(task="1", label="example", decode="greedy", utility="0.75",
                                  hit="0.5", mae="0.3", calls="0.9")])
        self.write(self.root / "a" / "results.json", transfer)
        self.write(self.root / "b" / "results.json", solar)
        card1, card2 = history_cards(self.root)
        self.assertIn(35, [m["value"] for m in card1["metrics"]])
        self.assertIn(0.3, [m["value"] for m in card2["metrics"]])
        row["hits"] = "10"
        self.write(self.root / "a" / "results.json", transfer)
        with self.assertRaises(ValueError):
            history_cards(self.root)

    def test_unrelated_results_and_links(self):
        path = self.root / "results.json"
        self.write(path, {"scores": [], "unrelated": True})
        self.assertEqual(history_cards(self.root), [])
        outside = self.events(forms())
        root = self.root / "nested"
        root.mkdir()
        (root / "events").symlink_to(outside, target_is_directory=True)
        self.assertEqual(history_cards(root), [])
        (root / "results.json").symlink_to(path)
        with self.assertRaises(ValueError):
            history_cards(root)

    def test_size_limit_and_ambiguous_json(self):
        path = self.root / "results.json"
        for raw in (b" " * (256 * 1024) + b"{}", b'{"scores":[],"scores":[]}', b'{"score":NaN}'):
            path.write_bytes(raw)
            with self.assertRaises(ValueError):
                history_cards(self.root)
