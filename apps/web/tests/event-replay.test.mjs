import assert from "node:assert/strict";
import test from "node:test";

import { EventProjection, EventReplayError } from "../dist/src/event-replay.js";

const event = (id, sequence) => ({
  schema_version: "1.0.0",
  event_id: id,
  stream_id: "run-1",
  sequence,
  event_type: "work.updated",
  subject_id: "work-1",
  subject_revision: sequence,
  occurred_at: "2026-07-17T00:00:00Z",
  payload: {},
  artifacts: [],
  causation_id: null,
  correlation_id: null,
  extensions: {},
});

test("a malformed replay page cannot partially mutate the projection", () => {
  const projection = new EventProjection();
  assert.throws(() => projection.apply({
    schema_version: "1.0.0",
    events: [event("event-1", 1), event("event-3", 3)],
    next_cursor: "cursor-1",
    has_more: false,
  }), EventReplayError);
  assert.deepEqual(projection.snapshot(), { cursor: null, events: [] });
});



test("live projections still reject subject revision regressions", () => {
  const projection = new EventProjection();
  assert.throws(() => projection.apply({ schema_version: "1.0.0", events: [
    { ...event("one", 1), subject_revision: 3 }, { ...event("two", 2), subject_revision: 1 },
  ], next_cursor: "cursor", has_more: false }), /regressed/);
});
