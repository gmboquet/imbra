import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * Whose approval mode stands a grant on a run.
 *
 * `applyApprovalMode` runs after every read of the workbench and asks the daemon to stop asking about
 * writes for the run that is going. It took the mode from the conversation on screen. So a
 * conversation left on "Approve each step" had a standing write grant put on its run the moment
 * somebody opened a different conversation set to "Bypass", with its own composer still saying
 * "Approve each step" — and with Bypass as the settings default, a run started from the command line,
 * which this page never sent, was granted too.
 *
 * The client cannot authorize itself; what it can do is carry a choice somebody made to the daemon.
 * Only the choice made for the conversation that sent the run is that.
 */

/** An event of the run `runID`, caused by the command `commandID`, the way the daemon now writes it. */
const runEvent = (runID, commandID, sequence = 1) => ({
  schema_version: "1.0.0",
  event_id: `event-${runID}-${sequence}`,
  stream_id: runID,
  sequence,
  event_type: "run.started",
  subject_id: runID,
  subject_revision: sequence,
  occurred_at: "2026-09-13T10:00:00Z",
  payload: {},
  artifacts: [],
  causation_id: commandID,
  correlation_id: null,
});

function appWith({ conversations, open, onScreenMode, defaultMode, runID, events }) {
  const sent = [];
  const state = {
    session: { authority: { writable_scopes: ["project:demo"] }, principal_id: "p", extensions: {} },
    program: { revision: 3 },
    execution: { status: "running", run_id: runID },
    event_page: { events },
    approvals: [],
  };
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    state,
    stood: new Set(),
    live: new Map(),
    stored: { conversations, projects: [] },
    activeConversation: open,
    approvalMode: onScreenMode,
    preferences: { load: () => ({ defaultModel: "cheap", defaultApprovalMode: defaultMode }) },
    gateway: {
      workspace: "",
      submitCommand: async (command) => { sent.push(command); return { state: "accepted", command_id: command.command_id }; },
      getWorkbench: async () => state,
    },
    render() {},
  });
  return { app, sent };
}

const conversation = (id, extra = {}) => ({
  id, title: id, participants: [], projectIds: [], updatedAt: "2026-09-13T10:00:00Z", unread: 0, waiting: 0, ...extra,
});

const grants = (sent) => sent.filter((c) => c.command_type === "approval.stand").map((c) => c.payload.run_id);

test("opening a Bypass conversation does not grant on another conversation's run", async () => {
  const { app, sent } = appWith({
    conversations: [
      conversation("a", { approvalMode: "bypass" }),
      // B never chose, so it follows the default, which is "Approve each step".
      conversation("b", { commandIds: ["command-b"] }),
    ],
    open: "a",
    onScreenMode: "bypass",
    defaultMode: "manual",
    runID: "run-b",
    events: [runEvent("run-b", "command-b")],
  });
  await app.applyApprovalMode();
  assert.deepEqual(grants(sent), [],
    "a write grant was stood on B's run because A, which did not send it, was open");
});

test("a run nobody here sent is never granted, whatever the default", async () => {
  const { app, sent } = appWith({
    conversations: [],
    open: null,
    onScreenMode: "bypass",
    defaultMode: "bypass",
    runID: "run-from-the-cli",
    // Caused by a command, just not one of this page's.
    events: [runEvent("run-from-the-cli", "command-from-the-cli")],
  });
  await app.applyApprovalMode();
  assert.deepEqual(grants(sent), [], "the page granted write on a run it never started");
});

test("the conversation that sent the run has its own mode carried, even when another is open", async () => {
  // The other half, so the fix cannot be "never grant": B chose Bypass and sent the run, A is open.
  const { app, sent } = appWith({
    conversations: [
      conversation("a", { approvalMode: "manual" }),
      conversation("b", { approvalMode: "bypass", commandIds: ["command-b"] }),
    ],
    open: "a",
    onScreenMode: "manual",
    defaultMode: "manual",
    runID: "run-b",
    events: [runEvent("run-b", "command-b")],
  });
  await app.applyApprovalMode();
  assert.deepEqual(grants(sent), ["run-b"], "B chose Bypass for its own run and was not carried");
});

test("a conversation that never chose follows the default for its own run", async () => {
  const { app, sent } = appWith({
    conversations: [conversation("c", { commandIds: ["command-c"] })],
    open: null,
    onScreenMode: "manual",
    defaultMode: "bypass",
    runID: "run-c",
    events: [runEvent("run-c", "command-c")],
  });
  await app.applyApprovalMode();
  assert.deepEqual(grants(sent), ["run-c"]);
});

test("a run bound earlier is still recognised once its events have rolled out of the window", async () => {
  const { app, sent } = appWith({
    conversations: [conversation("d", { approvalMode: "bypass", commandIds: ["command-d"], problemIds: ["run-d"] })],
    open: null,
    onScreenMode: "manual",
    defaultMode: "manual",
    runID: "run-d",
    events: [],
  });
  await app.applyApprovalMode();
  assert.deepEqual(grants(sent), ["run-d"]);
});

test("two conversations claiming one run is a corrupt binding, and nothing is granted on it", async () => {
  const { app, sent } = appWith({
    conversations: [
      conversation("e", { approvalMode: "bypass", problemIds: ["run-e"] }),
      conversation("f", { approvalMode: "bypass", problemIds: ["run-e"] }),
    ],
    open: "e",
    onScreenMode: "bypass",
    defaultMode: "bypass",
    runID: "run-e",
    events: [],
  });
  await app.applyApprovalMode();
  assert.deepEqual(grants(sent), []);
});

/* ------------------------------------------- a choice made before the conversation it belongs to */

function newChatScreen({ defaultMode = "manual" } = {}) {
  const root = { querySelector: () => null, dataset: {} };
  const gateway = { workspace: `approval-grant-${Math.random()}` };
  const app = new WorkbenchApp(root, gateway);
  Object.assign(app, {
    stood: new Set(),
    live: new Map(),
    stored: { conversations: [], projects: [] },
    activeConversation: null,
    unsavedPolicy: {},
    approvalMode: defaultMode,
    chosenModel: null,
    conversationFilter: {},
    pending: null,
    preferences: { load: () => ({ defaultModel: "cheap", defaultApprovalMode: defaultMode }) },
    roster: () => [],
    renderConversations() {},
    renderMessenger() {},
    announce() {},
  });
  return app;
}

test("an approval mode picked on the new conversation screen is kept by the conversation the message starts", async () => {
  /*
   * The picker says "It will apply to the next question asked in this conversation", and there was no
   * conversation to store it on: the first message created one with no mode, and opening it again
   * showed "Approve each step" for a run that had gone out under Bypass. Worse now that the grant reads
   * the mode from the conversation that sent the run — the choice would have been dropped silently.
   */
  const app = newChatScreen();
  app.rememberPolicy({ approvalMode: "bypass", model: "fast" });
  const id = app.noteSent("Survey the east bank");
  const saved = app.stored.conversations.find((c) => c.id === id);
  assert.equal(saved.approvalMode, "bypass");
  assert.equal(saved.model, "fast");

  // And it carries to the run that message starts.
  const sent = [];
  Object.assign(app, {
    stored: { ...app.stored, conversations: [{ ...saved, commandIds: ["command-first"] }] },
    state: {
      session: { authority: { writable_scopes: ["project:demo"] }, principal_id: "p", extensions: {} },
      program: { revision: 1 },
      execution: { status: "running", run_id: "run-first" },
      event_page: { events: [runEvent("run-first", "command-first")] },
      approvals: [],
    },
    gateway: { ...app.gateway, submitCommand: async (c) => { sent.push(c); return { state: "accepted" }; }, getWorkbench: async () => app.state },
    render() {},
  });
  await app.applyApprovalMode();
  assert.deepEqual(grants(sent), ["run-first"]);
});

test("a conversation started without picking anything follows the default, not a snapshot of it", () => {
  const app = newChatScreen({ defaultMode: "bypass" });
  const id = app.noteSent("Survey the east bank");
  const saved = app.stored.conversations.find((c) => c.id === id);
  assert.equal("approvalMode" in saved, false, "the default was written down as a choice nobody made");
  assert.equal("model" in saved, false);
});

test("a pick for a conversation that was never started is not carried into a different one", () => {
  const app = newChatScreen();
  app.rememberPolicy({ approvalMode: "bypass" });
  app.openConversation(null);
  const id = app.noteSent("Something else entirely");
  assert.equal("approvalMode" in app.stored.conversations.find((c) => c.id === id), false);
});

/* ------------------------------------------------------------- a default changed after a pick was made */

test("changing a Settings default does not replace a pick already made on the new chat screen", () => {
  /*
   * New chat → Bypass → Settings, default model "fast" → back to Chat: the composer said "Approve each
   * step", because changing a default re-resolved from the defaults alone — and the first message
   * stored the conversation with Bypass and went out under it, beneath a line that said otherwise.
   */
  const { FakeElement } = installFakeDOM();
  const app = newChatScreen();
  let preferences = { defaultModel: "cheap", defaultApprovalMode: "manual" };
  app.preferences = { load: () => preferences, save: (next) => { preferences = next; } };
  const root = new FakeElement("main");
  const model = new FakeElement("select");
  model.id = "default-model";
  const approval = new FakeElement("select");
  approval.id = "default-approval";
  root.append(model, approval);
  Object.assign(app, { root, showRoute() {} });
  app.bindChatDefaults();

  app.rememberPolicy({ approvalMode: "bypass" });
  app.approvalMode = "bypass";
  model.value = "fast";
  model.dispatch("change", { target: model });
  assert.equal(app.approvalMode, "bypass", "the pick on screen was replaced by the default");

  const id = app.noteSent("Survey the east bank");
  assert.equal(app.stored.conversations.find((c) => c.id === id).approvalMode, "bypass");
});

test("a stricter mode chosen while the run holds a write grant says the grant lasts until that run ends", () => {
  const conversationRun = runEvent("run-b", "command-b");
  const { app } = appWith({
    conversations: [conversation("b", { approvalMode: "bypass", commandIds: ["command-b"] })],
    open: "b",
    onScreenMode: "bypass",
    defaultMode: "manual",
    runID: "run-b",
    events: [conversationRun, { ...runEvent("run-b", "command-b", 2), event_type: "approval.standing" }],
  });
  assert.match(app.grantOutlivesChoice("manual"), /keeps the write permission it was given until it ends/);
  assert.match(app.grantOutlivesChoice("auto"), /cannot be taken back/);
  assert.equal(app.grantOutlivesChoice("bypass"), "", "a mode that grants anyway has nothing to take back");

  // No grant on the run, or a run another conversation sent: nothing to say.
  const quiet = appWith({
    conversations: [conversation("b", { commandIds: ["command-b"] }), conversation("c")],
    open: "c", onScreenMode: "manual", defaultMode: "manual", runID: "run-b",
    events: [conversationRun, { ...runEvent("run-b", "command-b", 2), event_type: "approval.standing" }],
  });
  assert.equal(quiet.app.grantOutlivesChoice("manual"), "");
});

function liveChat() {
  const changes = [];
  const { app, sent } = appWith({
    open: "a", onScreenMode: "manual", defaultMode: "manual",
    conversations: [conversation("a", { problemIds: ["problem-current"] }), conversation("b")],
    runID: "run-worker", events: [],
  });
  const extensions = app.state.session.extensions;
  extensions["imbra.app:execution_environments"] = {
    protocol: "imbra.execution/1", default_profile: "native", live_approval: true, automatic_host_approval: true,
    profiles: [{ id: "native", label: "Isolated", kind: "native", revision: "one", available: true, reason: "" }],
  };
  extensions["imbra.app:run_control"] = { run_id: "run-parent", kind: "comparison", pause: "paused" };
  extensions["imbra.app:execution_environment"] = { run_id: "run-parent", approval: "manual", profile: "native", kind: "native" };
  app.state.problem = { problem_id: "problem-current" };
  app.root = document.createElement("main");
  const button = document.createElement("button");
  button.id = "approval-pick";
  app.root.append(button);
  app.connected = true;
  app.announce = (message, error) => changes.push({ message, error });
  app.persistConversations = () => {};
  app.refresh = async () => {};
  app.gateway.submitCommand = async command => {
    sent.push(command);
    return { state: "applied", command_id: command.command_id, idempotency_key: command.idempotency_key };
  };
  return { app, sent, button, changes, extensions };
}

test("a restored chat controls the root of a paused comparison, even after changing defaults", async () => {
  const { app, sent, button, extensions } = liveChat();
  app.approvalMode = "auto";
  app.showApprovalMode();
  assert.equal(app.currentApprovalMode(), "manual");
  const previous = button.textContent;
  assert.equal(await app.changeApprovalMode("auto"), true);
  assert.equal(sent[0].command_type, "run.approval");
  assert.deepEqual(sent[0].payload, { run_id: "run-parent", approval: "auto" });
  assert.equal(app.currentApprovalMode(), "auto");
  assert.notEqual(button.textContent, previous);
  assert.equal(app.stored.conversations[0].approvalMode, "auto");
  assert.equal(await app.changeApprovalMode("auto", true), true);
  assert.deepEqual(sent[1].payload, { run_id: "run-parent", approval: "manual" });
  assert.equal("approvalMode" in app.stored.conversations[0], false);
  assert.equal(extensions["imbra.app:execution_environment"].approval, "manual");
  assert.equal(button.textContent, previous);
});

test("mismatched, unconfirmed and denied approvals do not change a chat's policy", async () => {
  const { app, button, changes } = liveChat();
  for (const response of [null, { state: "accepted" }, { state: "rejected" }, { command_id: "different" }, { idempotency_key: "different" }]) {
    app.gateway.submitCommand = async c => response && { state: "applied", command_id: c.command_id, ...response };
    assert.equal(await app.changeApprovalMode("auto"), false);
    assert.equal(changes.at(-1).error, true);
    assert.equal(button.disabled, false);
    assert.equal(app.approvalMode, "manual");
    assert.equal(app.currentApprovalMode(), "manual");
    assert.equal("approvalMode" in app.stored.conversations[0], false);
  }
});

test("shared chat, a disconnected live run and a runtime without live approvals cannot report a successful change", async () => {
  const { app, extensions, sent } = liveChat();
  app.durableChat = { enabled: () => true };
  assert.equal(await app.changeApprovalMode("auto"), false);
  app.durableChat = null;
  app.connected = false;
  assert.equal(await app.changeApprovalMode("auto"), false);
  app.connected = true;
  extensions["imbra.app:execution_environments"].live_approval = false;
  assert.equal(await app.changeApprovalMode("auto"), false);
  assert.equal(sent.length, 0);
  assert.equal("approvalMode" in app.stored.conversations[0], false);
});

test("unrelated, ambiguously owned or already finished runs receive no live changes", async () => {
  const { app, sent, extensions } = liveChat();
  app.stored.conversations[1].problemIds = ["run-parent"];
  assert.equal(app.approvalRunHere(), null);
  await app.changeApprovalMode("auto");
  app.activeConversation = "b";
  assert.equal(app.approvalRunHere(), null);
  app.stored.conversations[1].problemIds = [];
  await app.changeApprovalMode("manual");
  app.activeConversation = "a";
  app.live.set("ended", { event_type: "run.finished", subject_id: "run-parent", payload: {} });
  await app.changeApprovalMode("manual");
  extensions["imbra.app:run_control"] = null;
  app.stored.conversations[0].problemIds.push("run-worker");
  await app.changeApprovalMode("manual");
  assert.deepEqual(sent, []);
});

test("approval changes wait for confirmation and remain with the original chat after navigation", async () => {
  const { app, button } = liveChat();
  let confirm;
  app.gateway.submitCommand = c => new Promise(resolve => { confirm = () => resolve({ command_id: c.command_id, state: "applied" }); });
  const applied = app.changeApprovalMode("auto");
  assert.equal(button.disabled, true);
  assert.equal(await app.changeApprovalMode("manual"), false);
  assert.equal(app.approvalMode, "manual");
  app.activeConversation = "b";
  confirm();
  assert.equal(await applied, true);
  assert.equal(app.approvalMode, "manual");
  assert.equal(app.stored.conversations[0].approvalMode, "auto");
  assert.equal("approvalMode" in app.stored.conversations[1], false);
  assert.equal(button.disabled, false);
});
