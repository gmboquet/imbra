import { installExecutionFixture } from "./execution-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { CARRIED_FILES, conversationFiles, filesForMessage } from "../dist/src/conversation-files.js";

/*
 * Every file attached to a message goes with it.
 *
 * The cap on what a conversation carries into follow-up questions was applied to the message as well:
 * forty files dropped showed forty ready chips, thirty-two paths went out, and `well-01` to `well-08`
 * were left behind under a status that said "Sent."
 */

const wells = (n, from = 1) => Array.from({ length: n }, (_, i) => `/data/well-${String(from + i).padStart(2, "0")}.las`);

test("a message sends every file attached to it, however many", () => {
  const forty = wells(40);
  const files = filesForMessage([], forty);
  assert.deepEqual(files.send, forty, "the earliest attachments were dropped from the message");
  assert.equal(files.remember.length, CARRIED_FILES);
  assert.deepEqual(files.remember, forty.slice(-CARRIED_FILES), "follow-ups carry the newest");
  assert.deepEqual(files.forgotten, wells(8), "and what they no longer carry is named");
});

test("earlier files fill the room this message leaves, and nothing is silently lost", () => {
  const earlier = wells(30);
  const files = filesForMessage(earlier, wells(5, 31));
  assert.equal(files.send.length, CARRIED_FILES);
  assert.deepEqual(files.send.slice(-5), wells(5, 31));
  assert.deepEqual(files.forgotten, wells(3), "the oldest earlier files are the ones that stop being carried");
  // A file attached again is this message's, not an earlier one taking room twice.
  const again = filesForMessage(["/data/a.las", "/data/b.las"], ["/data/a.las"]);
  assert.deepEqual(again.send, ["/data/b.las", "/data/a.las"]);
  assert.deepEqual(again.forgotten, []);
  // Under the cap, nothing is forgotten and nothing changes from what the chat already carried.
  assert.deepEqual(filesForMessage(["/x"], ["/y"]), { send: ["/x", "/y"], remember: ["/x", "/y"], forgotten: [] });
  assert.deepEqual(conversationFiles(wells(40)).length, CARRIED_FILES);
});

test("in the composer, forty ready files all go with the message, and the chat says which it stops carrying", async () => {
  const { installFakeDOM } = await import("./dom-fixture.mjs");
  const { FakeElement } = installFakeDOM();
  const { WorkbenchApp } = await import("../dist/src/app.js");
  const { EMPTY } = await import("../dist/src/completion-view.js");
  const root = new FakeElement("main");
  const form = new FakeElement("form");
  form.id = "messenger-composer";
  const input = new FakeElement("textarea");
  input.id = "messenger-input";
  input.maxLength = 4000;
  form.append(input);
  root.append(form);
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => (selector.includes("[type=submit]") ? null : find(selector));
  const sent = [];
  const said = [];
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, experienceMode: "simple", completion: EMPTY, addressable: [], planPosts: [],
    parameters: { wallSeconds: 60, confidenceTarget: 0.5, requiresEvidence: false, costLimit: 0 },
    attachments: wells(40).map((path) => ({ path, name: path.split("/").pop(), state: "ready" })),
    pendingImports: 0, sending: false, connected: true, startingNew: true, chosenModel: null,
    archive: {}, conversationFilter: {}, activeConversation: null, unsavedPolicy: {},
    gateway: {
      workspace: `carried-${Math.random()}`,
      submitProblem: async (command) => { sent.push(command); return { command_id: command.command_id, state: "accepted" }; },
    },
    state: {
      session: { principal_id: "you", extensions: {}, authority: { writable_scopes: ["project:demo"] } },
      program: { revision: 1 }, problem: null,
    },
    stored: { conversations: [], projects: [] },
    roster: () => [], showRoute() {}, busy() {},
    announce(text) { said.push(text); },
    renderAttachments() {}, renderConversations() {}, renderMessenger() {},
    awaitAnswer: async () => {}, refresh: async () => {},
  });
  installExecutionFixture(app);
  app.questionExecutionProfile = "host";
  app.bindComposer();
  input.value = "Summarise these logs";
  form.dispatch("submit", { preventDefault() {} });
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
  assert.equal(sent.length, 1, "nothing was sent, so this test proves nothing");
  assert.deepEqual(sent[0].payload.attachments, wells(40), "the earliest attachments were left out of the message");
  assert.equal(app.stored.conversations[0].attachmentPaths.length, CARRIED_FILES);
  assert.equal(sent[0].payload.execution_environment.profile, "host");
  assert.equal(app.questionExecutionProfile, null, "accepted question resets its override");
  assert.ok(said.some((line) => /8 earlier files no longer go with them: well-01\.las/.test(line)), `nothing said which files stop being carried: ${JSON.stringify(said)}`);
});
