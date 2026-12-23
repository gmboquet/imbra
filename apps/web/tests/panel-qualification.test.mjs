import { test } from "node:test";
import assert from "node:assert/strict";
import { readQualifications } from "../dist/src/panel-qualification.js";

test("a capability with no standing is not rendered as one with nothing wrong", () => {
  // An empty verdict cell reads as a judgement. A capability nobody judged has no row.
  assert.deepEqual(readQualifications({ qualifications: [{ capabilityID: "a" }] }), []);
  assert.deepEqual(readQualifications(null), []);
});

test("the standing, its reason and what it needs all survive", () => {
  const [item] = readQualifications({ qualifications: [{
    capabilityID: "fit-1", specialist: "fit-1", serving: true,
    standing: { standing: "unchecked", needs: ["the identities of the evaluation cases"], because: "…" },
    contamination: { checked: "unknown", overlap: null, because: "unknown, not zero" },
    evaluation: { metric: "exact match", score: 0.41, n: 300, on: { name: "held-out" } },
  }] });
  assert.equal(item.standing.standing, "unchecked");
  assert.equal(item.serving, true);
  assert.equal(item.evaluation.n, 300);
  assert.deepEqual(item.standing.needs, ["the identities of the evaluation cases"]);
});

test("a score with no sample size keeps its null rather than becoming zero", () => {
  // Zero cases and an unrecorded number of cases are different claims, and one of them is a result.
  const [item] = readQualifications({ qualifications: [{
    capabilityID: "x", standing: { standing: "not_established", needs: [], because: "" },
    evaluation: { metric: "m", score: 1, on: { name: "s" } },
  }] });
  assert.equal(item.evaluation.n, null);
});

test("an evaluation with no metric is no evaluation, not a blank one", () => {
  const [item] = readQualifications({ qualifications: [{
    capabilityID: "x", standing: { standing: "unevaluated", needs: [], because: "" },
    evaluation: { score: 0.9, n: 50 },
  }] });
  assert.equal(item.evaluation, null);
});
