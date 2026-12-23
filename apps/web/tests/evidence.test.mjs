import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { fusionsIn, short, whatIf } from "../dist/src/evidence.js";
import { readResearchRun } from "../dist/src/research-run.js";
import { readToolCall } from "../dist/src/tool-call.js";

const FIXTURE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "..",
  "reference-fixtures",
  "research-run.reference.json",
);
const run = readResearchRun(JSON.parse(readFileSync(FIXTURE, "utf8")), "run-reference");
const fusions = fusionsIn(run.calls);
const one = fusions[0];
const source = (label) => one.sources.find((s) => s.label === label);

test("the run's two fusions are both kept, because recomputing a number is a fact about the run", () => {
  // Calls 92 and 136, byte-identical arguments and results. Showing one would erase that the model
  // fused the same two estimates a second time forty calls later.
  assert.equal(fusions.length, 2);
  assert.equal(one.callID, "call-92");
  assert.equal(fusions[1].callID, "call-136");
});

test("the prior is a source in the arithmetic and labelled as one on the page", () => {
  /*
   * Leaving it out of the sources understates how many things the posterior rests on; leaving it in
   * unlabelled makes a stated belief look like a measurement. It is a row, and it says `prior`.
   */
  assert.equal(one.sources.length, 3);
  const prior = source("prior");
  assert.equal(prior.isPrior, true);
  assert.equal(prior.value, 683);
  assert.equal(prior.variance, 10000);
  assert.equal(prior.fromCallID, null, "a prior is not something a call returned");
  assert.equal(one.sources.filter((s) => s.isPrior).length, 1);
});

test("the identity reproduces the tool, and the panel states that it checked", () => {
  // The figures in the specification, read back out of the run rather than typed into the test.
  assert.equal(one.meanCheck.state, "agrees");
  assert.equal(one.varianceCheck.state, "agrees");
  assert.equal(one.reportedMean, 786.7234);
  assert.equal(one.reportedVariance, 226.950355);
  assert.ok(Math.abs(one.mean - 786.7234) < 1e-3, `got ${one.mean}`);
  assert.ok(Math.abs(one.variance - 226.950355) < 1e-2, `got ${one.variance}`);
  assert.ok(Math.abs(one.precisionTotal - 4.40625e-3) < 1e-6, `got ${one.precisionTotal}`);
});

test("the arithmetic is written out, one line per step, with the numbers in it", () => {
  // "Fused" is not something a reader can check and this is. Three precisions, then the three lines
  // that turn them into a posterior.
  assert.equal(one.steps.length, 6);
  assert.deepEqual(
    one.steps.map((step) => step.name),
    [
      "precision · computed_impoundment_2956m",
      "precision · scenario_midpoint",
      "precision · prior",
      "posterior precision",
      "posterior variance",
      "posterior mean",
    ],
  );
  assert.equal(one.steps[1].expression, "1 / 2500");
  assert.match(one.steps[3].expression, /^Σ πᵢ = /);
  assert.ok(Math.abs(one.steps[4].value - 226.950355) < 1e-2);
});

test("the reported weights are not the precision weights, and the model says which is which", () => {
  /*
   * The finding this panel exists for. The tool surfaces `precision_weights` from an upstream
   * library; here they stand at 1.6 to 0.08, a ratio of 20, where the precisions stand at
   * 9.765625. Rendering one of them under the other's heading is the misreading the panel must prevent.
   */
  assert.equal(one.weights.verdict, "differ");
  assert.equal(source("computed_impoundment_2956m").reportedWeight, 1.6);
  assert.equal(source("scenario_midpoint").reportedWeight, 0.08);
  const reportedRatio = 1.6 / 0.08;
  const recomputedRatio =
    source("computed_impoundment_2956m").recomputedWeight / source("scenario_midpoint").recomputedWeight;
  assert.ok(Math.abs(reportedRatio - 20) < 0.1, `reported ratio ${reportedRatio}`);
  assert.ok(Math.abs(recomputedRatio - 9.765625) < 0.1, `recomputed ratio ${recomputedRatio}`);

  // Two more signals, both true here and both worth a reader's attention.
  assert.ok(Math.abs(one.weights.reportedSum - 1.68) < 1e-4, "normalised weights would sum to 1");
  assert.deepEqual(one.weights.unweighted, ["prior"], "the prior is given no reported weight at all");
});

test("a weight key's revision suffix does not lose the weight", () => {
  // The keys are `computed_impoundment_2956m@1`. Matching the whole key would report every source as
  // unweighted, which reads as a tool that reported nothing — the opposite of the finding.
  assert.notEqual(source("computed_impoundment_2956m").reportedWeight, null);
});

test("weights that are normalised precisions are not accused of being anything else", () => {
  const honest = fusionsIn([
    readToolCall({
      call_id: "a",
      n: 1,
      tool: "fuse_estimates",
      ok: true,
      args: { values: [10, 20], variances: [1, 1], labels: ["x", "y"] },
      result: { fused_mean: 15, fused_variance: 0.5, precision_weights: { x: 0.5, y: 0.5 } },
    }),
  ])[0];
  assert.equal(honest.weights.verdict, "match");
  assert.equal(honest.meanCheck.state, "agrees");
});

test("a source is tied to a call by matching the number, and says so", () => {
  /*
   * The impoundment value reaches the call that computed it. The scenario midpoint reaches nothing —
   * which is right, and is the run's own admission in its answer: that figure came from the task
   * statement, not from a tool. `NO CALL` is a finding, not a gap in the panel.
   */
  assert.equal(one.binding, "literal-match");
  assert.equal(source("computed_impoundment_2956m").fromCallID, "call-89");
  assert.equal(source("computed_impoundment_2956m").modality, "terrain");
  assert.equal(source("scenario_midpoint").fromCallID, null);
});

test("the displayed spread is the square root of the scenario variance", () => {
  assert.ok(Math.abs(source("scenario_midpoint").sigma - 50) < 0.02);
});

test("the abstain test is read as a test, with both numbers", () => {
  assert.equal(one.abstain.disagreementSigma, 2.229);
  assert.equal(one.abstain.thresholdSigma, 3);
  assert.equal(one.abstain.abstained, false);
  assert.equal(one.abstain.usable, true);
  assert.match(one.abstain.note, /should not be used/);
  assert.deepEqual(one.flaggedPairs, []);
});

test("an abstained fusion withholds its number rather than annotating it", () => {
  /*
   * The tool's own note makes this a rule, not a remark. A struck-through number is still a number
   * somebody selects and pastes, so `usable` is what the view keys off to leave it off the page.
   */
  const abstained = fusionsIn([
    readToolCall({
      call_id: "a",
      n: 1,
      tool: "fuse_estimates",
      ok: true,
      args: { values: [10, 900], variances: [1, 1], labels: ["x", "y"] },
      result: {
        fused_mean: 455,
        fused_variance: 0.5,
        abstained: true,
        max_pairwise_disagreement_sigma: 629.3,
        abstain_threshold_sigma: 3,
        flagged_pairs: [["x", "y", 629.3]],
      },
    }),
  ])[0];
  assert.equal(abstained.abstain.usable, false);
  assert.equal(abstained.flaggedPairs.length, 1);
  assert.equal(abstained.flaggedPairs[0].sigma, 629.3);

  // A tool that ran no test has not refused, and suppressing its number would be a verdict this view
  // reached on its own.
  const untested = fusionsIn([
    readToolCall({
      call_id: "b",
      n: 1,
      tool: "fuse_estimates",
      ok: true,
      args: { values: [1, 2], variances: [1, 1] },
      result: { fused_mean: 1.5, fused_variance: 0.5 },
    }),
  ])[0];
  assert.equal(untested.abstain.abstained, null);
  assert.equal(untested.abstain.usable, true);
});

test("a what-if is computed beside the recorded result and marked as not one", () => {
  /*
   * Editing a variance answers "how much of this rests on the second source?", and the answer means
   * nothing unless the recorded number is still there to compare against. So it never overwrites, and
   * it carries a flag no render path can drop.
   */
  const loosened = whatIf(one, new Map([["scenario_midpoint", 30000]]));
  assert.equal(loosened.hypothetical, true);
  assert.deepEqual(loosened.changed, [{ label: "scenario_midpoint", from: 2500, to: 30000 }]);
  // Trusting that source less pulls the posterior towards the one that is left.
  assert.ok(loosened.mean > one.mean, `${loosened.mean} should exceed ${one.mean}`);
  assert.ok(loosened.mean < 800);
  // The recorded fusion is untouched by having been asked a question about.
  assert.equal(one.reportedMean, 786.7234);
  assert.ok(Math.abs(one.mean - 786.7234) < 1e-3);

  // No overrides is the recorded arithmetic exactly, so an empty edit cannot drift the answer.
  const unchanged = whatIf(one, new Map());
  assert.ok(Math.abs(unchanged.mean - one.mean) < 1e-12);
  assert.deepEqual(unchanged.changed, []);
});

test("a what-if can move the prior, because the prior is a source", () => {
  const flat = whatIf(one, new Map([["prior", 1e9]]));
  assert.equal(flat.changed[0].label, "prior");
  // Almost no prior leaves the two measurements to settle it, which nudges the posterior up.
  assert.ok(flat.mean > one.mean);
});

test("a call this view cannot read is skipped rather than half-read", () => {
  // Values without matching variances is not a fusion with gaps; it is not a fusion this view can
  // reproduce, and inventing the missing half would put arithmetic on screen nobody performed.
  const broken = fusionsIn([
    readToolCall({ call_id: "a", n: 1, tool: "fuse_estimates", ok: true, args: { values: [1, 2] }, result: {} }),
  ]);
  assert.deepEqual(broken, []);
  assert.deepEqual(fusionsIn([readToolCall({ call_id: "b", n: 1, tool: "other" })]), []);
});

test("numbers are shortened without being rewritten", () => {
  assert.equal(short(0.0035855), "0.003586");
  assert.equal(short(0.00032552), "3.255e-4");
  assert.equal(short(226.950355), "227");
  assert.equal(short(Number.NaN), "—");
});

test("the arithmetic uses the reader's decimal convention, the same as the numbers beside it", () => {
  // In German the variance read "10.000" — ten thousand — above "1 / 10000 = 1.000e-4 … = 683,813".
  assert.equal(short(0.0001, "de"), "1,000e-4");
  assert.equal(short(683.8134, "de"), "683,8");
  assert.equal(short(10000, "de"), "10000", "no grouping inside an expression, where a separator reads as a decimal");
  assert.equal(short(683.8134, "en"), "683.8");
});
