import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  bindFigures,
  columnsOf,
  dataModalities,
  EDGE_DEFINITION_LABEL,
  orderModalities,
  pairRetries,
  readResearchRun,
  researchRunFromCalls,
  runHeadline,
  UNSTATED_MODALITY,
} from "../dist/src/research-run.js";
import { readToolCall } from "../dist/src/tool-call.js";

// The synthetic workbench includes failed calls, unlinked steps and a rejected draft.
const FIXTURE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "..",
  "reference-fixtures",
  "research-run.reference.json",
);
const run = readResearchRun(JSON.parse(readFileSync(FIXTURE, "utf8")), "run-reference");

test("the reference run reads as the run it is", () => {
  assert.equal(run.calls.length, 137);
  assert.equal(run.distinctTools, 19);
  assert.equal(run.failedCalls, 5);
  assert.equal(run.edgeCount, 136);
  assert.equal(run.crossModalCount, 20);
  assert.equal(run.verdictPassed, false);
  assert.equal(run.stoppedReason, "verifier_rejected");
});

test("the headline says which definition of an edge produced its count", () => {
  // A reader must not be able to mistake adjacency for dependency. That is the same class of error as
  // a claim with no call behind it.
  assert.equal(run.edgeDefinition, "execution-order");
  assert.ok(runHeadline(run).includes(EDGE_DEFINITION_LABEL["execution-order"]));
  assert.ok(runHeadline(run).includes("20 of 136"));
});

test("a run that records dataflow draws dependency instead, and says so", () => {
  const calls = [
    readToolCall({ call_id: "a", n: 1, tool: "fetch", modality: "seismic" }),
    readToolCall({ call_id: "b", n: 2, tool: "store", modality: "knowledge" }),
    readToolCall({ call_id: "c", n: 3, tool: "fuse", modality: "analysis", derived_from_call_ids: ["a"] }),
  ];
  const dataflow = researchRunFromCalls(calls);
  assert.equal(dataflow.edgeDefinition, "dataflow");
  assert.deepEqual(dataflow.edges, [{ fromCallID: "a", toCallID: "c", crossModal: true }]);
});

test("timing the run did not record stays absent", () => {
  // 137 calls and no durations. A chain of identical bars would be a picture of timing nobody measured.
  assert.equal(run.timedCalls, 0);
  assert.equal(run.toolSeconds, null);
  assert.equal(run.failedSeconds, null);
  assert.ok(run.elapsedSeconds > 1000);
});

test("a failed call is paired with the attempt that repeated it", () => {
  const calls = [
    readToolCall({ call_id: "a", n: 1, tool: "fetch_weather_series", ok: false, args: { start: "x" } }),
    readToolCall({ call_id: "b", n: 2, tool: "fetch_weather_series", ok: true, args: { start: "y" } }),
    readToolCall({ call_id: "c", n: 3, tool: "fetch_weather_series", ok: true, args: { start: "x" } }),
  ];
  // Identical arguments are what make it a retry rather than a different question using the same tool.
  assert.deepEqual([...pairRetries(calls)], [["a", "c"]]);
  // A failure nobody repeated has no entry: it was abandoned, and the chain shows it hatched and alone.
  assert.equal(pairRetries([calls[0]]).size, 0);
});

test("planned steps that named work no call did are found and given a reason", () => {
  const notRun = run.plan.filter((step) => step.state === "not_run");
  assert.ok(notRun.length >= 2, `expected the abandoned steps, found ${notRun.length}`);
  for (const step of notRun) assert.match(step.reason, /which no call in this run used/);
  // Being unable to tell is a third state. Folding it into either of the other two invents a finding.
  const unlinked = run.plan.filter((step) => step.state === "unlinked");
  assert.ok(unlinked.length > 0);
  assert.match(unlinked[0].reason, /cannot be told from the trace/);
  assert.equal(run.plan.filter((step) => step.state === "ran").length > 0, true);
});

test("the verifier's own claims arrive with its own verdicts", () => {
  assert.equal(run.claims.length, 38);
  assert.equal(run.claims.filter((claim) => claim.verdict === "unsupported").length, 16);
  // The runtime records no claim-to-call binding, and `null` says so. `[]` would say the verifier
  // looked and found nothing, which nobody did.
  assert.equal(run.claims[0].supportingCallIDs, null);
  assert.equal(run.figureMethod, "literal-match");
});

test("figures in the answer reach the calls that returned them, and the rest are marked", () => {
  const nowhere = run.figures.filter((figure) => figure.found === "none");
  const argumentOnly = run.figures.filter((figure) => figure.found === "argument");
  assert.ok(run.figures.length > 100);
  assert.ok(nowhere.length > 0, "a run the verifier rejected must show figures that reach nothing");
  // The review calls out four invented gauge changes. None should bind to a source.
  const flagged = nowhere.map((figure) => figure.text);
  for (const value of ["55.41", "16.61", "13.81", "16.51"]) {
    assert.ok(flagged.includes(value), `${value} should reach no call`);
  }
  // A value present only in what a call was *asked for* is reachable and not sourced, and the two are
  // kept apart — which is the distinction the verifier drew about 683 appearing in fuse_estimates args.
  assert.ok(argumentOnly.map((figure) => figure.text).includes("683"));
  assert.ok(argumentOnly.every((figure) => figure.supportingCallIDs.length === 0));
});

test("a figure the answer states is not filtered out for being unsupported", () => {
  // It is the finding, not noise. Every figure keeps its offsets so the panel underlines in place.
  for (const figure of run.figures) {
    assert.ok(figure.end > figure.start);
    assert.equal(run.answer.slice(figure.start, figure.end), figure.text);
  }
});

test("a number inside an identifier or a bare year is not a measurement", () => {
  const calls = [readToolCall({ call_id: "a", n: 1, tool: "t", result: {} })];
  const figures = bindFigures("Event sim7000east in 2026 measured 758.92 Mm3.", calls, [], "literal-match");
  assert.deepEqual(figures.map((figure) => figure.text), ["758.92"]);
});

test("a date is an identifier, and its parts are not underlined separately", () => {
  const figures = bindFigures("At 2026-08-26 06:00:35 the level reached 2956 m.", [], [], "literal-match");
  assert.deepEqual(figures.map((figure) => figure.text), ["2956"]);
});

test("the store shows the call that wrote each item and every call that read it back", () => {
  // A number the model computed itself, stored, then cited back reads as sourced unless the write is
  // visible. The reference run does this ten times.
  /*
   * The store holds more than this run put in it — it is a store, and it accumulates. So the counts
   * asserted are the run's own: ten writes and two reads back, which is what the trace records.
   */
  assert.ok(run.knowledgeItems.length >= 10);
  assert.equal(run.knowledgeItems.filter((item) => item.writtenByCallID !== null).length, 10);
  assert.equal(run.knowledgeItems.filter((item) => item.readByCallIDs.length > 0).length, 2);
  // The whole id is kept and only the display is short: a truncated key silently merges two items.
  for (const item of run.knowledgeItems) {
    assert.equal(item.shortID.length, 12);
    assert.ok(item.itemID.length >= item.shortID.length);
  }
});

test("a re-store of an identical fact is one item marked unchanged, not two", () => {
  const store = readResearchRun({
    knowledge: {
      items: [{ full_id: "abcdef0123456789", schema: "s", payload: { v: 1 } }],
      writes: [
        { n: 1, id: "abcdef012345", already: false },
        { n: 9, id: "abcdef012345", already: true },
      ],
      reads: [],
    },
  });
  assert.equal(store.knowledgeItems.length, 1);
  assert.equal(store.knowledgeItems[0].unchanged, true);
  // The first write made it; the second returned `already_present` and made nothing, so it must not
  // take the provenance from the write that did.
  assert.equal(store.knowledgeItems[0].writtenByCallID, "call-1");
});

test("a write whose short id matches two items links as a guess rather than a fact", () => {
  const store = readResearchRun({
    knowledge: {
      items: [{ full_id: "aaaaaaaaaaaa1111" }, { full_id: "aaaaaaaaaaaa2222" }],
      writes: [{ n: 3, id: "aaaaaaaaaaaa" }],
      reads: [],
    },
  });
  assert.equal(store.knowledgeItems[0].ambiguousLink, true);
});

test("the chain rows follow first use, and an unstated modality sorts last", () => {
  const calls = [
    readToolCall({ call_id: "a", n: 1, tool: "t", modality: "seismic" }),
    readToolCall({ call_id: "b", n: 2, tool: "u" }),
    readToolCall({ call_id: "c", n: 3, tool: "v", modality: "terrain" }),
  ];
  assert.deepEqual(orderModalities(calls), ["seismic", "terrain", UNSTATED_MODALITY]);
  // A gap in the record is not a kind of data; putting it in the middle lets it pass for one.
  assert.deepEqual(dataModalities(calls), ["seismic", "terrain"]);
  assert.deepEqual(dataModalities(run.calls).includes("knowledge"), false);
});

test("every renderable declares the kind it needs and the minimum that kind requires", () => {
  const kinds = new Set(run.renderables.map((item) => item.kind));
  for (const wanted of ["waveform", "raster", "series", "table", "vector"]) {
    assert.ok(kinds.has(wanted), `the reference run should exercise the ${wanted} renderer`);
  }
  for (const item of run.renderables) {
    if (item.kind === "raster") {
      assert.ok(item.grid.width > 0 && item.grid.height > 0);
      // A grid drawn on a frame it was never given is a map of somewhere else.
      if (item.grid.bounds === null) assert.equal(item.grid.crs, null);
      assert.ok(item.grid.decimation >= 1);
    }
    if (item.kind === "waveform") {
      for (const trace of item.traces) assert.ok(trace.decimation >= 1 && trace.samples.length > 0);
    }
  }
});

test("a column is numeric only when every value in it is a number", () => {
  // One string in a column of numbers makes it a text column: a right-aligned "unavailable" beside a
  // column of measurements reads as a measurement.
  const columns = columnsOf([
    { station: "AAA", snr: 470, note: null },
    { station: "BBB", snr: "unavailable", note: null },
  ]);
  assert.equal(columns.find((column) => column.key === "snr").numeric, false);
  assert.equal(columnsOf([{ snr: 1 }, { snr: 2 }])[0].numeric, true);
});

test("a run with nothing in it says why each panel is empty rather than showing a blank", () => {
  const empty = readResearchRun({});
  assert.equal(empty.calls.length, 0);
  for (const key of ["chain", "knowledge", "reasoning", "data"]) {
    assert.match(empty.absences[key], /\w/, `${key} must carry a reason`);
  }
});
