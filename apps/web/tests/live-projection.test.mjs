import assert from "node:assert/strict";
import test from "node:test";

import { followEventStream } from "../dist/src/event-stream.js";
import { EventProjection, EventReplayError } from "../dist/src/event-replay.js";

/*
 * The projection a live stream feeds, over a long session and a bad reconnect.
 *
 * One projection lived for the whole session, copied its maps for every event and kept every event:
 * run through the app's own modules, the cost per event rose from 0.13 ms at 5,000 events to 2.17 ms at
 * 30,000, and the heap from 29 to 96 MB, while the app's own view held 400. And a reconnect that had
 * missed sequences 4–6 threw, which the follower passed up to a catch that said nothing — the live
 * stream was over for that session.
 */

const event = (sequence, stream = "run-1") => ({
  schema_version: "1.0.0",
  event_id: `${stream}-event-${sequence}`,
  stream_id: stream,
  sequence,
  event_type: "work.updated",
  subject_id: `${stream}-work`,
  subject_revision: sequence,
  occurred_at: "2026-09-13T00:00:00Z",
  payload: {},
  artifacts: [],
  causation_id: null,
  correlation_id: null,
  extensions: {},
});
const page = (events, cursor) => ({ schema_version: "1.0.0", events, next_cursor: cursor, has_more: false });

test("a long live session costs the same per event at the end as at the start, and keeps only what it retains", () => {
  // Unbounded first, because that is where copying what is held made each event cost as much as all
  // the events before it: quadratic, over ten seconds for these. Linear is well under one.
  const unbounded = new EventProjection();
  let started = performance.now();
  for (let sequence = 1; sequence <= 20_000; sequence += 1) {
    unbounded.apply(page([event(sequence)], `cursor-${sequence}`));
  }
  let elapsed = performance.now() - started;
  assert.ok(elapsed < 3_000, `20,000 events took ${Math.round(elapsed)} ms`);

  const projection = new EventProjection(null, { retain: 400 });
  started = performance.now();
  for (let sequence = 1; sequence <= 20_000; sequence += 1) {
    projection.apply(page([event(sequence)], `cursor-${sequence}`));
  }
  elapsed = performance.now() - started;
  assert.ok(elapsed < 3_000, `20,000 retained events took ${Math.round(elapsed)} ms`);
  const snapshot = projection.snapshot();
  assert.equal(snapshot.events.length, 400);
  assert.equal(snapshot.events[0].sequence, 19_601, "the oldest are the ones let go");
  assert.equal(snapshot.cursor, "cursor-20000");
});

test("an event let go of and delivered again is recognised by its sequence, not refused", () => {
  const projection = new EventProjection(null, { retain: 2 });
  for (let sequence = 1; sequence <= 5; sequence += 1) projection.apply(page([event(sequence)], `c${sequence}`));
  assert.deepEqual(projection.apply(page([event(2)], "c6")), [], "a re-delivered old event was admitted again");
  assert.equal(projection.apply(page([event(6)], "c7")).length, 1);
  // Unbounded, an event behind its stream is still refused: nothing was let go, so it is not a re-delivery.
  const complete = new EventProjection();
  complete.apply(page([event(1), event(2)], "c1"));
  assert.throws(() => complete.apply(page([{ ...event(1), event_id: "a-different-event" }], "c2")), EventReplayError);
});

test("a stream that skipped sequences is reported and followed on, when the caller asks for that", () => {
  const gaps = [];
  const projection = new EventProjection(null, { onGap: (gap) => gaps.push(gap) });
  projection.apply(page([event(1), event(2), event(3)], "c1"));
  const admitted = projection.apply(page([event(7), event(8)], "c2"));
  assert.deepEqual(admitted.map((e) => e.sequence), [7, 8]);
  assert.deepEqual(gaps, [{ streamID: "run-1", expected: 4, received: 7 }]);

  // A replay that must be complete still refuses a gap, and a page that refuses leaves nothing behind.
  const strict = new EventProjection();
  strict.apply(page([event(1)], "c1"));
  assert.throws(() => strict.apply(page([event(2, "run-2"), event(3)], "c2")), EventReplayError);
  assert.deepEqual(strict.snapshot().events.map((e) => e.event_id), ["run-1-event-1"]);
});

test("a follower that reconnects past missed events keeps delivering, and says so", async () => {
  const abort = new AbortController();
  const delivered = [];
  const gaps = [];
  const connections = [
    [event(1), event(2), event(3)],
    // The daemon's window rolled while the connection was down.
    [event(7), event(8)],
  ];
  let opened = 0;
  await followEventStream({
    open: async () => {
      const events = connections[opened] ?? [];
      opened += 1;
      return {
        chunks: (async function* () {
          for (const e of events) yield `id: cursor-${e.sequence}\ndata: ${JSON.stringify(e)}\n\n`;
          if (opened === connections.length) abort.abort();
        })(),
        close: () => {},
      };
    },
    projection: new EventProjection(null, { retain: 400, onGap: (gap) => gaps.push(gap) }),
    signal: abort.signal,
    onEvents: (events) => delivered.push(...events.map((e) => e.sequence)),
    wait: async () => {},
  });
  assert.deepEqual(delivered, [1, 2, 3, 7, 8], "the stream died at the gap");
  assert.deepEqual(gaps, [{ streamID: "run-1", expected: 4, received: 7 }]);
});

/*
 * Found on 2026-09-28: a model that thinks aloud sent 3,970 fragments of reasoning and 1,741 of reply in
 * one run, and bounded oldest-first the window lost the opening of the reply being written: the chat
 * showed an answer starting mid-sentence.
 */
test("the live window drops a model's reasoning before the reply it is writing", async () => {
  await import("./i18n-fixture.mjs").catch(() => undefined);
  const { trimLive } = await import("../dist/src/app/support.js");
  const live = new Map();
  let n = 0;
  const add = (event_type) => { n += 1; live.set(`e${n}`, { event_type, event_id: `e${n}` }); };
  add("problem.submitted");
  for (let i = 0; i < 5; i += 1) add("assistant_text");
  for (let i = 0; i < 30; i += 1) { add("reasoning"); add("reasoning"); add("assistant_text"); }
  trimLive(live, 50);
  const kept = [...live.values()].map((event) => event.event_type);
  assert.equal(live.size, 50);
  assert.equal(kept[0], "problem.submitted", "the question stays");
  assert.equal(kept.filter((type) => type === "assistant_text").length, 35, "every fragment of the reply stays");
  // With no reasoning left to drop, the oldest goes, as before.
  const plain = new Map(Array.from({ length: 60 }, (_, i) => [`p${i}`, { event_type: "assistant_text" }]));
  trimLive(plain, 50);
  assert.deepEqual([...plain.keys()][0], "p10");
});
