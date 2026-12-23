import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
globalThis.window ??= {};
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};
Object.defineProperty(FakeElement.prototype, "options", { get() { return this.children.filter((x) => x.tagName === "option"); }, configurable: true });

const { recordedContext, runReply } = await import("../dist/src/run-reply.js");
const { researchRunFromCalls } = await import("../dist/src/research-run.js");
const { runShape, stagesWithContent } = await import("../dist/src/research-journey-model.js");
const { mountResearchJourney } = await import("../dist/src/research-journey.js");
const { mountWorkbench } = await import("../dist/src/workbench-view.js");
const { mountCaseBar, readCaseState, readableRevision } = await import("../dist/src/case-bar.js");
const { scopeSentence } = await import("../dist/src/record-scope.js");
const { SelectionBus } = await import("../dist/src/selection.js");

/*
 * The research workbench draws what the run was.
 *
 * A picture request answered by a text model showed a scientific case template: a study area computed
 * from the whole workspace, NOT SET beside outputs, prerequisites and scenario, six stage tabs, a sidebar
 * of zeros, "Recorded model · Not recorded" and the raw run id — and not the reply. A run that only
 * replied now shows its reply; a run with evidence shows the stages that have some.
 */

const words = (node) => (node ? [node.textContent ?? "", ...(node.children ?? []).map(words)].join(" ").replace(/\s+/g, " ") : "");
let sequence = 0;
const event = (event_type, payload, { run = "run-a", artifacts = [] } = {}) =>
  ({ event_type, sequence: ++sequence, subject_id: run, payload, artifacts, extensions: {} });
const call = (id, tool, args = {}) => ({ callID: id, sequence: ++sequence, tool, args, result: "read", ok: true, startedAtSeconds: null,
  durationSeconds: null, phases: null, modality: null, derivedFromCallIDs: null, replay: null });
const journey = (run, reply, extra = {}) => {
  const root = document.createElement("div");
  const view = mountResearchJourney(root, { run, problem: { objective: "Generate an image of a dolphin flying through a mall" }, bus: new SelectionBus(), panels: [], sharedParams: {}, reply, ...extra });
  return { root, view, text: () => words(root) };
};

/* ------------------------------------------------------------------------------------ the reply */

test("a run's reply is read from its own events, and nothing the events do not state is filled in", () => {
  const events = [
    event("model_selected", { model: "base3.6:27b", because: "the configured default", provider: "onsite" }),
    event("assistant_text", { text: "I don't have " }), event("assistant_text", { text: "image generation." }),
    event("assistant_text", { text: "another run's words" }, { run: "run-b" }),
    event("run.finished", { terminal: "done", status: "satisfied" }),
  ];
  const reply = runReply(events, "run-a", (id) => `/artifacts/${id}`);
  assert.deepEqual(reply, { runId: "run-a", verdict: null, model: "base3.6:27b", because: "the configured default", text: "I don't have image generation.", picture: null, ended: null, outcome: "done" },
    "streamed chunks were trimmed or another run's text was taken");
  assert.equal(runReply(events, "run-c", () => ""), null);
  assert.equal(runReply(events, "", () => ""), null);
});

test("a picture, a completed reply and the reason a run ended are each read as published", () => {
  const picture = runReply([
    event("assistant.completed", { text: "Made on this machine by DRAW.2-small-4B.", artifact_labels: { art1: "dolphin.png" } },
      { artifacts: [{ artifact_id: "art1", media_type: "image/png" }] }),
    event("run.finished", { terminal: "done" }),
  ], "run-a", (id) => `/artifacts/${id}`);
  assert.deepEqual(picture.picture, { href: "/artifacts/art1", label: "dolphin.png" });
  assert.equal(picture.text, "Made on this machine by DRAW.2-small-4B.");

  const unaddressable = runReply([event("assistant.completed", { text: "x" }, { artifacts: [{ artifact_id: "art1", media_type: "image/png" }] })], "run-a", () => "");
  assert.equal(unaddressable.picture, null, "a picture with no address was offered");

  const refused = runReply([
    event("error", { message: "No local model qualified. Nothing was sent anywhere." }),
    event("run.finished", { terminal: "error" }),
  ], "run-a", () => "");
  assert.equal(refused.ended, "No local model qualified. Nothing was sent anywhere.");
});

test("stopping after a failed tool preserves narration once without offering it as an answer", () => {
  const narration = "I'll read the metrics file and inspect the convergence chart.";
  const picked = event("model_selected", { model: "research-worker" });
  const chunk = { ...event("assistant_text", { text: narration }), event_id: "chunk" };
  const read = event("tool_result", { id: "read", name: "read", isError: true, output: "Missing file" });
  const approval = event("tool_call", { id: "inspect", name: "bash", input: { command: "ls" } });
  const pending = [picked, chunk, read, approval, chunk];
  const project = (events, turn) => runReply(events, "run-a", () => "", turn);
  const run = researchRunFromCalls([call("read", "read")], "run-a");
  const live = project(pending);
  const { text, root, view } = journey(run, live, { judgeReply() {} });
  assert.equal(live.text, narration);
  assert.doesNotMatch(text(), /Answered by/);
  const stop = event("run.stopped", { summary: "The operator stopped the run." });
  const stopped = project([...pending, stop]);
  assert.equal(view.update(run, null, stopped), false);
  assert.match(text(), /Stopped before a final answer/);
  assert.match(text(), /Partial work/);
  assert.equal(root.querySelectorAll(".rw-reply-text").length, 1);
  // The gateway emits assistant.completed even when all it saved was the pre-tool narration.
  const saved = event("assistant.completed", { text: narration });
  const closed = event("run.finished", { terminal: "aborted", status: "cancelled", message: "Aborted." });
  const other = event("run.finished", { terminal: "done" }, { run: "other" });
  const settled = project([...pending, stop, saved, closed, other]);
  view.update(run, null, settled);
  view.applyPending();
  assert.doesNotMatch(text(), /Answered by|Made by/);
  assert.equal(root.querySelector(".rw-reply-verdict"), null);
  assert.equal(words(root.querySelector(".rw-reply-text")).trim(), narration);
  view.destroy();
});

test("reopening an old question uses its recorded outcome after the terminal event has scrolled away", () => {
  const known = { runId: "run-a", objective: "Inspect the data", model: "research-worker", reply: "I'll inspect it.", outcome: "aborted" };
  const picked = event("model_selected", { model: "research-worker" });
  for (const events of [[], [picked]]) {
    const reply = runReply(events, "run-a", () => "", known);
    assert.equal(reply.outcome, "aborted");
    const { text, view } = journey(researchRunFromCalls([], "run-a"), reply);
    assert.match(text(), /Partial work/);
    assert.match(text(), /I'll inspect it/);
    assert.doesNotMatch(text(), /Answered by/);
    view.destroy();
  }
  assert.equal(runReply([], "different-run", () => "", known), null);
  const done = runReply([picked, event("assistant.completed", { text: "The error fell fourfold." }),
    event("run.finished", { terminal: "done", status: "partial" })], "run-a", () => "");
  const { text, view } = journey(researchRunFromCalls([], "run-a"), done);
  assert.match(text(), /Answered by research-worker/);
  assert.doesNotMatch(text(), /Stopped before a final answer/);
  view.destroy();
});

/* ------------------------------------------------------------------------------------ the shape */

test("a run is research only when a stage has something to show", () => {
  const replied = { model: "m", because: null, text: "hello", picture: null, ended: null };
  assert.equal(runShape(null, null), "nothing");
  assert.equal(runShape(researchRunFromCalls([], "run-a"), null), "nothing");
  assert.equal(runShape(researchRunFromCalls([], "run-a"), replied), "reply");
  assert.equal(runShape(researchRunFromCalls([call("c1", "read")], "run-a"), replied), "research");
  assert.deepEqual(stagesWithContent(researchRunFromCalls([call("c1", "read")], "run-a")), ["overview", "analysis"]);
  assert.deepEqual(stagesWithContent(researchRunFromCalls([call("c1", "spatial_near", { min_lat: 10, max_lat: 11, min_lon: 20, max_lon: 21 })], "run-a")),
    ["overview", "analysis", "map"], "a call with a footprint did not offer the map");
});

test("a reply preserves its question and attribution with workspace navigation and optional context", () => {
  const reply = { model: "base3.6:27b", because: "the configured default", text: "I don't have image generation capabilities.", picture: null, ended: null };
  const { root, view, text } = journey(researchRunFromCalls([], "run-a"), reply);
  assert.match(text(), /Generate an image of a dolphin flying through a mall/);
  assert.match(text(), /Answered by base3\.6:27b — the configured default/);
  assert.match(text(), /I don't have image generation capabilities\./);
  assert.match(text(), /No tool execution or evidence records are available in this view/);
  assert.doesNotMatch(text(), /used no tools and read no evidence/, "missing records must not assert that evidence was never read");
  for (const noise of [/Result and evidence/, /No verifier verdict/, /Not recorded/, /No plan published/, /run-a/, /Draft research question/]) {
    assert.doesNotMatch(words(root.querySelector(".rw-reply")), noise);
  }
  assert.deepEqual(root.querySelectorAll(".rw-tab").map(tab => tab.dataset.stage), ["overview"]);
  assert.equal(root.classList.contains("rw-context-open"), false, "context should start collapsed");
  view.destroy();
});

/*
 * Found on 2026-09-29: a stand-up answer read from a recalled transcript was shown in Research as "No tool
 * execution or evidence records", while the chat showed the transcript it was given beside the question.
 */
test("a reply that called no tool shows what it was given, closed, instead of saying there is nothing", () => {
  const manifest = { included: [{ kind: "knowledge", label: "standup-0925.wav (transcribed by speech)", transformation: "passed whole" }],
    excluded: [], receiving_model: "base3.8:27b-mlx", total_tokens: 1188, budget_tokens: 178264 };
  const reply = runReply([
    event("context_manifest", manifest),
    event("assistant.completed", { text: "The check shot survey; Lee reviews the tie." }),
    event("run.finished", { terminal: "done" }),
  ], "run-a", () => "");
  assert.deepEqual(reply.context, { type: "snapshot", payload: manifest });
  const { root, view, text } = journey(researchRunFromCalls([], "run-a"), reply);
  const given = root.querySelector(".rw-reply-context");
  assert.ok(given, "what it was given is not offered");
  assert.equal(given.open, false, "it starts closed");
  assert.match(words(given), /standup-0925\.wav \(transcribed by speech\)/);
  assert.equal(given.querySelector("[data-context-question]"), null, "no button here that drafts a chat message");
  assert.doesNotMatch(text(), /No tool execution or evidence records/);
  view.destroy();

  // The daemon's record of the run carries it too, for when the event window no longer does.
  assert.deepEqual(recordedContext({ run_id: "run-a", chain: [], context: manifest }), { type: "snapshot", payload: manifest });
  assert.equal(recordedContext({ run_id: "run-a", chain: [] }), undefined);
  assert.equal(recordedContext({ context: { included: "not a list" } }), undefined);
});

test("a picture shows the picture and who made it; a refusal shows why nothing ran", () => {
  const picture = journey(researchRunFromCalls([], "run-a"), { model: "DRAW.2-small-4B", because: "you asked for it by name", text: "Made on this machine.", picture: { href: "/a/1", label: "dolphin.png" }, ended: null });
  assert.ok(picture.root.querySelector(".artifact-picture"), "the picture is not shown");
  assert.match(picture.text(), /Made by DRAW\.2-small-4B — you asked for it by name/);
  picture.view.destroy();

  const refused = journey(researchRunFromCalls([], "run-a"), { model: null, because: null, text: null, picture: null, ended: "No local model qualified for it. Nothing was sent anywhere." });
  assert.match(refused.text(), /No local model qualified for it/);
  assert.match(refused.text(), /No execution records are available in this view/);
  refused.view.destroy();
});

test("nothing run yet says how to start, once", () => {
  const { text, view } = journey(null, null, { request: () => {} });
  assert.match(text(), /Nothing has run yet/);
  assert.match(text(), /Draft research question/);
  view.destroy();
});

test("a run with calls offers only the stages it has, and its rail lists no zeros", () => {
  const run = researchRunFromCalls([call("c1", "read_instrument"), call("c2", "read_instrument")], "run-a");
  const { root, view, text } = journey(run, { model: "alpha", because: "you asked for it by name", text: "Two headers read.", picture: null, ended: null });
  assert.deepEqual(root.querySelectorAll(".rw-tab").map((tab) => tab.dataset.stage), ["overview", "analysis"]);
  root.querySelector('[data-stage="overview"]').dispatch("click");
  assert.match(text(), /Two headers read\./, "the reply is not beside the evidence");
  assert.match(text(), /Model alpha/, "the reported model is not named in the result");
  const rail = words(root.querySelector(".rw-inspector"));
  assert.match(rail, /Tool calls 2/);
  assert.doesNotMatch(rail, /Loaded data|Claims|Unsupported|Gap reports|No verifier verdict/);
  view.destroy();
});

test("a reply arrives on screen at once; research waits for the reader", () => {
  const { root, view, text } = journey(null, null);
  assert.equal(view.update(researchRunFromCalls([], "run-a"), null, { model: null, because: null, text: "Here it is.", picture: null, ended: null }), false);
  assert.match(text(), /Here it is\./);
  assert.equal(view.update(researchRunFromCalls([call("c1", "read")], "run-a"), null, { model: null, because: null, text: "Here it is.", picture: null, ended: null }), false,
    "the first evidence did not replace a reply-only view");
  assert.equal(root.querySelectorAll(".rw-tab").length, 2);
  view.destroy();
});

/* -------------------------------------------------------------------------------- the workbench */

test("a reply hides the empty case while keeping the workspace layout available", () => {
  const root = document.createElement("div");
  const reply = { model: "m", because: null, text: "hello", picture: null, ended: null };
  const workbench = mountWorkbench(root, { run: researchRunFromCalls([], "run-a"), problem: null, program: null, principals: [], addressable: [],
    workspace: "shapes", reply, caseOf: () => new Promise(() => {}) });
  const caseHost = root.querySelector(".wb-case-host"), modeBar = root.querySelector(".rj-mode");
  assert.equal(caseHost.hidden, true, "a case bar was shown for a reply");
  assert.equal(modeBar.hidden, false, "workspace layout should remain reachable");
  workbench.updateRun(researchRunFromCalls([call("c1", "read")], "run-a"), null, reply);
  assert.equal(caseHost.hidden, false);
  assert.equal(modeBar.hidden, false);
  workbench.destroy();
});

/* ------------------------------------------------------------------------------- the case bar */

test("the case bar says its scope without identifiers, and what a run may do in words", () => {
  assert.equal(scopeSentence({ kind: "mixed", run_id: "run-example-7", workspace_id: "workspace:example" }),
    "The question and its execution belong to this run; the study area and evidence describe the whole workspace.");
  const host = document.createElement("div");
  mountCaseBar(host, readCaseState({ question: "Q", execution: "done", permittedOperations: ["pure", "read", "write", "external"],
    evidenceRevision: "snapshot knowledge-42 as of 2026-01-01T00:00:00.000Z", scope: { kind: "mixed", run_id: "run-example-7", workspace_id: "workspace:example" } }),
  { instanceID: "case", params: {}, run: null, bus: new SelectionBus(), setParams() {}, reveal() {} });
  const text = words(host);
  assert.doesNotMatch(text, /run-example-7|workspace:example/, "an identifier is on screen");
  assert.match(text, /compute, read the workspace, change the workspace, reach outside this machine/);
  assert.match(text, /knowledge revision 42/);
  assert.doesNotMatch(text, /2026-01-01T00:00:00\.000Z/, "the evidence time is shown as a raw instant");
  assert.equal(readableRevision("D0+D1"), "D0+D1", "a label with nothing to translate was changed");
});

/*
 * Seen on 2026-09-23: the Research panel's reply card set the reply's text verbatim, so a reply's
 * bold, emphasis and code showed as their markers there while the chat beside it rendered them — and a
 * reply with no heading, list or table went through that setter whole. The card uses the chat's rules.
 */
test("the reply card renders inline markdown the way the chat does", () => {
  const reply = { runId: "run-a", verdict: null, model: "base3.6:27b", because: null, text: "**Bottom line:** nobody has a proof. See `zeta`.\n\n## What is known\n- Over 10^13 zeros verified.", picture: null, ended: null };
  const { root } = journey(researchRunFromCalls([], "run-a"), reply);
  const find = (node, test) => (test(node) ? node : (node.children ?? []).map((c) => find(c, test)).find(Boolean));
  const body = find(root, (n) => String(n.className ?? "").split(" ").includes("rw-reply-text"));
  assert.ok(body, "the reply card is drawn");
  assert.ok(find(body, (n) => String(n.tagName ?? "").toLowerCase() === "strong"), "bold is bold");
  assert.ok(find(body, (n) => String(n.tagName ?? "").toLowerCase() === "code"), "code is code");
  assert.ok(find(body, (n) => /^h[1-6]$/i.test(String(n.tagName ?? ""))), "a heading is a heading");
  assert.doesNotMatch(words(body), /\*\*|## /, "no markers are left on screen");
});
