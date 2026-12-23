import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WorkbenchApp } from "../dist/src/app.js";
import { mountDurableChat } from "../dist/src/durable-chat-view.js";
import { EMPTY } from "../dist/src/completion-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";
import { syntheticChatTransport } from "./durable-chat-fixture.mjs";
const fixture = name => JSON.parse(readFileSync(new URL(`../../../contracts/upstream/imbra/v1/fixtures/workspace/${name}.json`, import.meta.url)));
const fixtures = { chat: fixture("chat"), execution: fixture("chat-execution"), replies: fixture("chat-replies") };
const policy = { principal: "alice", account: { account: "qa" }, can_manage: true, can_dispatch: true, extensions: { "imbra.workspace:capabilities": ["durable-chat-execution-v1"] } };
const tick = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const text = node => [node.textContent, ...node.children.map(text)].join(" ");
function setup() {
  const { FakeElement } = installFakeDOM();
  // Extend the test DOM only for the real button selector used by the production view.
  const originalQuery = FakeElement.prototype.querySelector;
  FakeElement.prototype.querySelector = function(selector) {
    if (selector === 'button[type="submit"]') return this.querySelectorAll("button").find(n => n.type === "submit") ?? null;
    return originalQuery.call(this, selector);
  };
  FakeElement.prototype.dispatchEvent = function(event) { return this.dispatch(event.type, event); };
  const root = new FakeElement("main"), form = new FakeElement("form"); form.id = "messenger-composer";
  const input = new FakeElement("textarea"); input.id = "messenger-input"; input.maxLength = 4000;
  const hint = new FakeElement("p"); hint.id = "messenger-hint";
  const box = new FakeElement("div"); box.id = "completion-box";
  const send = new FakeElement("button"); send.type = "submit";
  form.append(input, hint, box, send); root.append(form);
  for (const id of ["conversation-list", "conversation-header", "messenger-stream", "panel-messenger"]) { const element = new FakeElement("section"); element.id = id; root.append(element); }
  root.querySelector("#panel-messenger").append(new FakeElement("h2"));
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, { root, experienceMode: "simple", completion: EMPTY, addressable: [], attachments: [], connected: false, sending: false });
  app.roster = () => assert.fail("The durable composer must not resolve legacy agent routing");
  app.submitProblem = () => assert.fail("A durable question must not dispatch the legacy submitProblem");
  app.durableChat = mountDurableChat(root, () => { app.refreshAddressable(); app.renderConversations(); app.renderMessenger(); }, localStorage,
    draft => { if (input.value === draft) input.value = ""; });
  const fixture = syntheticChatTransport(fixtures); app.durableChat.setConnection(fixture.transport, policy); app.bindComposer();
  return { ...fixture, app, root, input, form, box, send, model: app.durableChat.model };
}

test("actual WorkbenchApp composer uses durable submit, keeps @ selection separate from sending, and renders the saved reply", async () => {
  const f = setup(); await tick();
  f.input.value = "@rese"; f.input.setSelectionRange(5, 5); f.input.dispatch("input");
  assert.match(text(f.box), /Participants/); assert.doesNotMatch(text(f.box), /billed|Local models|Remote models/);
  f.input.dispatch("keydown", { key: "Enter" }); assert.equal(f.calls.filter(c => c.method === "submit").length, 0);
  f.input.value = "@research Review a synthetic sample"; f.form.dispatch("submit"); await tick();
  assert.equal(f.calls.filter(c => c.method === "submit").length, 1); assert.equal(f.input.value, "");
  assert.match(text(f.root.querySelector("#messenger-stream")), /Review a synthetic sample/);
  const savedCard = f.root.querySelector("#messenger-stream").querySelector("article");
  await f.model.poll(); assert.equal(f.root.querySelector("#messenger-stream").querySelector("article"), savedCard, "unchanged status must preserve focused message controls");
  f.publish(); await f.model.poll();
  assert.match(text(f.root.querySelector("#messenger-stream")), /Synthetic response to: Review a synthetic sample/);
  assert.match(text(f.root.querySelector("#messenger-stream")), /In reply to: Review a synthetic sample/);
  f.model.setVisible(false);
});

test("actual composer retains an uncertain draft and the Recover control clears only the acknowledged draft", async () => {
  const f = setup(); await tick(); f.loseNextAck();
  f.input.value = "Check acknowledgment"; f.form.dispatch("submit"); await tick();
  assert.equal(f.input.value, "Check acknowledgment"); assert.ok(f.model.pending);
  const recover = f.root.querySelector("#messenger-stream").querySelectorAll("button").find(n => n.textContent === "Recover this send");
  recover.dispatch("click"); await tick();
  assert.equal(f.input.value, ""); assert.equal(f.model.pending, null); assert.equal(Object.values(f.state.messages)[0].length, 1);
  f.model.setVisible(false);
});

test("participant editing preserves unloaded existing members and unsaved edits while the directory grows", async () => {
  const f = setup(); await tick(); f.model.newKind = "group"; f.model.newMembers = ["imbra", "research"];
  await f.model.send("Synthetic group"); await tick();
  f.model.identities = f.model.identities.filter(x => x.id === "imbra"); f.app.renderConversations();
  let header = f.root.querySelector("#conversation-header");
  const title = header.querySelectorAll("input").find(n => n.type !== "checkbox"); title.value = "Renamed draft"; title.dispatch("input");
  await f.model.loadIdentities(); f.app.renderConversations(); header = f.root.querySelector("#conversation-header");
  assert.equal(header.querySelectorAll("input").find(n => n.type !== "checkbox").value, "Renamed draft");
  header.querySelector("form").dispatch("submit"); await tick();
  const change = f.calls.find(c => c.method === "update"); assert.equal(change.title, "Renamed draft"); assert.deepEqual(change.members, ["imbra", "research"]);
  f.model.setVisible(false);
});

test("a new identical draft typed after acceptance survives the later history reload", async () => {
  const f = setup(); await tick(); const original = f.transport.chatMessages; let release;
  f.transport.chatMessages = async (...args) => { const page = await original(...args); return new Promise(resolve => { release = () => resolve(page); }); };
  f.input.value = "continue"; f.form.dispatch("submit"); await tick();
  assert.equal(f.input.value, ""); assert.equal(typeof release, "function");
  f.input.value = "continue"; release(); await tick();
  assert.equal(f.input.value, "continue", "a later page read cannot clear a new unsent draft");
  f.model.setVisible(false);
});


test("Simple new chat is ready to send without participant setup; explicit group controls stay open", async () => {
  const f = setup(); await tick(); f.app.durableChat.newChat(); await tick();
  let header = f.root.querySelector("#conversation-header");
  assert.equal(header.querySelector("details").open, false);
  assert.match(text(header), /Add participants or start a group/);
  f.input.value = "Just ask a question"; f.form.dispatch("submit"); await tick();
  assert.equal(f.calls.filter(c => c.method === "submit").length, 1);
  f.app.durableChat.newChat(); await tick();
  header = f.root.querySelector("#conversation-header"); header.querySelector("details").open = true;
  const kind = header.querySelector("select"); kind.value = "group"; kind.dispatch("change");
  assert.equal(header.querySelector("details").open, true);
  await f.model.loadIdentities(); f.app.renderConversations();
  assert.equal(header.querySelector("details").open, true);
  f.model.setVisible(false);
});

test("source inspection stays open when reply status updates", async () => {
  const f = setup(); await tick();
  const sources = fixture("chat-sources.valid");
  await f.model.send("Inspect source disclosure"); await tick();
  const source = f.state.messages[f.model.selected.id][0];
  source.schema_version = "1.2.0"; source.source = sources.chat_human_statement.source;
  await f.model.open(f.model.selected.id); await tick();
  const details = f.root.querySelector("#messenger-stream").querySelectorAll("details").find(d => d.dataset.chatDetail?.startsWith("sources:"));
  assert.ok(details); details.open = true;
  f.publish(); await f.model.poll();
  const refreshed = f.root.querySelector("#messenger-stream").querySelectorAll("details").find(d => d.dataset.chatDetail === details.dataset.chatDetail);
  assert.equal(refreshed.open, true);
  assert.match(text(refreshed), /research.docx/); assert.match(text(refreshed), /images/);
  f.model.setVisible(false);
});
