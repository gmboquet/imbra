"""Synthetic paired studies, incomplete runs and safe local summary loading."""

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from rsi_tables import discovery_cards


class DiscoveryTablesTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()

    def write(self, relative, data):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data, encoding="utf-8")
        return path

    def test_all_families_and_splits(self):
        # Only a subset of each study's files is present in this example.
        examples = {
            "local-rsi": ("replication/results.csv",
                          "engine,left,right,difference,repeat_difference,win,loss,tie,adjusted\n"
                          "simulation,C,B,-0.1,0,1,2,1,1", "simulation · C − B", -0.1, "fraction"),
            "invent": ("interventions/confirmation/contrasts.csv",
                       "reference,mean,low,high,higher,tied,lower,D_only,other_only,both,neither\n"
                       "A,.2,-.05,.4,2,0,1,4,2,3,1", "D − A", 0.2, "fraction"),
            "self-edit": ("recursion/intensive/confirmation/contrasts.csv",
                          "metric,arm,other,estimate,lo95,hi95,pos,tied,neg\n"
                          "post,B,G1,3,1,4,6,2,1", "B96 − G1", 3, "percentage points"),
            "weights": ("trials/pooled-paired.csv",
                        "panel,positive,negative,metric,delta,lo,hi,positive_count,tied_count,negative_count\n"
                        "shift,D_12_WSM_3,unchanged,power,0.3,.1,.35,7,1,2", "shift", 0.3, "fraction"),
            "retention": ("effects.csv", "study,arm,delta,low,high\nSample,C,-2,-3,1",
                          "learned − fixed", -2, "percentage points"),
            "descendants": ("quantity/factorial/effects.csv",
                            "stage,course,age,arm,regime,contrast,pp,lo,hi,win,loss\n"
                            "child,common,48,B,sample,r-f,4,1,5,8,2", "evolving − fixed", 4, "percentage points"),
            "language-fields": ("range-effects.csv",
                                "panel,split,control,C,baseline,difference,lo,hi\n"
                                "1,tail,linear,70,62,8,4,15", "tail · C − linear", 70, "%"),
        }
        for family, (path, content, *_) in examples.items():
            self.write(f"{family}-run/{path}", content)
        self.write("other/data.csv", "key,value\nunknown,4")
        cards = discovery_cards(self.root)
        self.assertEqual(len(cards), 7)
        self.assertEqual(len({card["id"] for card in cards}), 7)
        for card in cards:
            self.assertEqual(card["kind"], "experiment")
            self.assertEqual(card["status"], "partial")
            self.assertTrue(card["warnings"])
            self.assertEqual(card["steps"], [])
            family = card["facts"][0]["value"]
            self.assertEqual(discovery_cards(self.root / f"{family}-run"), [card])
            _, _, group, value, unit = examples[family]
            first = card["metrics"][0]
            self.assertIn(group, first["group"])
            self.assertEqual((first["value"], first["unit"]), (value, unit))
        counts = {m["name"]: m["value"] for m in discovery_cards(self.root / "invent-run")[0]["metrics"]}
        self.assertEqual(counts["Cases"], 10)
        self.assertEqual(counts["Paired histories"], 3)

    def test_complete_study_exposes_only_summary_fields(self):
        folder = "retention-run"
        self.write(f"{folder}/effects.csv", "arm,study,delta,low,high\nA,Sample,4,-2,8")
        self.write(f"{folder}/overview.csv", "panel,measure,g,arm,learned,score,notes\n"
                   "held,Accuracy,3,A,1,57,unpublished\nheld,Accuracy,3,A,0,53,unpublished")
        self.write(f"{folder}/notes.csv", "notes\nunpublished")
        card, = discovery_cards(self.root)
        self.assertEqual(card["status"], "recorded")
        self.assertFalse(card["warnings"])
        self.assertEqual([m["value"] for m in card["metrics"]], [4, -2, 8, 57, 53])
        self.assertTrue(card["metrics"][-1]["group"].endswith("fixed"))
        encoded = json.dumps(card, allow_nan=False)
        self.assertNotIn("unpublished", encoded)
        self.assertNotIn(str(self.root), encoded)

    def test_precursors_are_separate_and_include_denominators(self):
        self.write("training-study/results/primary/metrics.csv",
                   "review,source,study,arm,brier,accuracy,n\nsingle_mean,all,held,T,.15,.7,20.0")
        self.write("evidence/grader/A_paired.csv",
                   "survey,new,reference,mae_difference_ms,low95_ms,high95_ms,footprints,n_paired_seeds\n"
                   "sensor,alternate,original,-1.2,-1.8,.5,30,3")
        review, = discovery_cards(self.root / "training-study")
        evidence, = discovery_cards(self.root / "evidence")
        self.assertEqual(review["metrics"][-1]["value"], 20)
        self.assertEqual(evidence["metrics"][0]["unit"], "ms")
        self.assertEqual(evidence["metrics"][-1]["value"], 3)

    def test_refuse_bad_numbers_headers_and_growing_tables(self):
        path = "local-rsi/result/summary.csv"
        header = "panel,model,rate,passed,n\n"
        for row in ("x,A,NaN,2,4", "x,A,1e500,2,4", "x,A,1e-800,2,4", "x,A,.5,1.5,3",
                    "x,A,.5,2,-4", "x,A,.5,0,9007199254740992", "x,A,3,2,4", "x,A,0,0"):
            with self.subTest(row=row):
                self.write(path, header + row)
                self.assertFalse(discovery_cards(self.root)[0]["metrics"])
        for content in ("panel,model,rate,passed,n,n\nx,A,.5,2,4,4", header + "x" * 300_000):
            self.write(path, content)
            self.assertFalse(discovery_cards(self.root)[0]["metrics"])
        self.write(path, header + "".join(f"x,A{i},.5,2,4\n" for i in range(200)))
        card, = discovery_cards(self.root)
        self.assertLessEqual(len(card["metrics"]), 500)
        self.assertEqual(len(card["metrics"]) % 3, 0)
        self.assertEqual(card["status"], "partial")

    def test_no_link_traversal(self):
        target = self.write("source/result/summary.csv", "panel,model,rate,passed,n\nx,A,.5,2,4")
        family = self.root / "local-rsi"
        family.symlink_to(target.parent.parent, target_is_directory=True)
        self.assertEqual(discovery_cards(self.root), [])
        self.assertEqual(discovery_cards(family), [])
        for name in ("local-rsi-one", "local-rsi-two"):
            (self.root / name).mkdir()
        (self.root / "local-rsi-one/result").symlink_to(target.parent, target_is_directory=True)
        (self.root / "local-rsi-two/result").mkdir()
        (self.root / "local-rsi-two/result/summary.csv").symlink_to(target)
        cards = discovery_cards(self.root)
        self.assertEqual(len(cards), 2)
        self.assertTrue(all(c["status"] == "partial" and not c["metrics"] for c in cards))
