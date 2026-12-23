import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { compare, derivationsIn } from "../dist/src/derivation.js";
import { fusionsIn, whatIf } from "../dist/src/evidence.js";
import { gateStatus, readCapabilityRecords } from "../dist/src/capability-record.js";
import { readResearchRun } from "../dist/src/research-run.js";
import { computationPanel } from "../dist/src/panel-computation.js";
import { evidencePanel } from "../dist/src/panel-evidence.js";
import { mountCapability } from "../dist/src/panel-capability.js";
import { velocityFitView } from "../dist/src/computation-fit-view.js";

// An isolated presentation boundary check, not a producer qualification or native layout test.
installFakeDOM();
const textOf = (node) => [node?.textContent ?? "", ...(node?.children ?? []).map(textOf)].join(" ");
const all = (node) => [node, ...(node.children ?? []).flatMap(all)];
const byClass = (node, name) => all(node).filter((item) => item.classList?.contains(name));
const state = (run, params = {}) => ({
  run, params, instanceID: "boundary-check", setParams() {}, reveal() {},
  bus: { publish(selection) { assert.equal(selection.kind, "call", "only navigation selections may leave a diagnostic panel"); } },
});
function mount(panel, run, params = {}) {
  const body = document.createElement("div");
  const handle = panel.mount(body, state(run, params));
  return { body, handle };
}
function fusionRun(result = {}) {
  return readResearchRun({ chain: [{
    call_id: "fusion-source", n: 1, tool: "fuse_estimates", ok: true,
    args: { values: [10, 20], variances: [1, 1], labels: ["x", "y"] },
    result: { fused_mean: 99, fused_variance: 9, fused_sd: 3, abstained: false,
      max_pairwise_disagreement_sigma: 20, abstain_threshold_sigma: 3, ...result },
  }] });
}
const forbidNetwork = async (work) => {
  const previous = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("A local diagnostic cannot call a gateway or admit knowledge"); };
  try { return await work(); } finally { globalThis.fetch = previous; }
};

test("local arithmetic never rewrites the recorded result or producer holdout", () => {
  const run = readResearchRun({ chain: [
    { call_id: "sum", n: 1, tool: "summarise_series", ok: true, args: { values: [1, 2, 3] }, result: { total: 99 } },
    { call_id: "law", n: 2, tool: "discover_empirical_law", ok: true, args: { x: [1, 2, 3], y: [2, 4, 6] },
      result: { train_r2: 1, holdout_r2: 0, passed: false, expression: "y = 2x" } },
  ] });
  const snapshot = JSON.stringify(run.calls);
  const check = compare(99, 6);
  assert.equal(check.scope, "local-diagnostic");
  assert.equal(compare(null, 6).scope, "local-diagnostic");
  const derivations = derivationsIn(run.calls);
  assert.equal(derivations[0].resultValue, 99);
  assert.equal(derivations[0].check.recomputed, 6);
  assert.equal(derivations[0].check.state, "differs");
  assert.equal(derivations[0].units.scope, "local-diagnostic");
  assert.equal(derivations[1].holdout.passed, false);
  assert.equal(JSON.stringify(run.calls), snapshot);
});

test("calculation panel exposes local scope and keyboard-accessible formulas", async () => forbidNetwork(() => {
  const run = readResearchRun({ chain: [{ call_id: "sum", n: 1, tool: "summarise_series", ok: true,
    args: { values: [1, 2, 3] }, result: { total: 99 } }] });
  const { body, handle } = mount(computationPanel, run);
  const text = textOf(body);
  assert.match(text, /recorded tool result/i);
  assert.match(text, /LOCAL CHECK DISAGREES/);
  assert.match(text, /do not validate scientific claims, calibrate uncertainty or admit Knowledge/);
  assert.match(handle.subtitle(), /local checks DISAGREE/);
  const expression = byClass(body, "wb-comp-expression")[0];
  assert.ok(expression);
  assert.equal(expression.tabIndex, 0);
  assert.equal(expression.getAttribute("role"), "region");
  assert.equal(expression.getAttribute("aria-label"), "Scientific formula");
  expression.focus();
  assert.equal(document.activeElement, expression);
}));

test("velocity fit remains available as a secondary local diagnostic", () => {
  const run = readResearchRun({ chain: [{ call_id: "velocity", n: 1, tool: "apparent_velocity", ok: true,
    args: { distances_km: [10, 20, 30], onset_times_s: [2, 4, 6] }, result: { apparent_velocity_km_s: 3 } }] });
  const [item] = derivationsIn(run.calls);
  assert.equal(item.resultValue, 3);
  assert.equal(item.check.recomputed, 5);
  const fit = velocityFitView(item);
  assert.ok(fit);
  assert.equal(fit.node.dataset.computationScope, "local-diagnostic");
  assert.match(textOf(fit.node), /does not replace the producer result/);
  assert.match(fit.node.querySelector("canvas").getAttribute("aria-label"), /Local diagnostic/);
});

test("evidence plot and primary summary use recorded values even when local arithmetic differs", async () => forbidNetwork(() => {
  const run = fusionRun();
  const snapshot = JSON.stringify(run.calls);
  const [fusion] = fusionsIn(run.calls);
  assert.equal(fusion.mean, 15);
  assert.equal(fusion.reportedMean, 99);
  assert.equal(fusion.diagnosticScope, "local-diagnostic");
  assert.equal(fusion.weights.scope, "local-diagnostic");
  assert.equal(fusion.meanCheck.scope, "local-diagnostic");
  assert.equal(fusion.abstain.abstained, false, "local threshold comparison cannot overrule producer abstention");
  const { body } = mount(evidencePanel, run);
  assert.match(textOf(byClass(body, "wb-ev-recorded")[0]), /Recorded mean 99/);
  const posterior = byClass(body, "is-posterior")[0];
  assert.match(posterior.title, /recorded posterior: 99 ± 3/);
  assert.equal(posterior.dataset.computationScope, "producer-record");
  assert.match(textOf(body), /LOCAL CHECK DIFFERS/);
  assert.equal(JSON.stringify(run.calls), snapshot);
}));

test("a local fit cannot fill in a missing producer result or override abstention", async () => forbidNetwork(() => {
  const missing = mount(evidencePanel, fusionRun({ fused_mean: null, fused_variance: null, fused_sd: null })).body;
  assert.match(textOf(missing), /No fused mean was recorded by the producer/);
  assert.equal(byClass(missing, "is-posterior").length, 0);
  const withheld = mount(evidencePanel, fusionRun({ abstained: true })).body;
  assert.match(textOf(withheld), /producer abstained/);
  assert.equal(byClass(withheld, "is-posterior").length, 0);
  assert.doesNotMatch(textOf(withheld), /Recorded mean 99|tool 99/);
}));

test("what-if interaction stays local and leaves recorded result unchanged", async () => forbidNetwork(() => {
  const run = fusionRun();
  const snapshot = JSON.stringify(run.calls);
  const [fusion] = fusionsIn(run.calls);
  const hypothetical = whatIf(fusion, new Map([["x", 4]]));
  assert.equal(hypothetical.scope, "local-diagnostic");
  assert.equal(hypothetical.hypothetical, true);
  const { body } = mount(evidencePanel, run);
  const input = byClass(body, "wb-ev-whatif-fields")[0].querySelector("input");
  input.value = "4";
  input.dispatch("change");
  assert.match(textOf(byClass(body, "wb-ev-recorded")[0]), /Recorded mean 99/);
  assert.match(byClass(body, "is-posterior")[0].title, /99 ± 3/);
  assert.equal(byClass(body, "is-whatif")[0].dataset.computationScope, "local-diagnostic");
  assert.match(textOf(body), /Not a result/);
  assert.equal(JSON.stringify(run.calls), snapshot);
}));

test("complete local capability checklist cannot qualify or promote a capability", async () => forbidNetwork(() => {
  const records = readCapabilityRecords({ capabilities: [{
    capabilityID: "demo", label: "Synthetic capability", need: "Exercise the display boundary",
    author: { model: "fixture-model", requestID: "fixture-request", at: "2026-09-13T00:00:00Z" },
    review: { reviewer: "fixture-reviewer", changed: 0, at: "2026-09-13T01:00:00Z" },
    tests: [{ name: "independent fixture", outcome: "passed", independent: true }],
    usedBy: ["fusion-source"], sourceSHA256: "a".repeat(64), registeredAt: "2026-09-13T02:00:00Z",
  }] });
  const snapshot = JSON.stringify(records);
  const status = gateStatus(records[0]);
  assert.equal(status.met, true, "retain functioning local checklist");
  assert.equal(status.scope, "local-checklist");
  assert.equal(status.qualifiesCapability, false);
  const body = document.createElement("div");
  const handle = mountCapability(body, records, state(null));
  assert.match(textOf(body), /checklist present/);
  assert.doesNotMatch(textOf(body), /\bcomplete\b/);
  assert.match(textOf(body), /does not qualify, calibrate or promote/);
  assert.match(handle.compact(), /producer qualification is separate/);
  byClass(body, "capability-row")[0].dispatch("click");
  assert.equal(JSON.stringify(records), snapshot);
}));
