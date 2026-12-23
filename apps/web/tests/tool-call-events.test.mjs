import assert from "node:assert/strict";
import test from "node:test";

import { TOOL_CALL_EXTENSION, toolCalls } from "../dist/src/tool-call.js";

// These tests extend the synthetic research scenarios with delegates, overlapping
// runs, pending results and paginated event streams.

let sequence = 0;
const event = (event_type, payload, { subject = "run-a", extensions = {} } = {}) =>
  ({ event_type, sequence: ++sequence, subject_id: subject, payload, extensions });
const call = (id, name, input, options) => event("tool_call", { type: "tool_call", id, name, input }, options);
const result = (id, name, output, isError, options) => event("tool_result", { type: "tool_result", id, name, output, ...(isError ? { isError } : {}) }, options);

test("a call and its result are one entry, with nothing the runtime did not state", () => {
  const [entry] = toolCalls([call("t1", "read_instrument", { path: "synthetic/survey-a.sgy" }), result("t1", "read_instrument", "SEG-Y reel")], "run-a");
  assert.equal(entry.callID, "t1");
  assert.equal(entry.tool, "read_instrument");
  assert.deepEqual(entry.args, { path: "synthetic/survey-a.sgy" });
  assert.equal(entry.result, "SEG-Y reel");
  assert.equal(entry.ok, true);
  assert.deepEqual([entry.startedAtSeconds, entry.durationSeconds, entry.phases, entry.modality, entry.derivedFromCallIDs, entry.replay],
    [null, null, null, null, null, null], "timing, modality or dataflow was inferred from the events");
});

test("only an error result is a failure, and a call still running has no result yet", () => {
  const [failed, running] = toolCalls([
    call("t1", "read", { path: "missing.md" }), result("t1", "read", "ENOENT", true),
    call("t2", "read", { path: "report.md" }),
  ], "run-a");
  assert.equal(failed.ok, false);
  assert.equal(running.ok, true);
  assert.equal(running.result, undefined);
});

test("delegates' calls are kept apart, named as Activity names them", () => {
  const delegated = (delegation, inner) => event("delegation_event", { id: delegation, persona: "modeling", event: inner.payload });
  const calls = toolCalls([
    delegated("d1", call("t1", "read", { path: "a.md" })), delegated("d1", result("t1", "read", "A")),
    delegated("d2", call("t1", "read", { path: "b.md" })), delegated("d2", result("t1", "read", "B")),
  ], "run-a");
  assert.deepEqual(calls.map((c) => [c.callID, c.result]), [["d1/t1", "A"], ["d2/t1", "B"]]);
});

test("a run's calls are its own, not those of the run before it in the same page", () => {
  const events = [
    call("t1", "read", { path: "old.md" }, { subject: "run-old" }), result("t1", "read", "old", false, { subject: "run-old" }),
    call("t9", "read", { path: "new.md" }), result("t9", "read", "new"),
  ];
  assert.deepEqual(toolCalls(events, "run-a").map((c) => c.callID), ["t9"]);
});

test("a call carried in the extension is not counted twice by its pair", () => {
  const carried = { tool: "read", call_id: "t1", args: { path: "a.md" }, result: "A", ok: true };
  const calls = toolCalls([call("t1", "read", { path: "a.md" }, { extensions: { [TOOL_CALL_EXTENSION]: carried } }), result("t1", "read", "A")], "run-a");
  assert.equal(calls.length, 1);
});

test("a result whose call is not in the page does not become a call with invented arguments", () => {
  assert.deepEqual(toolCalls([result("t1", "read", "A")], "run-a"), []);
});
