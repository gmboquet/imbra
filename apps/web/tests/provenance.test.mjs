import { installExecutionFixture } from "./execution-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { WorkbenchApp } from "../dist/src/app.js";

/*
 * What the app tells the daemon about where a message and a verdict came from.
 *
 * The daemon learns how the person writes from their messages and counts their verdicts apart from
 * scripted ones, and it can do neither from the platform payload alone: the app wraps a message in its
 * own tool contract, and a verdict posted to the API looks like a button press. Both facts are this
 * client's, so they travel in its namespaced extensions.
 */

/** An app with only what sending needs, and a gateway that keeps what it is sent. */
function appSending() {
  const app = Object.create(WorkbenchApp.prototype), sent = [];
  Object.assign(app, {
    parameters: { costLimit: 0 },
    stored: { projects: [], conversations: [] },
    state: {
      session: { authority: { writable_scopes: ["workspace:test"] } },
      problem: { problem_id: "problem-1", acceptance: {} },
      program: { revision: 1 },
    },
    gateway: {
      workspace: "provenance-test",
      submitProblem: async (c) => { sent.push(c); return { command_id: c.command_id, state: "accepted" }; },
      submitCommand: async (c) => { sent.push(c); return { command_id: c.command_id, state: "applied" }; },
      getWorkbench: async () => app.state,
    },
    busy() {}, announce() {}, render() {}, persistConversations() {},
    projectViewNow: () => ({ projects: [], activeProjectId: null }),
  });
  installExecutionFixture(app);
  return { app, sent };
}

test("a message says which words the person typed, and a request the app composed says none", async () => {
  const { app, sent } = appSending();
  const form = new FormData();
  form.set("objective", "Summarise the report in a table");
  form.set("wall_seconds", "0");
  await app.submitProblem(form);
  assert.equal(sent[0].extensions["imbra.app:typed_text"], "Summarise the report in a table");
  assert.equal(sent[0].extensions["imbra.app:surface"], "web", "the extension it already carried is kept");

  await app.submitDirectly("Map the faults\n\n[ask:9f8e7d]", 60);
  assert.equal(sent[1].payload.objective, "Map the faults\n\n[ask:9f8e7d]");
  assert.equal("imbra.app:typed_text" in sent[1].extensions, false, "the project panel's request was typed by nobody");
});

test("a verdict names the control it was pressed in, beside the payload the daemon has always read", async () => {
  const { app, sent } = appSending();
  await app.sendVerdict("run-1", false, "reply_row");
  await app.sendVerdict("run-2", true, "research_journey");
  assert.deepEqual(
    sent.map((c) => [c.command_type, c.payload, c.extensions["imbra.app:verdict_origin"], c.extensions["imbra.app:surface"]]),
    [
      ["feedback.verdict", { run_id: "run-1", delivered: false }, "reply_row", "web"],
      ["feedback.verdict", { run_id: "run-2", delivered: true }, "research_journey", "web"],
    ],
  );
});

test("direct project work uses explicit default execution, model and cost limits", async () => {
  const { app, sent } = appSending();
  app.preferences.load = () => ({ defaultModel: "local-only", defaultApprovalMode: "manual", defaultExecutionProfile: "native" });
  app.parameters.costLimit = 2;
  app.approvalMode = "auto";
  app.questionExecutionProfile = "host";
  assert.equal((await app.submitDirectly("Review project", 30)).ok, true);
  const { payload } = sent[0];
  assert.equal(payload.must_stay_local, true);
  assert.equal(payload.route, undefined);
  assert.equal(payload.cost_limit, 2);
  assert.deepEqual(payload.execution_environment, {
    profile: "native", protocol: "imbra.execution/1", revision: "native-1", approval: "manual",
  });
});

test("a background project retry keeps its owning chat's execution, sources and routing", async () => {
  const { app, sent } = appSending();
  app.activeConversation = "other";
  app.state.session.extensions["imbra.app:execution_environments"].working_directory = true;
  app.stored.conversations = [
    { id: "owner", executionProfile: "host", workingFolder: "/tmp/work", approvalMode: "manual", model: "local-only", knowledge: "none" },
    { id: "other", executionProfile: "native", approvalMode: "auto", model: "fast" },
  ];
  assert.equal((await app.submitDirectly("Retry", 0, "owner")).ok, true);
  const { payload } = sent[0];
  assert.equal(payload.must_stay_local, true);
  assert.equal(payload.knowledge_scope, "none");
  assert.deepEqual(payload.execution_environment, {
    profile: "host", protocol: "imbra.execution/1", revision: "host-1", approval: "manual", working_directory: "/tmp/work",
  });
  assert.deepEqual(app.stored.conversations[0].commandIds, [sent[0].command_id]);
  assert.equal(app.stored.conversations[1].commandIds, undefined);
  assert.equal((await app.submitDirectly("Retry", 0, "deleted")).ok, false);
  app.stored.conversations[0].executionProfile = "native";
  assert.equal((await app.submitDirectly("Retry", 0, "owner")).ok, false);
  assert.equal(sent.length, 1);
});

test("a correction uses the pinned connection and rejects a changed connection or missing confirmation", async () => {
  const { app, sent } = appSending();
  app.stored.conversations = [{ id: "owner", model: "connection/on-device/4" }];
  app.connectionCatalog = { connections: [{
    connection_id: "on-device", revision: 4, enabled: true, category: "model",
    capabilities: { input_modalities: ["text"], output_modalities: ["text"] },
  }] };
  assert.equal((await app.submitDirectly("Retry", 0, "owner")).ok, true);
  assert.equal(sent[0].payload.model_connection_id, "on-device");
  assert.equal(sent[0].payload.model_connection_revision, 4);
  assert.equal(sent[0].payload.model, undefined);
  app.connectionCatalog.connections[0].revision = 5;
  assert.equal((await app.submitDirectly("Retry", 0, "owner")).ok, false);
  assert.equal(sent.length, 1);
  app.gateway.submitProblem = async command => ({ command_id: command.command_id, state: "rejected" });
  assert.equal((await app.submitDirectly("Project", 0)).ok, false);
});
