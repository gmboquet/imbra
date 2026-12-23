import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalNumber,
  numbersIn,
  projectToolCall,
  readToolCall,
  summariseCall,
  toolCalls,
} from "../dist/src/tool-call.js";

const event = (extensions) => ({
  schema_version: "1.0.0",
  event_id: "event-1",
  stream_id: "run-1",
  sequence: 4,
  event_type: "work.updated",
  subject_id: "work-1",
  subject_revision: 1,
  occurred_at: "2026-09-01T00:00:00Z",
  payload: {},
  artifacts: [],
  causation_id: null,
  correlation_id: null,
  extensions,
});

test("the call rides on the event, and an event without one is not a call", () => {
  // The timeline's own fields are commentary about a step; this is the step. A reader who doubts a
  // number needs the tool, its arguments and its result, and none of the three has ever been there.
  const call = projectToolCall(
    event({
      "imbra.app:tool_call": {
        call_id: "call-34",
        n: 34,
        tool: "compute_impoundment",
        args: { case: "amber_basin", water_level_m: 2956 },
        result: { volume_Mm3: 800.0 },
        ok: true,
        modality: "terrain",
      },
    }),
  );
  assert.equal(call.callID, "call-34");
  assert.equal(call.tool, "compute_impoundment");
  assert.deepEqual(call.args, { case: "amber_basin", water_level_m: 2956 });
  assert.equal(projectToolCall(event({})), null);
  assert.equal(projectToolCall(event({ "imbra.app:tool_call": { args: {} } })), null);
});

test("a field the runtime did not send is absent, never invented", () => {
  // The synthetic run deliberately omits timing: 137 calls, no durations. Defaulting those to
  // zero would draw 137 identical bars of a measurement nobody made.
  const call = readToolCall({ tool: "fetch_waveform", n: 7 });
  assert.equal(call.startedAtSeconds, null);
  assert.equal(call.durationSeconds, null);
  assert.equal(call.phases, null);
  assert.equal(call.modality, null);
  assert.equal(call.replay, null);
  // `null` is nobody having recorded dataflow; `[]` would be "this call depended on nothing", which
  // is a different and much stronger claim.
  assert.equal(call.derivedFromCallIDs, null);
  assert.deepEqual(readToolCall({ tool: "x", derived_from_call_ids: [] }).derivedFromCallIDs, []);
});

test("a call is a failure only when the runtime says so", () => {
  // A runtime that does not say has not reported a failure. Treating silence as one would hatch a
  // whole run.
  assert.equal(readToolCall({ tool: "x" }).ok, true);
  assert.equal(readToolCall({ tool: "x", ok: false }).ok, false);
});

test("waiting and working are kept apart when the runtime splits them", () => {
  const call = readToolCall({
    tool: "fetch_weather_series",
    ok: false,
    duration_s: 75.01,
    phases: { connect: 75.0, compute: 0.01 },
  });
  assert.equal(call.durationSeconds, 75.01);
  assert.equal(call.phases.connect, 75);
  assert.equal(call.phases.transfer, null);
  // An empty bag is not a split. Three nulls would draw three segments of nothing.
  assert.equal(readToolCall({ tool: "x", phases: {} }).phases, null);
});

test("the full record survives beside the readable summary", () => {
  const big = { scenes: Array.from({ length: 40 }, (_, index) => ({ id: index, cloud: index / 2 })) };
  const call = readToolCall({ tool: "search_optical_scenes", n: 1, args: { days: 30 }, result: big });
  // A trace whose result is elided cannot be replayed, and a result that cannot be replayed is not
  // evidence. The summary is beside it, not instead of it.
  assert.equal(call.result.scenes.length, 40);
  assert.ok(summariseCall(call).includes("scenes ×40"));
});

test("calls arrive in execution order however the events did", () => {
  const at = (sequence) =>
    event({ "imbra.app:tool_call": { n: sequence, tool: `tool-${sequence}` } });
  const ordered = toolCalls([at(3), at(1), at(2)]);
  assert.deepEqual(ordered.map((call) => call.sequence), [1, 2, 3]);
});

test("a rounded quotation still finds the value a tool returned", () => {
  // A model writes 758.92 for a tool that returned 758.9217. Rounding is a presentation choice, and
  // treating the two as different numbers marks a correctly sourced figure as unsupported — the false
  // accusation that makes an honesty marker stop being believed.
  const found = numbersIn({ fused: { mean: 758.9217, sd: 15.7896 } });
  assert.ok(found.has(canonicalNumber(758.92)));
  assert.ok(found.has(canonicalNumber(15.79)));
  assert.ok(found.has(canonicalNumber(758.9217)));
});

test("a number a tool returned as text is still a number", () => {
  assert.ok(numbersIn({ magnitude: "5.2" }).has(canonicalNumber(5.2)));
});
