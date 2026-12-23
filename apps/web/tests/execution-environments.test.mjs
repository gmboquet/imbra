import assert from "node:assert/strict";
import test from "node:test";
import { executionRequest, readExecutionCatalog, requestFromForm } from "../dist/src/execution-environment.js";
import { decodePreferences, PreferenceStore } from "../dist/src/preferences.js";
import { WorkbenchApp } from "../dist/src/app.js";
import { executionCatalog, installExecutionFixture } from "./execution-fixture.mjs";
import { installFakeDOM } from "./dom-fixture.mjs";
import { projectInteraction } from "../dist/src/interaction-model.js";
import { postsFrom } from "../dist/src/space-model.js";
import { merge, readArchive } from "../dist/src/transcript-archive.js";

test("runtime default, Settings default and question override have distinct precedence", () => {
  const catalog = readExecutionCatalog(executionCatalog);
  assert.equal(executionRequest(catalog, "", null, "manual").profile, "native");
  assert.equal(executionRequest(catalog, "host", null, "auto").profile, "host");
  assert.equal(executionRequest(catalog, "host", "native", "bypass").profile, "native");
  assert.equal(executionRequest(catalog, "", null, "auto").approval, "auto");
  for (const bad of [null, { ...executionCatalog, protocol: "unknown" }, { ...executionCatalog, profiles: [...executionCatalog.profiles, executionCatalog.profiles[0]] }]) assert.equal(readExecutionCatalog(bad), null);
  assert.throws(() => executionRequest(null, "host", null, "auto"), /updated runtime/);
  assert.throws(() => executionRequest(catalog, "", "cloud", "auto"), /Configure a sandbox bridge/);
  assert.throws(() => executionRequest(catalog, "removed", null, "manual"), /no longer configured/);
});

test("saved default round trips; an in-flight selection remains an immutable snapshot", () => {
  const values = new Map(); const storage = { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) };
  const preferences = new PreferenceStore(storage);
  preferences.save({ ...preferences.load(), defaultExecutionProfile: "host" });
  assert.equal(preferences.load().defaultExecutionProfile, "host");
  assert.equal(decodePreferences({ defaultExecutionProfile: "../../escape" }).defaultExecutionProfile, "");
  const snapshot = executionRequest(executionCatalog, "host", "native", "auto");
  const form = new FormData(); form.set("execution_environment", JSON.stringify(snapshot));
  assert.throws(() => requestFromForm(JSON.stringify({ ...snapshot, revision: "stale" }), executionCatalog, "", "manual"), /changed/);
  assert.throws(() => requestFromForm(JSON.stringify({ ...snapshot, profile: "removed" }), executionCatalog, "", "manual"), /no longer configured/);
  assert.throws(() => requestFromForm(JSON.stringify({ ...snapshot, approval: ["auto"] }), executionCatalog, "", "manual"), /Invalid execution/);
  assert.deepEqual(requestFromForm(form.get("execution_environment"), executionCatalog, "host", "manual"), snapshot);
  assert.throws(() => requestFromForm(JSON.stringify({ ...snapshot, runner: "/bin/sh" }), executionCatalog, "", "auto"), /Invalid execution/);
});

test("actual question submission carries the frozen choice; direct submission uses the default", async () => {
  const app = Object.create(WorkbenchApp.prototype), sent = [];
  Object.assign(app, { parameters: { costLimit: 0 }, stored: { projects: [], conversations: [] },
    state: { session: { extensions: {}, authority: { writable_scopes: ["workspace:test"] } }, problem: null, program: { revision: 1 } },
    gateway: { workspace: "execution-test", submitProblem: async c => { sent.push(c); return { command_id: c.command_id, state: "accepted" }; } }, busy() {}, announce() {} });
  installExecutionFixture(app);
  app.approvalMode = "auto"; app.questionExecutionProfile = "host";
  const form = new FormData(); form.set("objective", "Calculate a result"); form.set("execution_environment", JSON.stringify(app.questionExecutionRequest()));
  app.questionExecutionProfile = "native";
  await app.submitProblem(form); assert.equal(sent[0].payload.execution_environment.profile, "host");
  form.delete("execution_environment"); await app.submitProblem(form); assert.equal(sent[1].payload.execution_environment.profile, "native");
  delete app.state.session.extensions["imbra.app:execution_environments"];
  await assert.rejects(app.submitProblem(form), /updated runtime/); assert.equal(sent.length, 2);
});

test("settings and question controls show unavailable choices without changing the saved default", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("main"), question = new FakeElement("select"), defaults = new FakeElement("select"), note = new FakeElement("p");
  question.id = "question-execution"; defaults.id = "default-execution"; note.id = "execution-note"; root.append(question, defaults, note);
  const app = Object.create(WorkbenchApp.prototype); Object.assign(app, { root, state: { session: { extensions: {} } } }); installExecutionFixture(app);
  app.showExecutionEnvironment(); assert.equal(question.value, ""); assert.equal(defaults.value, "");
  assert.equal(question.children.find(n => n.value === "cloud").disabled, true);
  app.questionExecutionProfile = "host"; app.showExecutionEnvironment(); assert.equal(question.value, "host"); assert.equal(defaults.value, ""); assert.match(note.textContent, /this computer/);
});

test("submitted environment remains in history after defaults change and the archive reloads", () => {
  const entry = projectInteraction({ event_id: "e1", event_type: "problem.submitted", subject_id: "run-one", stream_id: "stream", sequence: 1,
    occurred_at: "2026-10-20T00:00:00Z", payload: { objective: "A question", execution_environment: { label: "Native sandbox", profile: "native", revision: "native-1" } }, artifacts: [], extensions: {} });
  const posts = postsFrom([entry], () => ({ problemId: "run-one", parentProblemId: null }));
  const archive = merge({}, "chat", posts);
  const restored = readArchive({ getItem: () => JSON.stringify(archive) });
  assert.equal(restored.chat[0].executionLabel, "Native sandbox");
});
