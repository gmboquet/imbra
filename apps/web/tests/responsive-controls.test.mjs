import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
installFakeDOM();
const { WorkbenchApp } = await import("../dist/src/app.js");
const { readWorkers, renderWorkers } = await import("../dist/src/worker-view.js");
const app = fields => Object.assign(Object.create(WorkbenchApp.prototype), fields);

test("overlapping refreshes share a request and release the slot after failure", async () => {
  let resolve, reject, calls = 0;
  const work = app({ refreshing: null, refreshWorkbench: () => { calls++; return new Promise((yes, no) => { resolve = yes; reject = no; }); } });
  const a = work.refresh(true); const b = work.refresh(true);
  assert.equal(a, b); assert.equal(calls, 1);
  resolve(); await a;
  const failed = work.refresh(true); reject(new Error("offline"));
  await assert.rejects(failed, /offline/);
  assert.equal(work.refreshing, null);
});

test("a control acknowledgement never waits for a blocked workbench refresh", async () => {
  let command, refreshed = 0;
  const work = app({ connected: true, state: { session: { authority: { writable_scopes: ["workspace"] } }, program: { revision: 1 } },
    gateway: { submitCommand: async value => { command = value; } },
    refresh: () => { refreshed++; return new Promise(() => {}); } });
  await work.runCommand("run.stop", { run_id: "mine" }, "new-click");
  assert.equal(command.payload.run_id, "mine"); assert.equal(refreshed, 1);
});

test("a failed stop releases its button and never becomes an unscoped workspace stop", async () => {
  const calls = [], notices = [];
  const work = app({ stopRequested: null, liveRunHere: () => ({ runId: "mine" }), renderRunControls() {},
    runCommand: async (...args) => { calls.push(args); throw new Error("offline"); }, announce: text => notices.push(text) });
  await work.stopRun(); await work.stopRun();
  assert.equal(calls.length, 2); assert.deepEqual(calls[0][1], { run_id: "mine" });
  assert.equal(work.stopRequested, null); assert.match(notices[0], /offline/);
  work.liveRunHere = () => null; work.sending = true; work.sendingIn = "chat"; work.activeConversation = "chat";
  await work.stopRun(); assert.equal(calls.length, 2); assert.equal(work.stopOnAcceptance, true);
});

test("worker rows expose heterogeneous concurrent models and preserve failure states", () => {
  const raw = { run_id: "mine", workers: [
    { id: "a", persona: "reviewer", model: "GeoLens-VL", task: "Read chart", state: "running", activity: "look_at_image" },
    { id: "b", persona: "data", model: "standard-flash", task: "Check units", state: "failed", activity: "Missing units" },
  ] };
  assert.deepEqual(readWorkers(raw, "someone-else"), []);
  const view = renderWorkers(readWorkers(raw, "mine"), "mine", true);
  assert.equal(view.querySelector("details").open, true);
  assert.match(view.querySelector("summary").textContent, /2 workers · 2 models · 1 running/);
  assert.equal(view.querySelectorAll(".worker-state")[1].textContent, "Failed");
});


test("comparison workers identify the response they support and count paused peers", () => {
  installFakeDOM();
  const worker = { id: "one", persona: "reader", model: "small", task: "Check units", activity: "Reading" };
  const view = renderWorkers([
    { ...worker, state: "running", target_model: "alpha" },
    { ...worker, id: "two", state: "paused", target_model: "beta" },
  ], "comparison", true);
  assert.match(view.querySelector("summary").textContent, /1 running · 1 paused/);
  assert.deepEqual(view.querySelectorAll("small").map(el => el.textContent), ["alpha response · Reading", "beta response · Reading"]);
});

test("polling leaves hidden panels alone and refreshes each panel when selected", () => {
  const root = document.createElement("main");
  for (const id of ["session-name", "principal-name"]) { const node = document.createElement("span"); node.id = id; root.append(node); }
  const called = [];
  const work = app({ root, hasLoaded: true, state: { session: { extensions: {}, session_id: "s", principal_id: "p" } } });
  const methods = ["refreshTeamSkills", "renderProgram", "renderResult", "renderKnowledge", "showReaders", "showSavings", "showStoredFiles", "showModalities", "renderApprovals", "renderArtifacts", "refreshAddressable", "loadResearchRun", "renderResearch", "renderPlanBanner", "showRoute", "renderConversations", "renderMessenger", "renderAdmin"];
  for (const name of methods) work[name] = () => { called.push(name); };
  root.dataset.activeView = "messenger"; work.render();
  for (const name of ["renderAdmin", "showReaders", "showSavings", "renderArtifacts"]) assert.equal(called.includes(name), false);
  called.length = 0; root.dataset.activeView = "admin"; work.render();
  for (const name of ["renderAdmin", "showReaders", "showModalities"]) assert.ok(called.includes(name));
  called.length = 0; root.dataset.activeView = "knowledge"; work.render();
  for (const name of ["renderKnowledge", "showSavings", "showStoredFiles"]) assert.ok(called.includes(name));
});
