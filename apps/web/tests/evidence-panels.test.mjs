import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
// The matrix panel sizes its grid with `style.setProperty`, which the shared fake DOM's plain style bag lacks.
const create = document.createElement.bind(document);
document.createElement = (tag) => {
  const node = create(tag);
  node.style.setProperty ??= function setProperty(name, value) { this[name] = value; };
  return node;
};

const { readResearchRun, researchRunFromCalls } = await import("../dist/src/research-run.js");
const { toolCalls } = await import("../dist/src/tool-call.js");
const { SelectionBus } = await import("../dist/src/selection.js");
const { callsPanel, chainPanel } = await import("../dist/src/panel-chain.js");
const { knowledgePanel } = await import("../dist/src/panel-knowledge.js");
const { wellPanel } = await import("../dist/src/panel-well.js");
const { matrixPanel } = await import("../dist/src/panel-matrix.js");
const { imageryPanel } = await import("../dist/src/panel-imagery.js");
const { gapPanel } = await import("../dist/src/panel-gap.js");
const { seismicPanel } = await import("../dist/src/panel-seismic.js");
const { reasoningPanel } = await import("../dist/src/panel-reasoning.js");
const { dataPanel } = await import("../dist/src/panel-data.js");

/*
 * Each kind of evidence reaches its panel, and a panel without its evidence says why.
 *
 * What a research workbench shows follows the run: a run that read wells has a well panel with logs in
 * it, and a run that read none has a well panel saying so. `research-run.ts` decides which evidence a
 * run holds and words each absence; this checks that the decision reaches the panel, across runs whose
 * evidence differs — two recorded geoscience runs, the well-log reference, and live daemon runs rebuilt
 * from the events the daemon published — so that no panel shows an empty picture, or a stale reason
 * beside evidence that is there.
 *
 * The fake DOM has no canvas, so this checks what is made of elements: the reason, or its absence and
 * something in its place.
 */

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../reference-fixtures/${name}`, import.meta.url), "utf8"));
const recording = (name) => JSON.parse(readFileSync(new URL(`./fixtures/research-scenarios/${name}.json`, import.meta.url), "utf8"));
const live = (name) => {
  const r = recording(name);
  const runID = r.events.find((e) => e.event_type === "problem.submitted").subject_id;
  return researchRunFromCalls(toolCalls(r.events, runID), runID);
};

const RUNS = {
  "a synthetic run with seismic, terrain and weather": readResearchRun(fixture("research-run.reference.json"), "run-137"),
  "a synthetic run with a vector overlay": readResearchRun({
    ...fixture("research-run.reference.json"),
    map_layers: [{layerID:"sensor",kind:"vector",label:"Synthetic sensor",crs:"EPSG:4326",geometry:[[-147,18.1]]}],
  }, "overlay"),
  "the well-log reference": readResearchRun(fixture("well-logs.reference.json"), "wells"),
  "a live run that read two instruments": live("sonar-and-radar"),
  "a live run whose first call failed": live("failed-then-retried"),
  "a live run that called nothing": live("no-evidence"),
};

/** Each panel, and what the run must hold for it to have something to show. */
const PANELS = [
  { panel: chainPanel, kind: "chain", holds: (run) => run.calls.length > 0 },
  { panel: knowledgePanel, kind: "knowledge", holds: (run) => run.knowledgeItems.length > 0 },
  { panel: wellPanel, kind: "well", holds: (run) => run.wells.length > 0 },
  { panel: matrixPanel, kind: "matrix", holds: (run) => run.matrices.length > 0 },
  { panel: imageryPanel, kind: "imagery", holds: (run) => run.observations.length > 0 },
  { panel: gapPanel, kind: "gap", holds: (run) => run.gaps.length > 0 },
  { panel: seismicPanel, kind: "seismic", holds: (run) => run.sections.length > 0 || (run.volumes?.length ?? 0) > 0 },
  { panel: reasoningPanel, kind: "reasoning", holds: (run) => run.answer !== "" },
  { panel: dataPanel, kind: "data", holds: (run) => run.renderables.length > 0 },
];

const textOf = (node) => [node?.textContent ?? "", ...(node?.children ?? []).map(textOf)].join(" ").replace(/\s+/g, " ").trim();

function mount(definition, run) {
  const body = document.createElement("div");
  const handle = definition.mount(body, { instanceID: `${definition.type}-evidence`, params: {}, run, bus: new SelectionBus(), setParams() {}, reveal() {} });
  return { body, handle };
}

test("the runs between them hold every kind of evidence, and lack every kind", () => {
  // Otherwise the table below could pass while never testing one side of a panel.
  for (const { kind, holds } of PANELS) {
    const runs = Object.values(RUNS);
    assert.ok(runs.some(holds), `no run holds ${kind} evidence`);
    assert.ok(runs.some((run) => !holds(run)), `every run holds ${kind} evidence`);
  }
});

for (const [described, run] of Object.entries(RUNS)) {
  for (const { panel, kind, holds } of PANELS) {
    test(`${described}: the ${kind} panel ${holds(run) ? "shows its evidence" : "says why it is empty"}`, () => {
      const reason = run.absences[kind];
      if (holds(run)) assert.equal(reason, undefined, `the run holds ${kind} evidence and still gives a reason for having none: ${reason}`);
      else assert.ok(reason, `the run holds no ${kind} evidence and gives no reason`);

      const { body, handle } = mount(panel, run);
      try {
        const shown = textOf(body);
        if (reason) {
          assert.ok(shown.includes(reason), `the ${kind} panel did not say why it is empty: ${shown.slice(0, 200)}`);
        } else {
          assert.ok(body.children.length > 0, `the ${kind} panel rendered nothing`);
          for (const other of Object.values(RUNS).map((r) => r.absences[kind]).filter(Boolean)) {
            assert.ok(!shown.includes(other), `the ${kind} panel says "${other}" beside evidence that is there`);
          }
        }
      } finally {
        handle?.destroy?.();
      }
    });
  }
}

test("a live run's failed call is marked in the call list, beside the call that succeeded", () => {
  // The chain draws its calls on a canvas; the list beside it is made of elements, so it is where a reader's failure mark can be checked.
  const run = RUNS["a live run whose first call failed"];
  assert.deepEqual(run.calls.map((call) => call.ok), [false, true]);
  assert.equal(run.failedCalls, 1);
  const { body, handle } = mount(callsPanel, run);
  try {
    const shown = textOf(body);
    assert.equal((shown.match(/read_instrument/g) ?? []).length >= 2, true, `both calls are not listed: ${shown.slice(0, 300)}`);
    assert.equal((shown.match(/\bFAILED\b/g) ?? []).length, 1, "the failed call is not marked, or the good one is");
  } finally {
    handle?.destroy?.();
  }
});
