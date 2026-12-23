import { installExecutionFixture } from "./execution-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { WorkbenchApp } = await import("../dist/src/app.js");
const { decodeKnowledgeScope, knowledgeFor, resolvePolicy, CHEAPEST } = await import("../dist/src/chat-policy.js");

/*
 * What a conversation's messages may draw on besides themselves, chosen under the composer: all the
 * knowledge the workspace can reach (the default), or none of it. The daemon does the drawing; the
 * client carries the choice, per conversation, and sends it only when it narrows anything.
 */

test("everything unless a conversation said otherwise, and only a narrowing is sent", () => {
  assert.equal(decodeKnowledgeScope(undefined), "all");
  assert.equal(decodeKnowledgeScope("none"), "none");
  assert.equal(decodeKnowledgeScope("some-store"), "all", "a corrupted record opens on the default rather than failing");
  assert.deepEqual(knowledgeFor("all"), {});
  assert.deepEqual(knowledgeFor("none"), { knowledge_scope: "none" });
  const defaults = { model: CHEAPEST, approval: "manual" };
  assert.equal(resolvePolicy(null, defaults).knowledge, "all");
  assert.equal(resolvePolicy({ knowledge: "none" }, defaults).knowledge, "none");
});

/** Press one entry of an open list. The fake DOM has no `closest`, so the entry answers for itself. */
function press(list, scope) {
  const option = list.querySelectorAll(".route-option").find((each) => each.dataset.knowledge === scope);
  option.closest = () => option;
  list.dispatch("click", { target: option });
}

function composer(conversation = null) {
  // The fake document has no listeners of its own; closing on a press elsewhere is not what is checked here.
  document.addEventListener = () => {};
  const root = document.createElement("main");
  const form = document.createElement("form");
  form.id = "messenger-composer";
  const input = document.createElement("textarea");
  input.id = "messenger-input";
  const pick = document.createElement("button");
  pick.id = "knowledge-pick";
  const list = document.createElement("ul");
  list.id = "knowledge-options";
  list.hidden = true;
  form.append(input, pick, list);
  root.append(form);
  const said = [];
  let persisted = 0;
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, knowledgeScope: "all", activeConversation: conversation?.id ?? null,
    stored: { conversations: conversation ? [conversation] : [] }, unsavedPolicy: {},
    announce: (text) => said.push(text), persistConversations: () => { persisted += 1; },
  });
  app.bindKnowledgePicker();
  app.showKnowledgeScope();
  return { app, pick, list, said, persisted: () => persisted };
}

test("the list offers everything or nothing, and a pick is the conversation's own", () => {
  const { app, pick, list, said, persisted } = composer({ id: "chat-1", title: "Weir", updatedAt: "2026-09-29T00:00:00Z", waiting: 0, unread: 0 });
  assert.equal(pick.textContent, "All knowledge");
  pick.dispatch("click");
  assert.equal(list.hidden, false);
  assert.deepEqual(list.querySelectorAll(".route-option-name").map((name) => name.textContent), ["All knowledge", "Knowledge off"]);
  assert.equal(list.querySelectorAll(".route-option").find((option) => option.focused)?.dataset.knowledge, "all", "the current choice takes focus");

  press(list, "none");
  assert.equal(list.hidden, true);
  assert.equal(app.knowledgeScope, "none");
  assert.equal(pick.textContent, "Knowledge off");
  assert.match(pick.title, /Nothing is added from any knowledge store/);
  assert.equal(app.stored.conversations[0].knowledge, "none", "stored on the conversation");
  assert.equal(persisted(), 1);
  assert.match(said.at(-1), /^Knowledge off\. Only this conversation and what you attach/);
});

test("picked before the first message, it waits for the conversation that message creates", () => {
  const { app, pick, list } = composer();
  pick.dispatch("click");
  press(list, "none");
  assert.deepEqual(app.unsavedPolicy, { knowledge: "none" });
});

test("the send carries knowledge_scope only when the conversation turned knowledge off", async () => {
  const sent = [];
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    parameters: { costLimit: 0 }, stored: { projects: [], conversations: [] },
    state: { session: { authority: { writable_scopes: ["workspace:test"] } }, problem: { problem_id: "problem-1" }, program: { revision: 1 } },
    gateway: { workspace: "knowledge-test", submitProblem: async (command) => { sent.push(command); return { command_id: command.command_id, state: "accepted" }; } },
    busy() {}, announce() {}, persistConversations() {},
  });
  installExecutionFixture(app);
  const everything = new FormData(); everything.set("objective", "When was the K-12 weir rebuilt?"); everything.set("wall_seconds", "60");
  await app.submitProblem(everything);
  const narrowed = new FormData(); narrowed.set("objective", "When was the K-12 weir rebuilt?"); narrowed.set("wall_seconds", "60");
  narrowed.set("knowledge_scope", "none");
  await app.submitProblem(narrowed);
  assert.equal("knowledge_scope" in sent[0].payload, false, "everything is the daemon's default and is not spelled out");
  assert.equal(sent[1].payload.knowledge_scope, "none");
});
