import { installExecutionFixture } from "./execution-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { WorkbenchApp } = await import("../dist/src/app.js");
const { EMPTY } = await import("../dist/src/completion-view.js");
const { GatewayError } = await import("../dist/src/gateway.js");

/*
 * A message that does not get sent.
 *
 * Driven in the running app with the send forced to fail after six seconds: somebody sent "What changed
 * in the corpus this week?" and, while it said Sending…, started typing the next message. The refusal
 * put the first message back by assignment, so the draft typed since was simply gone. And the
 * conversation the first message had created stayed in the list, titled after words nobody had said
 * to anyone, over a transcript claiming it predated the app keeping its own copy.
 */

function composer({ conversations = [], open = null } = {}) {
  const root = new FakeElement("main");
  const form = new FakeElement("form");
  form.id = "messenger-composer";
  const input = new FakeElement("textarea");
  input.id = "messenger-input";
  input.maxLength = 4000;
  const hint = new FakeElement("p");
  hint.id = "messenger-hint";
  const box = new FakeElement("div");
  box.id = "completion-box";
  box.hidden = true;
  form.append(input, hint, box);
  root.append(form);
  // The fixture reads ids and classes; the Send button's attribute selector is beyond it, and the
  // handler already copes with the button not being there.
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => (selector.includes("[type=submit]") ? null : find(selector));

  let refuse;
  const said = [];
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root,
    experienceMode: "simple",
    completion: EMPTY,
    addressable: [],
    planPosts: [],
    parameters: { wallSeconds: 60, confidenceTarget: 0.5, requiresEvidence: false, costLimit: 0 },
    attachments: [],
    pendingImports: 0,
    sending: false,
    connected: true,
    startingNew: open === null,
    chosenModel: null,
    archive: {},
    conversationFilter: {},
    activeConversation: open,
    gateway: {
      workspace: `failed-send-${Math.random()}`,
      submitProblem: () => new Promise((_, reject) => { refuse = reject; }),
    },
    state: {
      session: { principal_id: "you", extensions: {}, authority: { writable_scopes: ["project:demo"] } },
      program: { revision: 1 },
      problem: null,
    },
    stored: { conversations, projects: [] },
    roster: () => [],
    showRoute() {},
    announce(text, alert) { said.push({ text, alert }); },
    busy() {},
    renderAttachments() {},
    renderConversations() {},
    renderMessenger() {},
  });
  installExecutionFixture(app);
  app.bindComposer();
  const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); };
  return {
    app, input, said, settle,
    send: () => form.dispatch("submit", { preventDefault() {} }),
    refuse: (error) => refuse(error),
  };
}

test("a draft typed while the last message was sending survives that message failing", async () => {
  const { app, input, send, refuse, settle, said } = composer();
  input.value = "What changed in the corpus this week?";
  send();
  assert.equal(app.sending, true, "the message was never sent, so this test proves nothing");
  // The box is live while sending, and the next thought goes into it.
  input.value = "Also list the five newest claims";
  refuse(new GatewayError("The workbench is unavailable.", { status: 503 }));
  await settle();

  assert.match(input.value, /Also list the five newest claims/, "the newer draft was replaced by the failed message");
  assert.match(input.value, /What changed in the corpus this week\?/, "the failed message was not put back");
  assert.match(said.at(-1).text, /above what you typed since/);
});

test("with nothing typed since, the failed message is simply back in the box", async () => {
  const { input, send, refuse, settle, said } = composer();
  input.value = "What changed in the corpus this week?";
  send();
  refuse(new GatewayError("The workbench is unavailable.", { status: 503 }));
  await settle();
  assert.equal(input.value, "What changed in the corpus this week?");
  assert.match(said.at(-1).text, /Your draft is back in the box/);
});

test("a refused first message leaves no conversation behind", async () => {
  const { app, input, send, refuse, settle } = composer();
  input.value = "What changed in the corpus this week?";
  send();
  assert.equal(app.stored.conversations.length, 1, "sending did not create the conversation, so nothing is tested");
  refuse(new GatewayError("The workbench is unavailable.", { status: 503 }));
  await settle();
  assert.deepEqual(app.stored.conversations, [], "a conversation titled after an unsent message stayed in the list");
  assert.equal(app.activeConversation, null);
  assert.equal(app.startingNew, true, "the screen did not go back to a new conversation");
});

test("a refused follow-up gives an existing conversation back its place and its record", async () => {
  const earlier = {
    id: "c-1", title: "Corpus", participants: [], projectIds: [], unread: 0, waiting: 0,
    updatedAt: "2026-09-01T00:00:00.000Z", commandIds: ["command-accepted"], problemIds: ["run-1"],
  };
  const { app, input, send, refuse, settle } = composer({ conversations: [earlier], open: "c-1" });
  input.value = "And last week?";
  send();
  const during = app.stored.conversations[0];
  assert.equal(during.commandIds.length, 2, "the follow-up never recorded its command, so nothing is tested");
  refuse(new GatewayError("Refused.", { status: 422 }));
  await settle();
  const after = app.stored.conversations[0];
  assert.deepEqual(after.commandIds, ["command-accepted"], "the refused command stayed on the conversation");
  assert.equal(after.updatedAt, earlier.updatedAt, "the conversation kept the place a refused message gave it");
  assert.deepEqual(after.problemIds, ["run-1"]);
  assert.equal(app.activeConversation, "c-1");
});

test("when nobody answered at all, the conversation stays for the run that may yet start", async () => {
  // No reply is not a refusal. The request may have landed, and a run that starts from it needs the
  // command id on a conversation to bind to.
  const { app, input, send, refuse, settle } = composer();
  input.value = "What changed in the corpus this week?";
  send();
  refuse(new GatewayError("The workbench could not be reached.", { status: 0 }));
  await settle();
  assert.equal(app.stored.conversations.length, 1);
  assert.equal(app.stored.conversations[0].commandIds.length, 1);
});

test("a refused first message still carries what was picked for it when it is sent again", async () => {
  // Picked on the new-conversation screen, stored on the conversation the message created, and that
  // conversation removed with the refusal: without handing the picks back, the retry lost them.
  const { app, input, send, refuse, settle } = composer();
  app.rememberPolicy({ approvalMode: "bypass" });
  input.value = "What changed in the corpus this week?";
  send();
  refuse(new GatewayError("The workbench is unavailable.", { status: 503 }));
  await settle();
  assert.deepEqual(app.stored.conversations, []);

  send();
  assert.equal(app.stored.conversations.length, 1, "the retry did not create its conversation");
  assert.equal(app.stored.conversations[0].approvalMode, "bypass", "the retry lost the approval mode picked for it");
});

test("offline send keeps the exact draft and reports disconnection before checking profiles", () => {
  const { app, input, send, said } = composer();
  app.connected = false;
  delete app.state.session.extensions["imbra.app:execution_environments"];
  input.value = "  Preserve my draft.\n";
  send();
  assert.equal(input.value, "  Preserve my draft.\n");
  assert.equal(app.sending, false);
  assert.match(said.at(-1).text, /Not connected/);
});

test("a redraw preserves the read-only composer and its explanation", () => {
  const { app, input } = composer();
  const submit = new FakeElement("button");
  submit.type = "submit";
  submit.disabled = true;
  input.readOnly = true;
  input.placeholder = "Sample research";
  app.root.querySelector("#messenger-composer").append(submit);
  app.liveRunHere = () => null;
  app.renderRunControls();
  assert.equal(submit.disabled, true);
  assert.equal(input.placeholder, "Sample research");
});

test("a rejected first submission keeps its working directory, environment and approvals for retry", async () => {
  const { app, input, send, refuse, settle } = composer();
  app.state.session.extensions["imbra.app:execution_environments"].working_directory = true;
  app.unsavedPolicy = { workingFolder: "/tmp/project", executionProfile: "host", approvalMode: "manual" };
  app.questionExecutionProfile = "host";
  const first = app.questionExecutionRequest();
  input.value = "Check the project";
  send();
  assert.equal(app.stored.conversations.length, 1);
  refuse(new GatewayError("Refused.", { status: 422 }));
  await settle();
  assert.equal(app.activeConversation, null);
  app.restoreExecutionEnvironment();
  assert.deepEqual(app.questionExecutionRequest(), first);
  assert.deepEqual(app.unsavedPolicy, { workingFolder: "/tmp/project", executionProfile: "host", approvalMode: "manual" });
});

test("a named recipient cannot drop a local-only routing constraint", async () => {
  const {app, input, send, settle} = composer();
  const { candidatesFrom } = await import("../dist/src/completion.js");
  app.addressable = candidatesFrom({ agents: [], localModels: [{ name:"local-test",sizeBytes:1024 }],remoteModels:[] });
  app.chosenModel = "local-only";
  let routed;
  app.gateway.submitProblem = async command => { routed = command.payload; throw new GatewayError("refused", {status:403}); };
  input.value = "@local-test Review the result";
  send();
  await settle();
  assert.equal(routed.model,"local-test");
  assert.equal(routed.must_stay_local,true);
});

test("a delayed folder read never follows a switch to another chat", async () => {
  const {app,input,send,settle} = composer();
  const waiting = Promise.withResolvers();
  app.root.dataset.localFolder = "true";
  app.localFolders = new Map([[null,{}]]);
  app.folderContext = () => waiting.promise;
  input.value = "describe a file";
  send();
  assert.equal(app.sending,false);
  app.activeConversation = "another-chat";
  waiting.resolve("synthetic excerpt");
  await settle();
  assert.equal(app.sending,false);
  assert.equal(input.value,"describe a file");
});
