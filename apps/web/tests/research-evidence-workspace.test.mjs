import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { runReply } from "../dist/src/run-reply.js";
import { readRunTurn } from "../dist/src/run-turn.js";
import { researchRunFromCalls } from "../dist/src/research-run.js";
import { mountWorkbench } from "../dist/src/workbench-view.js";
import { journeyRevision } from "../dist/src/research-journey-model.js";
import { WorkbenchApp } from "../dist/src/app.js";

const words = node => [node.textContent ?? "", ...(node.children ?? []).map(words)].join(" ");
const fixture = () => ({ version: 1,
  sources: [{ id: "S1", label: "trial.json", sha256: "a".repeat(64), bytes: 310, omitted: 0 }],
  facts: [{ id: "E1", source: "S1", pointer: "/physical_pass", value: false, kind: "check", attention: true }],
  calculations: [{ id: "C1", label: "trial vs baseline · mae", expression: "(6 − 8) / 8 × 100", result: -25,
    inputs: [{ source: "S1", pointer: "/trial/mae", value: 6 }, { source: "S1", pointer: "/baseline/mae", value: 8 }], scope: "Comparability unverified" }],
  highlights: ["C1"], gaps: [], scope: "Source reports; physical validity remains unreviewed." });
const event = (event_type, payload, sequence, subject_id = "run-a") => ({ event_type, payload, sequence,
  subject_id, event_id: `e-${sequence}`, artifacts: [], extensions: {} });
const review = () => ({ status: "unreviewed", summary: "The answer does not cite its sources. Scientific review required.",
  checks: ["The answer does not cite its sources."], scope: "Reference checks only." });
const events = () => [event("evidence.brief", { brief: fixture() }, 1),
  event("assistant.completed", { text: "The model claims the physical checks passed." }, 2),
  event("evidence.review", review(), 3)];
function mount(reply) {
  const { FakeElement } = installFakeDOM();
  Object.defineProperty(FakeElement.prototype, "options", { get() { return this.children.filter(child => child.tagName === "option"); }, configurable: true });
  globalThis.window = { localStorage, addEventListener() {}, removeEventListener() {} };
  const root = document.createElement("div"), drafted = [];
  const run = researchRunFromCalls([], "run-a");
  const view = mountWorkbench(root, { run, problem: { objective: "Evaluate the trial and its remaining limitations." },
    program: null, principals: [], addressable: [], workspace: "evidence-workspace", reply,
    request: text => drafted.push(text), artifactUrl: id => `/original/${id}` });
  return { root, view, run, drafted };
}

test("same run events reach Research with review and evidence before the collapsed answer", () => {
  const record = events();
  record.push(event("evidence.brief", { brief: { ...fixture(), sources: [] } }, 4, "other-run"));
  const reply = runReply(record, "run-a", id => `/original/${id}`);
  const { root, view, drafted } = mount(reply);
  const card = root.querySelector(".rw-reply-with-evidence");
  assert.ok(card, "The real workbench did not receive the evidence-bearing reply");
  assert.equal(root.querySelectorAll(".research-evidence").length, 1);
  assert.match(words(card), /physical pass = false/);
  assert.match(words(card), /The answer does not cite its sources/);
  assert.doesNotMatch(words(card), /No tool execution or evidence records/);
  const answer = card.querySelector(".rw-reply-answer");
  assert.equal(answer.open, false);
  assert.ok(card.children.indexOf(card.querySelector(".research-evidence")) < card.children.indexOf(answer));
  assert.match(words(answer), /The model claims the physical checks passed/);
  assert.equal(card.querySelector(".rw-objective-details").open, false);
  assert.match(words(card.querySelector(".rw-objective-details").querySelector("summary")), /Evaluate the trial/);
  card.querySelectorAll("button").find(b => b.textContent === "Draft review questions").dispatch("click");
  assert.match(drafted[0], /sha256:aaaa/);
  const open = card.querySelectorAll("button").find(b => b.textContent === "Open complete source");
  let preview; open.dispatchEvent = event => { preview = event.detail; };
  open.dispatch("click");
  assert.equal(preview.artifactId, "a".repeat(64));
  assert.equal(preview.href, `/original/${"a".repeat(64)}`);
  view.destroy();
});

test("an unsupported source or review record cannot become a successful assessment", () => {
  const reply = runReply([event("evidence.brief", { brief: { ...fixture(), version: 2 } }, 1),
    event("evidence.review", { ...review(), status: "validated" }, 2)], "run-a", () => "");
  assert.equal(reply.evidenceBrief, null); assert.equal(reply.evidenceReview, null);
  const { root, view } = mount(reply);
  assert.equal(root.querySelector(".research-evidence"), null);
  assert.match(words(root), /Not assessed/);
  assert.doesNotMatch(words(root), /Nothing has run yet|Verifier passed|validated/);
  assert.ok(root.querySelector(".rw-evidence-unavailable")); view.destroy();
});

test("a finished review changes the same-run revision and expanded evidence survives updates", () => {
  const first = runReply(events().slice(0, 2), "run-a", () => "");
  const { root, view, run } = mount(first);
  const details = root.querySelector('[data-disclosure-key="evidence-sources"]');
  details.open = true; details.dispatch("toggle");
  const next = runReply(events(), "run-a", () => "");
  assert.notEqual(journeyRevision(run, "question", first), journeyRevision(run, "question", next));
  view.updateRun(run, { objective: "Evaluate the trial and its remaining limitations." }, next);
  assert.equal(root.querySelector('[data-disclosure-key="evidence-sources"]').open, true);
  assert.match(words(root.querySelector(".rw-evidence-review")), /Scientific review required/);
  view.destroy();
});

test("source evidence remains inspectable when the model never produces a final answer", () => {
  const reply = runReply([event("evidence.brief", { brief: fixture() }, 1),
    event("run.finished", { terminal: "budget_exhausted", message: "Time limit reached." }, 2)], "run-a", () => "");
  const { root, view } = mount(reply);
  assert.ok(root.querySelector(".research-evidence"));
  assert.match(words(root), /No final answer published|Time limit reached/);
  assert.doesNotMatch(words(root), /No tool execution or evidence records/); view.destroy();
});

test("decoded research loads once per run and a late previous-run response cannot replace the current record", async () => {
  const app = Object.create(WorkbenchApp.prototype), pending = new Map(), rendered = [];
  Object.assign(app, { state: { execution: { run_id: "run-a" } }, researchDocument: null,
    gateway: { getResearchRun(id) { return new Promise(resolve => pending.set(id, resolve)); } },
    renderResearch() { rendered.push(this.researchDocumentRunID); } });
  Object.assign(app, { activeConversation: "chat", stored: { conversations: [{ id: "chat", problemIds: ["run-a"] }] }, renderResearchPicker() {} });
  const old = app.loadResearchRun();
  app.state.execution.run_id = "run-b";
  app.stored.conversations[0].problemIds.push("run-b");
  const current = app.loadResearchRun();
  assert.deepEqual([...pending.keys()], ["run-a", "run-b"]);
  const document = { chain: [], reasoning: { answer: "Current result" } };
  pending.get("run-b")(document); await current;
  pending.get("run-a")({ chain: [], reasoning: { answer: "Stale result" } }); await old;
  assert.equal(app.researchDocument, document);
  assert.deepEqual(rendered, ["run-b"]);
  await app.loadResearchRun(); assert.equal(pending.size, 2);
});

test("production Research projection excludes old decoded records and retains evidence alongside current decoded records", () => {
  const app = Object.create(WorkbenchApp.prototype), updates = [];
  const document = { chain: [], reasoning: { answer: "Decoded answer" } };
  const state = { execution: { run_id: "run-a" }, event_page: { events: events() }, problem: { objective: "Current question" } };
  Object.assign(app, { state, live: new Map(), root: { querySelector: () => ({}) }, gateway: { artifactUrl: id => `/original/${id}` },
    researchDocument: document, researchDocumentRunID: "old-run", mountedRunKey: "chat:run-a:live:true", activeConversation: "chat", stored: { conversations: [{ id: "chat", problemIds: ["run-a"] }] }, renderResearchPicker() {},
    workbench: { updateRun(run, problem, reply) { updates.push({ run, reply }); } }, renderResearchAttention() {} });
  app.renderResearch();
  assert.equal(updates[0].run.answer, ""); assert.equal(updates[0].reply.evidenceBrief.sources.length, 1);
  app.researchDocumentRunID = "run-a"; app.mountedRunKey = "chat:run-a:document:true"; app.renderResearch();
  assert.equal(updates[1].run.answer, "Decoded answer"); assert.equal(updates[1].reply.evidenceReview.status, "unreviewed");
});

/*
 * Found on 2026-09-29: "Recorded model · Not recorded" beside a run the daemon had attributed to base3.8,
 * whose events a folder's reading had pushed out of the event window.
 */
test("who answered a run comes from the daemon's record of its turn when its events have left the window", async () => {
  const app = Object.create(WorkbenchApp.prototype), updates = [];
  const turn = { run_id: "run-k40", objective: "When was K-40 capped?", reply: "On 3 June 2019.", model: "base3.8:27b-mlx", provider: "onsite", outcome: "done" };
  Object.assign(app, { state: { execution: { run_id: "run-k40" }, event_page: { events: [] }, problem: { objective: "When was K-40 capped?" } },
    live: new Map(), root: { querySelector: () => ({}) }, researchDocument: null,
    gateway: { artifactUrl: (id) => `/a/${id}`, getResearchRun: async () => ({ chain: [], reasoning: { answer: "On 3 June 2019." } }), runTurn: async id => readRunTurn(turn, id) },
    workbench: { updateRun(run, problem, reply) { updates.push(reply); } }, mountedRunKey: "chat:run-k40:document:true", activeConversation: "chat", stored: { conversations: [{ id: "chat", problemIds: ["run-k40"] }] }, renderResearchPicker() {}, renderResearchAttention() {} });
  const render = app.renderResearch;
  app.renderResearch = () => {};
  await app.loadResearchRun();
  app.renderResearch = render;
  app.mountedRunKey = "chat:run-k40:document:true";
  app.renderResearch();
  assert.equal(updates.at(-1)?.model, "base3.8:27b-mlx");
  assert.equal(updates.at(-1)?.text, "On 3 June 2019.");
  assert.equal(updates.at(-1)?.outcome, "done");
});
