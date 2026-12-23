import assert from "node:assert/strict";
import test from "node:test";

import {
  followEventStream,
  SSEParser,
  SSEParseError,
} from "../dist/src/event-stream.js";
import { EventProjection } from "../dist/src/event-replay.js";

test("SSE parsing handles split CRLF and validates memory limits", () => {
  const parser = new SSEParser();
  assert.deepEqual(parser.feed("data: ok\r"), []);
  assert.deepEqual(parser.feed("\n\r\n"), [{
    event: "message",
    data: "ok",
    id: null,
    retry: null,
  }]);
  assert.throws(
    () => new SSEParser({ maxBufferedBytes: 2, maxEventBytes: 3 }),
    SSEParseError,
  );
});

test("live event following decodes typed events, advances cursor, and honors abort", async () => {
  const abort = new AbortController();
  const admitted = [];
  let closed = false;
  const event = {
    schema_version: "1.0.0",
    event_id: "event-1",
    stream_id: "run-1",
    sequence: 1,
    event_type: "work.updated",
    subject_id: "work-1",
    subject_revision: 1,
    occurred_at: "2026-07-17T00:00:00Z",
    payload: { summary: "running" },
    artifacts: [],
    causation_id: null,
    correlation_id: null,
    extensions: {},
  };
  const snapshot = await followEventStream({
    open: async (cursor) => {
      assert.equal(cursor, null);
      return {
        chunks: (async function* () {
          yield `id: cursor-1\ndata: ${JSON.stringify(event)}\n\n`;
          abort.abort();
        })(),
        close: () => {
          closed = true;
        },
      };
    },
    projection: new EventProjection(),
    signal: abort.signal,
    onEvents: (events) => admitted.push(...events),
  });
  assert.equal(snapshot.cursor, "cursor-1");
  assert.equal(admitted[0].event_id, "event-1");
  assert.equal(closed, true);
});

test("live event following rejects duplicate raw JSON keys before decoding", async () => {
  const abort = new AbortController();
  await assert.rejects(
    followEventStream({
      open: async () => ({
        chunks: (async function* () {
          yield 'id: cursor-1\ndata: {"event_id":"one","event_id":"two"}\n\n';
        })(),
        close: () => {},
      }),
      projection: new EventProjection(),
      signal: abort.signal,
      onEvents: () => {},
      maxReconnects: 0,
    }),
    /SSE event data must be JSON/,
  );
});

const anEvent = (n) => ({
  schema_version: "1.0.0",
  event_id: `event-${n}`,
  stream_id: "run-1",
  sequence: n,
  event_type: "work.updated",
  subject_id: "work-1",
  subject_revision: n,
  occurred_at: "2026-07-17T00:00:00Z",
  payload: { summary: "running" },
  artifacts: [],
  causation_id: null,
  correlation_id: null,
  extensions: {},
});

/*
 * `maxReconnects` exists to stop an endless retry against a server that is gone. It counted every
 * reconnection instead of every *consecutive failure*, and `attempt` never reset — so a page left
 * open across eleven daemon restarts, each one connecting cleanly and delivering events, died with
 * "event stream closed before completion" and stopped following.
 *
 * That is the ordinary life of a workbench somebody leaves open: this session restarted the daemon
 * about fifteen times. The delay grows with the same counter, so reconnections also slowed toward the
 * ten-second ceiling while the server was healthy the whole time.
 */
test("a stream that keeps reconnecting successfully is not killed by the failure budget", async () => {
  const abort = new AbortController();
  const admitted = [];
  let opens = 0;
  const snapshot = await followEventStream({
    open: async () => {
      opens += 1;
      return {
        // Each connection delivers an event and then ends, as a daemon restart does.
        chunks: (async function* () {
          yield `id: cursor-${opens}\ndata: ${JSON.stringify(anEvent(opens))}\n\n`;
          if (opens >= 14) abort.abort();
        })(),
        close: () => {},
      };
    },
    projection: new EventProjection(),
    signal: abort.signal,
    onEvents: (events) => admitted.push(...events),
    maxReconnects: 3,
    wait: async () => {},
  });
  assert.equal(opens, 14, "a healthy reconnection is not spent from the failure budget");
  assert.equal(admitted.length, 14, "and every event still arrives");
  assert.equal(snapshot.cursor, "cursor-14");
});

// The budget still bites where it was written to: a server that cannot be reached at all.
test("a server that never answers still gives up after the budget", async () => {
  const abort = new AbortController();
  await assert.rejects(
    followEventStream({
      open: async () => {
        throw new Error("ECONNREFUSED");
      },
      projection: new EventProjection(),
      signal: abort.signal,
      onEvents: () => {},
      maxReconnects: 3,
      wait: async () => {},
    }),
    /could not reconnect/,
  );
});
