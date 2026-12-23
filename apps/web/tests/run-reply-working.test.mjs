import assert from "node:assert/strict";
import test from "node:test";

const { runReply } = await import("../dist/src/run-reply.js");

const event = (type, payload, n) => ({ event_id: `e${n}`, event_type: type, subject_id: "run-1", payload, artifacts: [], occurred_at: `2026-10-01T00:00:0${n}Z` });

test("what a run wrote before its last tool call is parted from its answer where the daemon says the answer begins", () => {
  // Found on 2026-10-01: the workbench opened the answer with "I'll pull the relevant pieces together… Let me look."
  const working = "I'll pull the relevant pieces together. Let me look.\n\n";
  const answer = "The west pump's rated capacity is 55 L/s.";
  const reply = runReply([
    event("model_selected", { model: "base3.8:27b-mlx", because: "prior" }, 1),
    event("assistant.completed", { text: working + answer, worked_to: working.length }, 2),
  ], "run-1", () => "");
  assert.equal(reply.text, answer);
  assert.equal(reply.working, "I'll pull the relevant pieces together. Let me look.");
});

test("a reply with no parting, or one that would leave either side empty, is the answer whole", () => {
  const whole = "The west pump's rated capacity is 55 L/s.";
  for (const worked_to of [undefined, 0, whole.length, 3.5]) {
    const reply = runReply([event("assistant.completed", { text: whole, ...(worked_to === undefined ? {} : { worked_to }) }, 1)], "run-1", () => "");
    assert.equal(reply.text, whole, String(worked_to));
    assert.equal(reply.working, undefined);
  }
});
