import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
installFakeDOM();
const { followEventStream, EventStreamError } = await import("../dist/src/event-stream.js");
const { EventProjection } = await import("../dist/src/event-replay.js");
const { GatewayError } = await import("../dist/src/gateway.js");
const { WorkbenchApp } = await import("../dist/src/app.js");
const event = (id, sequence, extra = {}) => ({
  schema_version: "1.0.0", event_id: id, stream_id: "run-A", sequence,
  event_type: "work.updated", subject_id: "work-A", subject_revision: 1,
  occurred_at: "2026-09-13T00:00:00Z", payload: { summary: "retained event" },
  artifacts: [], causation_id: null, correlation_id: null, extensions: {}, ...extra,
});
const page = (events, cursor) => ({ schema_version: "1.0.0", events, next_cursor: cursor, has_more: false });
const frame = (entry, cursor) => `id: ${cursor}\ndata: ${JSON.stringify(entry)}\n\n`;
const resetError = (status = 409) => new GatewayError("The event cursor must be replayed", {
  status, code: "event_cursor_reset_required", details: { recoverable: true },
});

test("replay projection resets sequence/revision bookkeeping and retains boundedness and gap reporting", () => {
  const gaps = [];
  const old = new EventProjection(null, { retain: 1, onGap: gap => gaps.push(gap) });
  old.apply(page([event("old", 90, { subject_revision: 12 })], "epoch-old-90"));
  const replay = old.forCursorReplay();
  assert.equal(replay.cursor, null);
  assert.equal(replay.snapshot().events.length, 0);
  assert.equal(old.cursor, "epoch-old-90", "reset must not mutate the previous snapshot");
  replay.apply(page([event("old", 0)], "epoch-new-0"));
  replay.apply(page([event("new", 2)], "epoch-new-2"));
  assert.deepEqual(gaps, [{ streamID: "run-A", expected: 1, received: 2 }]);
  assert.deepEqual(replay.snapshot().events.map(entry => entry.event_id), ["new"], "retention bound was discarded during replay");
});

test("Workbench live replay accepts lower sequences once per event id and retains unrelated conversations", async () => {
  // Exercise the real app's following callback without constructing a DOM shell or contacting a gateway.
  const app = Object.create(WorkbenchApp.prototype);
  const oldEvent = event("kept-id", 90);
  const unrelated = event("other-conversation-event", 5, { stream_id: "run-B", subject_id: "work-B" });
  app.live = new Map([[unrelated.event_id, unrelated]]);
  const stored = { conversations: [{ id: "conversation-B", title: "Unrelated research", posts: ["retained post"] }],
    drafts: { "conversation-B": "Unsent human draft" }, selectedConversation: "conversation-B" };
  app.stored = stored;
  let rendered = 0, closed = 0, opens = 0;
  const cursors = [];
  // Counted where the stream hands events to the app: a redraw is scheduled per delivery and then
  // coalesced on a timer, so the redraws themselves no longer count deliveries.
  app.scheduleMessengerRender = () => { rendered++; };
  app.renderMessenger = () => { rendered++; };
  app.refresh = async () => { throw new Error("This contiguous replay must not need a poll"); };
  let finished;
  const done = new Promise(resolve => { finished = resolve; });
  app.gateway = { openEventStream: async cursor => {
    cursors.push(cursor); opens++;
    if (opens === 2) throw resetError();
    if (opens > 3) throw new Error("Unexpected extra replay connection");
    const first = opens === 1;
    return { chunks: (async function* () {
      if (first) { yield frame(oldEvent, "epoch-old-90"); return; }
      yield frame({ ...oldEvent, sequence: 0 }, "epoch-new-0");
      yield frame({ ...oldEvent, sequence: 0 }, "epoch-new-0-duplicate");
      yield frame(event("new-id", 1, { subject_revision: 2 }), "epoch-new-1");
      app.stopFollowing();
    })(), close() { closed++; if (!first) finished(); } };
  } };
  app.follow();
  let timer;
  try {
    await Promise.race([done, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Live cursor replay never settled")), 2000); })]);
  } finally { clearTimeout(timer); app.stopFollowing?.(); }
  assert.deepEqual(cursors, [null, "epoch-old-90", null]);
  assert.equal(closed, 2);
  assert.equal(rendered, 3, "same-epoch duplicate frame should not reach the app twice");
  assert.deepEqual([...app.live.keys()], ["other-conversation-event", "kept-id", "new-id"]);
  assert.equal(app.live.get("kept-id").sequence, 0, "repaired lower sequence was silently discarded");
  assert.equal(app.live.get("new-id").sequence, 1);
  assert.strictEqual(app.stored, stored, "cursor recovery replaced unrelated local conversation state");
  assert.equal(app.stored.drafts["conversation-B"], "Unsent human draft");
  assert.equal(app.stored.conversations[0].title, "Unrelated research");
});

test("a rejected null cursor spends the bounded retry budget instead of resetting forever", async () => {
  const cursors = [], waits = [];
  await assert.rejects(followEventStream({
    projection: new EventProjection("old-epoch"), signal: new AbortController().signal,
    open: async cursor => { cursors.push(cursor); if (cursors.length > 8) throw new Error("Runaway reset guard"); throw resetError(); },
    onEvents() { assert.fail("failed opens cannot deliver events"); },
    maxReconnects: 2, wait: async delay => { waits.push(delay); },
  }), error => error instanceof EventStreamError && /could not reconnect/.test(error.message));
  assert.deepEqual(cursors, ["old-epoch", null, null, null]);
  assert.deepEqual(waits, [250, 500]);
});

test("only the typed 409 recovery response may reset a non-null cursor", async () => {
  const cursors = [], waits = [];
  await assert.rejects(followEventStream({
    projection: new EventProjection("valid-cursor"), signal: new AbortController().signal,
    open: async cursor => { cursors.push(cursor); throw resetError(403); },
    onEvents() {}, maxReconnects: 1, wait: async delay => { waits.push(delay); },
  }), /could not reconnect/);
  assert.deepEqual(cursors, ["valid-cursor", "valid-cursor"], "authorization failure must not trigger history replay");
  assert.deepEqual(waits, [250]);
});

test("ordinary transient failures retain their cursor and back off before successful delivery", async () => {
  const abort = new AbortController(), cursors = [], waits = [], received = [];
  const projection = new EventProjection();
  projection.apply(page([event("first", 5)], "cursor-5"));
  const result = await followEventStream({
    projection, signal: abort.signal,
    open: async cursor => {
      cursors.push(cursor);
      if (cursors.length < 3) throw new Error("ECONNRESET");
      return { chunks: (async function* () { yield frame(event("next", 6), "cursor-6"); abort.abort(); })(), close() {} };
    }, onEvents: events => received.push(...events), maxReconnects: 2,
    wait: async delay => { waits.push(delay); },
  });
  assert.deepEqual(cursors, ["cursor-5", "cursor-5", "cursor-5"]);
  assert.deepEqual(waits, [250, 500]);
  assert.equal(result.cursor, "cursor-6");
  assert.deepEqual(received.map(entry => entry.event_id), ["next"]);
});

test("a zero retry budget still permits one explicit cursor replay, then terminates a failed fresh open", async () => {
  const cursors = [];
  await assert.rejects(followEventStream({
    projection: new EventProjection("old-epoch"), signal: new AbortController().signal,
    open: async cursor => { cursors.push(cursor); throw resetError(); },
    onEvents() {}, maxReconnects: 0, wait: async () => { assert.fail("zero budget must not wait"); },
  }), /could not reconnect/);
  assert.deepEqual(cursors, ["old-epoch", null]);
});
