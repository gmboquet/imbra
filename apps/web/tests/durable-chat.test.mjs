import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DurableChat } from "../dist/src/durable-chat.js";
import { syntheticChatTransport } from "./durable-chat-fixture.mjs";
const fixture = name => JSON.parse(readFileSync(new URL(`../../../contracts/upstream/imbra/v1/fixtures/workspace/${name}.json`, import.meta.url)));
export const fixtures = { chat: fixture("chat"), execution: fixture("chat-execution"), replies: fixture("chat-replies") };
export const policy = { schema_version: "1.0.0", principal: "alice", account: { account: "qa", revision: 1, resources: {} }, max_active: 2, max_outstanding: 10, can_manage: true, can_dispatch: true, extensions: { "imbra.workspace:capabilities": ["durable-chat-execution-v1"] } };
const tick = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const memory = () => { const data = new Map(); return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }; };
function setup(storage = memory()) {
  const fixture = syntheticChatTransport(fixtures); let id = 0;
  const model = new DurableChat(() => {}, storage, () => `request-${++id}`);
  model.connect(fixture.transport, policy);
  return { ...fixture, model, storage };
}

test("uncertain acceptance survives reload and recovers with the same request, chat and saved message", async () => {
  const f = setup(); await tick(); f.loseNextAck();
  assert.equal(await f.model.send("Explain these synthetic results"), false);
  const held = structuredClone(f.model.pending); assert.ok(held.chat); assert.equal(f.state.messages[held.chat].length, 1);
  f.model.connect(null, null);
  const reloaded = new DurableChat(() => {}, f.storage, () => assert.fail("Recovery must not create a new request identity"));
  reloaded.connect(f.transport, policy); await tick();
  assert.deepEqual(reloaded.pending, held); assert.equal(await reloaded.recover(), true);
  assert.equal(f.state.messages[held.chat].length, 1); assert.equal(reloaded.pending, null);
  assert.deepEqual(f.calls.filter(c => c.method === "submit").map(c => c.request), [held.request, held.request]);
  reloaded.connect(null, null);
});

test("capability absence makes no durable calls and stale account responses cannot populate another account", async () => {
  const f = setup(); await tick(); f.model.connect(f.transport, { ...policy, extensions: {} });
  const n = f.calls.length; assert.equal(await f.model.send("not sent"), false); assert.equal(f.calls.length, n);
  let finish; f.transport.chat = async id => new Promise(resolve => { finish = () => resolve({ ...fixtures.chat.chat_detail, id }); });
  f.model.connect(f.transport, policy); await tick();
  const opened = f.model.open("chat:old"); f.model.connect(null, null); finish(); await opened;
  assert.equal(f.model.selected, null); assert.deepEqual(f.model.messages, []);
});

test("opening saved history disables send so a loading chat cannot become a new conversation", async () => {
  const f = setup(); await tick(); let finish;
  f.transport.chat = async id => new Promise(resolve => { finish = () => resolve({ ...fixtures.chat.chat_detail, id }); });
  const opening = f.model.open("chat:slow"); assert.equal(f.model.loading, true);
  assert.equal(await f.model.send("must stay a draft"), false); assert.equal(f.calls.filter(c => c.method === "create").length, 0);
  finish(); await opening; f.model.connect(null, null);
});

test("published replies bind to the exact saved question and recover after a failed message read", async () => {
  const f = setup(); await tick(); assert.equal(await f.model.send("First question"), true); await tick();
  const question = f.model.messages[0]; f.publish();
  const read = f.transport.chatMessages; let fail = true;
  f.transport.chatMessages = async (...args) => { if (fail) { fail = false; throw new Error("Synthetic temporary read failure"); } return read(...args); };
  await f.model.poll(); assert.equal(f.model.messages.length, 1);
  await f.model.poll(); const reply = f.model.messages.find(m => m.kind === "reply");
  assert.equal(reply.reply_to, question.id); assert.equal(reply.id, f.model.executions.get(question.id).reply);
  f.model.connect(null, null);
});

test("Stop and unavailable retry operate on the saved execution and never submit another human message", async () => {
  const f = setup(); await tick(); await f.model.send("A synthetic slow question"); await tick();
  const question = f.model.messages[0], calls = f.calls.filter(c => c.method === "submit").length;
  await f.model.control(question.id, "stop"); assert.equal(f.model.executions.get(question.id).state, "cancelled");
  f.state.jobs[question.id].state = "unavailable"; await f.model.control(question.id, "retry");
  assert.equal(f.model.executions.get(question.id).state, "queued"); assert.equal(f.calls.filter(c => c.method === "submit").length, calls);
  f.model.connect(null, null);
});

test("direct/group membership and explicit @ recipient use canonical identities without inventing locality", async () => {
  const f = setup(); await tick(); f.model.newKind = "group"; f.model.newMembers = ["imbra", "research"];
  assert.equal(await f.model.send("@research Inspect the sample"), true);
  const send = f.calls.find(c => c.method === "submit"), create = f.calls.find(c => c.method === "create");
  assert.equal(create.kind, "group"); assert.deepEqual(create.members, ["imbra", "research"]);
  assert.equal(send.recipient, "research"); assert.equal(send.text, "Inspect the sample");
  assert.ok(f.model.candidates().every(c => c.source === "workspace"));
  f.model.connect(null, null);
});

test("unrepresented attachments, denied dispatch and broken recovery storage preserve the draft without sending", async () => {
  const f = setup(); await tick(); assert.equal(await f.model.send("attached question", true), false);
  assert.equal(f.calls.some(c => c.method === "submit"), false);
  f.model.connect(f.transport, { ...policy, can_dispatch: false }); await tick(); assert.equal(await f.model.send("no authority"), false);
  const blocked = new DurableChat(() => {}, { getItem: () => null, setItem: () => { throw new Error("Quota full"); }, removeItem() {} });
  blocked.connect(f.transport, policy); await tick(); assert.equal(await blocked.send("keep me"), false); assert.equal(f.calls.some(c => c.method === "create"), false);
  f.model.connect(null, null); blocked.connect(null, null);
});

test("bounded execution batches eventually inspect an older active question after newer storage-only statements", async () => {
  const f = setup(); await tick(); await f.model.send("Old active question"); await tick();
  const first = f.model.messages[0];
  f.model.messages = [first, ...[2, 3, 4].map(sequence => ({ ...first, id: `message:storage-${sequence}`, sequence }))];
  f.model.executions.clear();
  await f.model.poll(); await f.model.poll();
  assert.equal(f.model.executions.get(first.id)?.state, "queued"); f.model.connect(null, null);
});

test("history opens the latest fifty and pages earlier by exact sequence without mixing chats", async () => {
  const f = setup(); await tick(); await f.model.send("seed"); await tick();
  const id = f.model.selected.id, seed = f.model.messages[0];
  f.state.messages[id] = Array.from({ length: 120 }, (_, i) => ({ ...seed, id: `message:history-${i}`, sequence: i + 1 }));
  f.state.chats[0].messages = 120;
  await f.model.open(id); assert.equal(f.model.messages[0].sequence, 71); assert.equal(f.model.messages.at(-1).sequence, 120);
  await f.model.open(id, 20); assert.equal(f.model.messages[0].sequence, 21); assert.equal(f.model.newer, 70);
  f.model.connect(null, null);
});

test("workspace participant IDs with legacy-looking prefixes remain exact and duplicate display names are not guessed", async () => {
  const f = setup(); await tick();
  f.identities.push({ id: "agent:lead/review", name: "Review helper", kind: "agent", binding: "synthetic", revision: 1 });
  await f.model.loadIdentities(); assert.equal(await f.model.send("@agent:lead/review Inspect exact routing"), true);
  assert.equal(f.calls.find(c => c.method === "submit").recipient, "agent:lead/review");
  f.model.newChat(); f.identities.push({ id: "duplicate-a", name: "Same", kind: "agent", binding: "synthetic", revision: 1 }, { id: "duplicate-b", name: "Same", kind: "agent", binding: "synthetic", revision: 1 });
  await f.model.loadIdentities(); assert.equal(await f.model.send("@Same Ambiguous name"), false);
  f.model.connect(null, null);
});

test("decomposed Unicode text uses canonical NFC on the wire while recovery keeps the original draft", async () => {
  const f = setup(); await tick(); f.loseNextAck();
  const original = "Compare cafe\u0301 observations";
  assert.equal(await f.model.send(original), false);
  assert.equal(f.model.pending.text, original.normalize("NFC")); assert.equal(f.model.pending.draft, original);
  assert.equal(await f.model.recover(), true); assert.equal(f.model.messages[0].text, original.normalize("NFC"));
  assert.equal(Object.values(f.state.messages)[0].length, 1); f.model.connect(null, null);
});

test("locally invalid text and request IDs never create an unrecoverable pending send", async () => {
  const f = setup(); await tick();
  assert.equal(await f.model.send("x".repeat(300000)), false); assert.equal(f.model.pending, null);
  let accepted = 0;
  const invalid = new DurableChat(() => {}, f.storage, () => "invalid request with spaces", () => accepted++);
  invalid.connect(f.transport, policy); await tick(); assert.equal(await invalid.send("Valid text"), false);
  assert.equal(invalid.pending, null); assert.equal(f.calls.some(c => c.method === "create" || c.method === "submit"), false); assert.equal(accepted, 0);
  f.model.connect(null, null); invalid.connect(null, null);
});

test("selected Library sources survive an uncertain send and reload with one message", async () => {
  const sourceFixtures = fixture("chat-sources.valid");
  const storage = memory(), f = syntheticChatTransport({ ...fixtures, sources: sourceFixtures });
  const enabled = { ...policy, extensions: { "imbra.workspace:capabilities": ["durable-chat-execution-v1", "durable-chat-sources-v1"] } };
  let id = 0;
  const model = new DurableChat(() => {}, storage, () => `sources-${++id}`);
  model.connect(f.transport, enabled); await tick();
  assert.equal(await model.selectSources(sourceFixtures.chat_source_prepare.works), true);
  f.loseNextAck(); assert.equal(await model.send("Explain the image"), false);
  const pending = structuredClone(model.pending); assert.equal(pending.source, sourceFixtures.chat_source_detail.id);
  model.removeSources(); assert.ok(model.source, "an uncertain send retains its source selection");
  model.connect(null, null);
  const reopened = new DurableChat(() => {}, storage, () => assert.fail("Recovery must reuse its request identity"));
  reopened.connect(f.transport, enabled); await tick();
  assert.equal(reopened.source.id, pending.source); assert.equal(await reopened.recover(), true);
  assert.equal(reopened.source, null); assert.equal(reopened.pending, null);
  assert.equal(Object.values(f.state.messages)[0].length, 1);
  assert.equal(reopened.messages[0].source.id, pending.source);
  assert.deepEqual(f.calls.filter(c => c.method === "submit").map(c => [c.request, c.source]), [[pending.request, pending.source], [pending.request, pending.source]]);
  reopened.connect(null, null);
});

test("source acknowledgment substitution cannot clear the pending draft", async () => {
  const sourceFixtures = fixture("chat-sources.valid"), f = syntheticChatTransport({ ...fixtures, sources: sourceFixtures });
  const enabled = { ...policy, extensions: { "imbra.workspace:capabilities": ["durable-chat-execution-v1", "durable-chat-sources-v1"] } };
  const model = new DurableChat(() => {}, memory(), () => "source-receipt");
  model.connect(f.transport, enabled); await tick(); await model.selectSources(sourceFixtures.chat_source_prepare.works);
  const submit = f.transport.submitChat;
  f.transport.submitChat = async (...args) => { const result = await submit(...args); result.message.source.id = "chat-source:wrong"; return result; };
  assert.equal(await model.send("Describe the attachment"), false);
  assert.ok(model.pending); assert.ok(model.source); assert.match(model.error, /selected sources/);
  model.connect(null, null);
});
