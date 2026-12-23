import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { WorkbenchApp } from "../dist/src/app.js";
import { readResearchRun, researchRunFromCalls } from "../dist/src/research-run.js";
import { researchRunIDs, selectedResearchRun } from "../dist/src/research-context.js";

const conversation = (id, problemIds) => ({ id, title: id, problemIds });
const words = node => [node.textContent ?? "", ...(node.children ?? []).map(words)].join(" ");
let fixtureID = 0;
function appFixture() {
  const { FakeElement } = installFakeDOM();
  Object.defineProperty(FakeElement.prototype, "options", { get() { return this.children.filter(child => child.tagName === "option"); }, configurable: true });
  globalThis.window = { localStorage: globalThis.localStorage, addEventListener() {}, removeEventListener() {} };
  const root = document.createElement("div"), host = document.createElement("div");
  host.id = "research-workbench"; root.append(host);
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, activeConversation: "chat-a", stored: { conversations: [conversation("chat-a", ["run-a", "run-a2"]), conversation("chat-b", ["run-b"])] },
    archive: { "chat-a": [{ eventType: "problem.submitted", subjectId: "run-a2", summary: "The selected chat's actual question" }] },
    state: { execution: { run_id: "run-b" }, problem: { problem_id: "problem-b", objective: "Unrelated global question" },
      event_page: { events: [] }, session: { authority: { principals: [] }, extensions: {} }, approvals: [] },
    gateway: { workspace: `context-test-${++fixtureID}`, artifactUrl: id => `/artifact/${id}` },
    live: new Map(), addressable: [], workbench: null, mountedRunKey: "", researchSelection: null,
    researchDocument: null, researchDocumentRunID: null, researchAskedRunID: null,
    researchLoadState: null, researchLoadRevision: 0, announce() {},
  });
  return { app, root, host };
}

test("Research selects only the open chat's questions; empty chats never inherit the latest workspace run", () => {
  const own = conversation("a", ["run-a", "problem-a", "run-a2"]);
  assert.deepEqual(researchRunIDs(own, "run-b", "problem-b"), ["run-a", "run-a2"]);
  assert.equal(selectedResearchRun(researchRunIDs(own, "run-b", "problem-b"), "run-b"), "run-a2");
  assert.equal(selectedResearchRun([], "run-b"), "");
  assert.deepEqual(researchRunIDs(conversation("legacy", ["problem-a"]), "run-a", "problem-a"), ["run-a"]);
});

test("the real Research view shows chat/question selectors and excludes another chat's objective", () => {
  const { app, host } = appFixture();
  app.gateway.getCase = () => assert.fail("The latest workspace case must not be read for a historical chat");
  app.renderResearch();
  assert.equal(app.researchRun.runID, "run-a2");
  assert.match(words(host), /The selected chat's actual question/);
  assert.doesNotMatch(words(host), /Unrelated global question/);
  assert.equal(host.querySelector(".research-chat-select").value, "chat-a");
  assert.equal(host.querySelector(".research-question-select").value, "run-a2");
  assert.equal(host.querySelector(".research-question-select").disabled, false);
  assert.match(words(host.querySelector(".rw-overview")), /The selected chat's actual question/);
  assert.doesNotMatch(words(host.querySelector(".rw-overview")), /Nothing has run yet/);
  app.workbench.destroy();
});

test("an A–B–A switch rejects an older in-flight response even when its run is selected again", async () => {
  const { app } = appFixture(), pending = [];
  app.renderResearch = () => {}; app.renderResearchPicker = () => {};
  app.gateway.getResearchRun = id => new Promise(resolve => pending.push({ id, resolve }));
  app.gateway.runTurn = async () => ({ objective: "Requested question", model: null, reply: null });
  const first = app.loadResearchRun();
  app.activeConversation = "chat-b"; const middle = app.loadResearchRun();
  app.activeConversation = "chat-a"; const latest = app.loadResearchRun();
  const current = { chain: [], reasoning: { answer: "Newest A record" } };
  pending[2].resolve(current); await latest;
  pending[0].resolve({ chain: [], reasoning: { answer: "Stale A record" } }); await first;
  pending[1].resolve({ chain: [] }); await middle;
  assert.equal(app.researchDocument, current); assert.equal(app.researchDocumentRunID, "run-a2");
});

test("chat and question controls select the exact run and Open chat returns to that conversation", () => {
  const { app, host } = appFixture();
  const requested = [], views = [];
  app.loadResearchRun = async () => { requested.push(app.researchContext().runID); };
  app.openConversation = id => { app.activeConversation = id; };
  app.showView = name => views.push(name);
  app.renderResearch();
  const question = host.querySelector(".research-question-select"); question.value = "run-a"; question.dispatch("change");
  assert.equal(app.researchRun.runID, "run-a");
  const chat = host.querySelector(".research-chat-select"); chat.value = "chat-b"; chat.dispatch("change");
  assert.equal(app.researchRun.runID, "run-b");
  host.querySelectorAll("button").find(node => node.textContent === "Open chat").dispatch("click");
  assert.deepEqual(requested, ["run-a", "run-b"]); assert.deepEqual(views, ["messenger"]);
  app.workbench.destroy();
});

test("switching to an empty chat clears the old result and keeps the controls usable", () => {
  const { app, host } = appFixture(); app.renderResearch();
  app.activeConversation = null; app.renderResearch();
  assert.equal(app.researchRun, null);
  assert.doesNotMatch(words(host), /The selected chat's actual question|Unrelated global question/);
  assert.equal(host.querySelector(".research-question-select").disabled, true);
  assert.match(words(host), /No run loaded/);
  app.workbench.destroy();
});

test("an unthreaded current run opens in Research until the user starts a new chat", async () => {
  const { app, host } = appFixture();
  app.activeConversation = null;
  app.stored.conversations = [];
  app.state.problem.objective = "Verify the corrected chart";
  app.gateway.getResearchRun = async run => { assert.equal(run, "run-b"); return { run_id: run, chain: [] }; };
  app.gateway.runTurn = async () => ({ objective: app.state.problem.objective, reply: "Chart verified", model: null });
  app.renderResearch();
  await app.loadResearchRun();
  assert.equal(app.researchRun.runID, "run-b");
  assert.match(words(host.querySelector(".research-chat-select")), /Workspace/);
  assert.match(words(host.querySelector(".research-question-select")), /Verify the corrected chart/);
  app.startingNew = true;
  app.renderResearch();
  assert.equal(app.researchRun, null);
  assert.doesNotMatch(words(host), /Verify the corrected chart|Chart verified/);
  app.workbench.destroy();
});

test("failed record reads expose Retry, retain the recorded question even without model identity, and can recover", async () => {
  const { app, host } = appFixture(); let attempts = 0;
  app.gateway.getResearchRun = async () => { if (++attempts === 1) throw new Error("offline"); return { chain: [] }; };
  app.gateway.runTurn = async () => ({ objective: "Recovered question", reply: "Saved answer", model: null });
  app.renderResearch(); await app.loadResearchRun();
  assert.equal(app.researchLoadState.status, "failed");
  assert.equal(host.querySelector(".research-retry").hidden, false);
  assert.match(words(host), /Recovered question|Saved answer/);
  app.researchAskedRunID = null; await app.loadResearchRun();
  assert.equal(attempts, 2); assert.equal(app.researchLoadState.status, "loaded");
  assert.equal(host.querySelector(".research-retry").hidden, true);
  app.workbench.destroy();
});

test("live calls extend a loaded document without erasing decoded metadata or complete results", () => {
  const raw = { chain: [{ call_id: "one", tool: "read", sequence: 1, result: "complete" }], reasoning: { answer: "Recorded answer" } };
  const live = researchRunFromCalls([
    { callID: "one", sequence: 1, tool: "read", args: {}, result: undefined, ok: true },
    { callID: "two", sequence: 2, tool: "calculate", args: {}, result: 42, ok: true },
  ]).calls;
  const run = readResearchRun(raw, "run-a", live);
  assert.equal(run.answer, "Recorded answer"); assert.equal(run.calls.length, 2);
  assert.equal(run.byCallID.get("one").result, "complete"); assert.equal(run.byCallID.get("two").result, 42);
});
