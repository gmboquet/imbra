import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { tokenReceipt, tokenUsageByRun, mergeTokenUsage } from "../dist/src/token-usage.js";
import { renderTokenUsage } from "../dist/src/token-usage-view.js";
import { spendByRun } from "../dist/src/project-model.js";
import { merge, readArchive } from "../dist/src/transcript-archive.js";
import { restoreContextHistory } from "../dist/src/context-history.js";
import { threadsFrom } from "../dist/src/space-model.js";
import { renderMessengerView } from "../dist/src/messenger-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

const fixture = JSON.parse(readFileSync(new URL("fixtures/token-accounting.json", import.meta.url)));
const event = (payload, id = String(payload.accounting?.revision ?? "legacy"), run = "run-a") => ({
  schema_version: "1.0.0", event_id: id, stream_id: "stream", sequence: Number(id) || 1,
  event_type: payload.type, subject_id: run, subject_revision: Number(id) || 1,
  occurred_at: "2026-10-22T16:00:00Z", payload, artifacts: [], extensions: {}, causation_id: null, correlation_id: null,
});
const events = () => fixture.events.map(e => event(structuredClone(e)));
const summary = es => tokenUsageByRun(es).get("run-a");
const text = el => (el.textContent ?? "") + (el.children ?? []).map(text).join(" ");

test("runtime-generated complete/partial/missing receipts select one shared cumulative snapshot", () => {
  const usage = summary(events());
  assert.equal(usage.unavailable, false);
  assert.equal(usage.ledgers.length, 1);
  assert.equal(usage.ledgers[0].reportedTokens, 250);
  assert.equal(usage.ledgers[0].conservativeTokens, 1087);
  assert.equal(usage.ledgers[0].remainingTokens, 58663);
  assert.equal(usage.requests.length, 3);
});

test("duplicates, reversed order and nested children cannot sum or downgrade snapshots", () => {
  const es = events(), expected = summary(es);
  const wrapped = es.map(e => ({ ...e, event_type: "delegation_event", payload: { event: { type: "delegation_event", event: e.payload } } }));
  assert.deepEqual(summary([...wrapped.reverse(), ...es, ...es]), expected);
  assert.deepEqual(mergeTokenUsage(summary(es.slice(4)), summary(es.slice(0, 4))), expected);
});

test("run identity and ledger identity are both preserved", () => {
  const es = events(), other = es.map(e => ({ ...e, subject_id: "run-b", payload: { ...e.payload, accounting: { ...e.payload.accounting, ledgerId: "other" } } }));
  const runs = tokenUsageByRun([...es, ...other]);
  assert.equal(runs.size, 2); assert.equal(runs.get("run-b").ledgers[0].ledgerId, "other");
  const sharedRun = summary([...es, ...other.map(e => ({ ...e, subject_id: "run-a" }))]);
  assert.equal(sharedRun.ledgers.length, 2, "independent ledgers remain separate, never an invented total");
});

test("unrecognized schemas, malformed numbers and incomplete exact claims stay unavailable", () => {
  for (const delta of [{ schema: "imbra.token-accounting/2" }, { reportedTokens: -1 }, { reservedTokens: Infinity },
    { revision: 1.5 }, { reported: { inputTokens: 120 } }, { responseObserved: "true" }, { dispatched: 1 }]) {
    const receipt = { ...fixture.events[1].accounting, ...delta };
    assert.equal(tokenReceipt(receipt), null);
    assert.equal(summary([event({ type: "usage_accounting", accounting: receipt })]).unavailable, true);
  }
});

test("unknown per-call usage remains absent and explicit measured zero survives", () => {
  const missing = tokenReceipt(fixture.events[5].accounting);
  assert.equal(missing.reported.inputTokens, undefined);
  const zero = tokenReceipt({ ...fixture.events[1].accounting, reported: { inputTokens: 0, outputTokens: 0 } });
  assert.equal(zero.reported.inputTokens, 0);
  installFakeDOM();
  const view = text(renderTokenUsage(summary(events())));
  assert.match(view, /Reported input: Not reported · reported output: Not reported/);
  assert.match(view, /Calls with missing or partial usage: 2/);
  assert.match(view, /conservative portion: 1,087/);
});

test("actual response evidence and endpoint substitution remain distinct from selection", () => {
  installFakeDOM();
  let receipt = { ...fixture.events[1].accounting, servedModel: "actual-model", modelVersion: "build-7" };
  let view = text(renderTokenUsage(summary([event({ type: "usage_accounting", accounting: receipt })])));
  assert.match(view, /requested fixture-model, endpoint reported actual-model/);
  assert.match(view, /Reported model version: build-7/);
  view = text(renderTokenUsage(summary(events())));
  assert.match(view, /Exact server model identity was not separately reported/);
  receipt = { ...fixture.events[5].accounting, dispatched: false, responseObserved: false };
  view = text(renderTokenUsage(summary([event({ type: "usage_accounting", accounting: receipt })])));
  assert.match(view, /Reservation released without dispatch/);
  assert.doesNotMatch(view, /Response observed/);
});

test("request estimates include omission and basis without claiming measured context or deleting history", () => {
  installFakeDOM();
  const receipt = { ...fixture.events[1].accounting, context: { ...fixture.events[1].accounting.context, estimatedBefore: 12345, droppedMessages: 8 } };
  const view = text(renderTokenUsage(summary([event({ type: "usage_accounting", accounting: receipt })])));
  assert.match(view, /Estimated request input: 12,345 → 63/);
  assert.match(view, /omitted messages: 8/);
  assert.match(view, /UTF-8 bytes divided by 3/);
  assert.match(view, /does not mean the full transcript was deleted/);
});

test("bounded call details retain the authoritative total and disclose their coverage", () => {
  installFakeDOM();
  const es = Array.from({ length: 220 }, (_, i) => event({ type: "usage_accounting", accounting: {
    ...fixture.events[1].accounting, requestId: `call-${i}`, revision: i + 1, reportedTokens: (i + 1) * 160,
  } }));
  const usage = summary(es);
  assert.equal(usage.requests.length, 200); assert.equal(usage.ledgers[0].reportedTokens, 35200);
  assert.equal(usage.limited, true);
  assert.match(text(renderTokenUsage(usage)), /latest 200 call receipts/);
});

test("legacy project reports preserve unknown, real zero and event deduplication", () => {
  const selected = event({ type: "model_selected", model: "selected", estimated_cost: 0 });
  let row = spendByRun([selected]).get("run-a");
  assert.equal(row.inputTokens, null); assert.equal(row.outputTokens, null); assert.equal(row.cost, 0);
  const partial = event({ type: "usage", usage: { inputTokens: 5 } }, "old-usage");
  row = spendByRun([partial, partial, event({ type: "usage", usage: { outputTokens: 0 } }, "zero")]).get("run-a");
  assert.equal(row.inputTokens, 5); assert.equal(row.outputTokens, 0);
  row = spendByRun([event({ type: "usage", usage: { inputTokens: NaN, outputTokens: -2 } })]).get("run-a");
  assert.equal(row.inputTokens, null); assert.equal(row.outputTokens, null);
});

test("new project accounting owns mirrored usage events without double counting", () => {
  const row = spendByRun([...events(), event({ type: "usage", usage: { inputTokens: 9999, outputTokens: 111 } })]).get("run-a");
  assert.equal(row.inputTokens, null); assert.equal(row.accounting.ledgers[0].reportedTokens, 250);
});

test("chat archive survives bare/older refresh, reload and the actual messenger renderer", () => {
  const { FakeElement } = installFakeDOM();
  const base = { postId: "question", eventType: "problem.submitted", author: "you", kind: "message", summary: "Compare these sources",
    subjectId: "run-a", problemId: "run-a", parentProblemId: null, occurredAt: "2026-10-22T16:00:00Z" };
  let archive = merge({}, "chat", [{ ...base, tokenUsage: summary(events()) }]);
  archive = merge(archive, "chat", [{ ...base, tokenUsage: summary(events().slice(0, 1)) }]);
  archive = merge(archive, "chat", [base]);
  globalThis.localStorage.setItem("usage-test", JSON.stringify(archive));
  const reloaded = readArchive(globalThis.localStorage, "usage-test");
  assert.equal(reloaded.chat[0].tokenUsage.ledgers[0].revision, 6);
  const root = new FakeElement("div");
  renderMessengerView(root, threadsFrom(reloaded.chat), [], { experience: "simple", detail: "standard" });
  assert.match(text(root), /Usage & budget · 58,663 tokens available/);
  assert.equal(root.querySelectorAll(".token-usage").length, 1);
});

test("history recovery retains usage receipts including child events but excludes child prose", async () => {
  const receipts = events().slice(0, 2);
  const nested = event({ type: "delegation_event", event: receipts[1].payload }, "2");
  const unrelated = event({ type: "delegation_event", event: { type: "reasoning", text: "private" } }, "3");
  const seen = [];
  await restoreContextHistory({ replayEvents: async () => ({ schema_version: "1.0.0", events: [receipts[0], nested, unrelated], next_cursor: "done", has_more: false }) },
    new Set(["run-a"]), { onPage: es => seen.push(...es) });
  assert.deepEqual(seen.map(e => e.event_id), ["1", "2"]);
});
