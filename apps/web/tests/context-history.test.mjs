import assert from "node:assert/strict";
import test from "node:test";
import { restoreContextHistory } from "../dist/src/context-history.js";
import { GatewayError } from "../dist/src/gateway.js";
const event = (sequence, type = "context_manifest", run = "run-a") => ({
  schema_version: "1.0.0", event_id: `e${sequence}`, stream_id: "s", sequence,
  event_type: type, subject_id: run, subject_revision: sequence,
  occurred_at: "2026-09-13T00:00:00Z", causation_id: null, correlation_id: null,
  payload: { label: `record-${sequence}` }, artifacts: [], extensions: {},
});
const page = (events, cursor, more = false) => ({ schema_version: "1.0.0", events, next_cursor: cursor, has_more: more });

test("bounded recovery continues from an opaque cursor and only exposes requested context", async () => {
  const calls = [], seen = [];
  const gateway = { replayEvents: async (cursor, size) => {
    calls.push([cursor, size]);
    return cursor === null ? page([event(0, "tool_result"), event(1, "context_manifest", "another-run")], "opaque:A", true)
      : page([event(2)], "opaque:B");
  } };
  const first = await restoreContextHistory(gateway, new Set(["run-a"]), { maxPages: 1, onPage: es => seen.push(...es) });
  assert.deepEqual(first, { cursor: "opaque:A", complete: false, reason: "limit" });
  assert.equal(seen.length, 0);
  const last = await restoreContextHistory(gateway, new Set(["run-a"]), { cursor: first.cursor, onPage: es => seen.push(...es) });
  assert.equal(last.complete, true);
  assert.deepEqual(calls, [[null, 500], ["opaque:A", 500]]);
  assert.deepEqual(seen.map(e => e.event_id), ["e2"]);
});

test("a repaired cursor restarts from null once and keeps already emitted receipts", async () => {
  const calls = [], seen = [];
  let index = 0;
  const gateway = { replayEvents: async cursor => {
    calls.push(cursor); index++;
    if (index === 1) return page([event(10)], "expired", true);
    if (index === 2) throw new GatewayError("Replay from start", { status: 409, code: "event_cursor_reset_required" });
    return page([event(0)], "repaired");
  } };
  const result = await restoreContextHistory(gateway, new Set(["run-a"]), { onPage: es => seen.push(...es) });
  assert.equal(result.complete, true);
  assert.deepEqual(calls, [null, "expired", null]);
  assert.deepEqual(seen.map(e => e.event_id), ["e10", "e0"]);
});

test("non-advancing pages and ordinary cursor failures stop without fabricated recovery", async () => {
  await assert.rejects(restoreContextHistory({ replayEvents: async () => page([event(1)], "held", true) }, new Set(["run-a"]), {
    cursor: "held", onPage: () => assert.fail("invalid page must not reach the archive"),
  }), /non-advancing/);
  let calls = 0;
  await assert.rejects(restoreContextHistory({ replayEvents: async () => {
    calls++; throw new GatewayError("Wrong stream", { status: 400, code: "invalid_cursor" });
  } }, new Set(["run-a"]), { cursor: "other-stream", onPage() {} }), /Wrong stream/);
  assert.equal(calls, 1);
});

test("elapsed budget yields with a resumable cursor and oversize pages are refused", async () => {
  const result = await restoreContextHistory({ replayEvents: async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
    return page([event(0)], "resume-here", true);
  } }, new Set(["run-a"]), { maxMilliseconds: 1, onPage() {} });
  assert.deepEqual(result, { complete: false, cursor: "resume-here", reason: "yield" });
  await assert.rejects(restoreContextHistory({ replayEvents: async () => page(Array.from({ length: 501 }, (_, i) => event(i)), "too-much") },
    new Set(["run-a"]), { onPage: () => assert.fail("oversize page must not be projected") }), /event limit/);
});


test("old workspace subject revisions may restart without discarding immutable context history", async () => {
  const history = [
    { ...event(0, "workspace.updated", "workspace"), subject_revision: 3 },
    { ...event(1, "workspace.updated", "workspace"), subject_revision: 1 }, event(2),
  ];
  const seen = [];
  await restoreContextHistory({ replayEvents: async () => page(history, "tip") }, new Set(["run-a"]), { onPage: events => seen.push(...events) });
  assert.deepEqual(seen.map(e => e.event_id), ["e2"]);
});
