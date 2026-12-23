import assert from "node:assert/strict";
import test from "node:test";

import {
  EMPTY,
  adopt,
  deleteProject,
  newConversation,
  newProject,
  readStored,
  storedKey,
  upsert,
  writeStored,
} from "../dist/src/conversation-store.js";
import { listTime, renderConversationList } from "../dist/src/conversation-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

const convo = (over = {}) => ({
  id: "c1", title: "a thing", participants: [], projectIds: [],
  updatedAt: "2026-01-01T00:00:00.000Z", unread: 0, waiting: 0, ...over,
});
const store = () => {
  let held = null;
  return { getItem: () => held, setItem: (_k, v) => { held = v; } };
};

// A person should never be unable to start a conversation because an old record failed to parse.
test("unreadable storage reads as empty rather than failing", () => {
  for (const raw of [null, "", "{not json", '{"conversations":"nope"}']) {
    assert.deepEqual(readStored({ getItem: () => raw }), EMPTY, String(raw));
  }
});

// One unreadable conversation should not take the other forty with it.
test("malformed records are dropped individually, not wholesale", () => {
  const raw = JSON.stringify({
    conversations: [convo({ id: "good" }), { id: "bad" }, convo({ id: "also-good" })],
    projects: [{ id: "p", name: "Work" }, { id: "broken" }],
  });
  const read = readStored({ getItem: () => raw });
  assert.deepEqual(read.conversations.map((c) => c.id), ["good", "also-good"]);
  assert.deepEqual(read.projects.map((p) => p.id), ["p"]);
});

test("what is written comes back", () => {
  const s = store();
  writeStored(s, { conversations: [convo()], projects: [newProject("Work", () => new Date(0))] });
  const read = readStored(s);
  assert.equal(read.conversations.length, 1);
  assert.equal(read.projects[0].name, "Work");
});

test("a project needs a name", () => {
  assert.throws(() => newProject("   "), /needs a name/);
});

test("upsert replaces in place and adds to the front", () => {
  let s = { conversations: [convo({ id: "a" })], projects: [] };
  s = upsert(s, convo({ id: "b" }));
  assert.deepEqual(s.conversations.map((c) => c.id), ["b", "a"]);
  s = upsert(s, convo({ id: "a", title: "renamed" }));
  assert.deepEqual(s.conversations.map((c) => c.id), ["b", "a"], "order is kept when replacing");
  assert.equal(s.conversations[1].title, "renamed");
});

// A conversation pointing at a project that no longer exists is invisible under every filter,
// including the one for that project.
test("deleting a project detaches it from every conversation", () => {
  const before = {
    projects: [{ id: "p", name: "Work" }],
    conversations: [convo({ id: "a", projectIds: ["p", "q"] }), convo({ id: "b", projectIds: ["p"] })],
  };
  const after = deleteProject(before, "p");
  assert.deepEqual(after.projects, []);
  assert.deepEqual(after.conversations.map((c) => c.projectIds), [["q"], []]);
});

test("new conversations get distinct ids", () => {
  const ids = new Set(Array.from({ length: 50 }, () => newConversation({ title: "t", participants: [] }).id));
  assert.equal(ids.size, 50);
});

// ------------------------------------------------------------------------------------- the list

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}
const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");
const rows = (root) => collect(root, (n) => n.dataset?.conversationId !== undefined);

test("a timestamp reads as clock today, weekday this week, date beyond", () => {
  // In the local zone: which day a moment falls on is the reader's calendar's to say.
  const now = new Date(2026, 5, 15, 12, 0);
  assert.match(listTime(new Date(2026, 5, 15, 9, 30).toISOString(), now), /\d{1,2}:\d{2}/);
  assert.match(listTime(new Date(2026, 5, 12, 9, 30).toISOString(), now), /^[A-Z][a-z]{2}$/);
  assert.match(listTime(new Date(2026, 0, 2, 9, 30).toISOString(), now), /\w+ \d+/);
  assert.equal(listTime("not a date", now), "");
});

test("a list time counts calendar days where the reader is, not twenty-four-hour spans", () => {
  // Built in the local zone, so the test means the same thing wherever it runs.
  const sunday = new Date(2026, 8, 13, 8, 30);
  const saturdayMorning = new Date(2026, 8, 12, 9, 0).toISOString();
  const lastSunday = new Date(2026, 8, 6, 12, 0).toISOString();
  const thisMorning = new Date(2026, 8, 13, 7, 0).toISOString();
  assert.match(listTime(thisMorning, sunday), /\d{1,2}:\d{2}/);
  assert.match(listTime(saturdayMorning, sunday), /^[A-Z][a-z]{2}$/, "yesterday morning was shown as a time, as if it were today");
  assert.doesNotMatch(listTime(lastSunday, sunday), /^[A-Z][a-z]{2}$/, "a week ago was shown as a weekday, which reads as this week");
});

// A blocked run hiding inside a pile of chatter is the failure the ordering exists to prevent.
test("waiting is worded and outranks unread on the same row", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderConversationList(root, [convo({ waiting: 2, unread: 9 })], { filter: {}, projects: [], activeId: null });
  assert.match(text(root), /2 waiting/);
  assert.equal(collect(root, (n) => n.dataset?.unread !== undefined).length, 0, "one badge, not two");
});

test("an empty filter and an empty app say different things", () => {
  const { FakeElement } = installFakeDOM();
  const a = new FakeElement("div");
  renderConversationList(a, [], { filter: {}, projects: [], activeId: null });
  assert.match(text(a), /Your conversations will appear here/);
  assert.match(text(a), /Start a new chat/);

  const b = new FakeElement("div");
  renderConversationList(b, [convo()], { filter: { projectId: "p" }, projects: [], activeId: null });
  assert.match(text(b), /Nothing in this topic yet/);

  const c = new FakeElement("div");
  renderConversationList(c, [convo()], { filter: { query: "zzz" }, projects: [], activeId: null });
  assert.match(text(c), /Nothing matches/);
});

// A filter you cannot leave is a trap.
test("All is always offered, and is pressed when nothing is filtered", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderConversationList(root, [convo({ projectIds: ["p"] })], {
    filter: {}, projects: [{ id: "p", name: "Work" }], activeId: null,
  });
  const all = collect(root, (n) => n.dataset?.project === "")[0];
  assert.equal(all.attributes.get("aria-pressed"), "true");
  assert.match(text(root), /Work 1/, "each project carries its count");
});

test("the active conversation is marked", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderConversationList(root, [convo({ id: "a" }), convo({ id: "b" })], {
    filter: {}, projects: [], activeId: "b",
  });
  const marked = rows(root).filter((r) => r.dataset.active === "true");
  assert.deepEqual(marked.map((r) => r.dataset.conversationId), ["b"]);
});

test("the conversation being read is never called a loss", () => {
  // The archive is written by the render *after* the list is drawn, so a conversation created a second
  // ago had nothing archived yet and was marked "this conversation happened before the app kept its own
  // copy; its messages are gone" — on the same screen that was showing those messages.
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderConversationList(
    root,
    [convo({ id: "open-now", title: "what is the capital of Peru?" }), convo({ id: "old-one", title: "older" })],
    { filter: {}, projects: [], activeId: "open-now", readable: new Set(["open-now"]) },
  );

  const rows = collect(root, (n) => n.dataset?.conversationId);
  assert.equal(rows.find((r) => r.dataset.conversationId === "open-now").dataset.unreadable, undefined);
  assert.equal(rows.find((r) => r.dataset.conversationId === "old-one").dataset.unreadable, "true");
});

/*
 * The conversation archive lives in the browser, keyed by the page's own origin.
 *
 * So one page pointed at a second workspace showed the first workspace's conversations: a brand-new
 * daemon with two events in its log rendered a full transcript from somewhere else. Workspaces are
 * this app's privacy boundary -- separate stores, separate corpora, "only this machine reads them" --
 * and the transcript store ignored it.
 */
test("two daemons do not share one conversation list", () => {
  const a = storedKey("http://127.0.0.1:8732");
  const b = storedKey("http://127.0.0.1:8746");
  assert.notEqual(a, b);
  assert.match(a, /^imbra\.conversations:/);
});

test("a gateway with no workspace keeps the key everything already written lives under", () => {
  assert.equal(storedKey(""), "imbra.conversations");
});

/*
 * Scoping the key on its own would have orphaned everything already written: the workspace somebody
 * was actually using would open to "No conversations yet" beside a live transcript of its own runs.
 * Falling back to the unscoped store instead would put the bleed straight back, since every workspace
 * would read the same one. So it is a move, and it happens once.
 */
function fakeStorage(initial = {}) {
  const held = { ...initial };
  return {
    getItem: (k) => (k in held ? held[k] : null),
    setItem: (k, v) => { held[k] = v; },
    all: () => held,
  };
}

test("conversations written before scoping go to the first workspace that opens", () => {
  const storage = fakeStorage({ "imbra.conversations": '{"conversations":[{"id":"c1"}]}' });
  adopt(storage, "http://127.0.0.1:8732");
  assert.equal(storage.getItem("imbra.conversations:http://127.0.0.1:8732"), '{"conversations":[{"id":"c1"}]}');
});

test("and to no other workspace, ever", () => {
  // The bleed is the defect being fixed. A second workspace must start empty.
  const storage = fakeStorage({ "imbra.conversations": '{"conversations":[{"id":"c1"}]}' });
  adopt(storage, "http://127.0.0.1:8732");
  adopt(storage, "http://127.0.0.1:8746");
  assert.equal(storage.getItem("imbra.conversations:http://127.0.0.1:8746"), null);
});

test("a first workspace that finds nothing still closes the door", () => {
  // Otherwise the history goes to whichever workspace happens to open second.
  const storage = fakeStorage();
  adopt(storage, "http://127.0.0.1:8746");
  storage.setItem("imbra.conversations", '{"conversations":[{"id":"c1"}]}');
  adopt(storage, "http://127.0.0.1:8732");
  assert.equal(storage.getItem("imbra.conversations:http://127.0.0.1:8732"), null);
});

test("adopting never overwrites what a workspace already has", () => {
  const storage = fakeStorage({
    "imbra.conversations": '{"conversations":[{"id":"old"}]}',
    "imbra.conversations:http://127.0.0.1:8732": '{"conversations":[{"id":"mine"}]}',
  });
  adopt(storage, "http://127.0.0.1:8732");
  assert.match(storage.getItem("imbra.conversations:http://127.0.0.1:8732"), /mine/);
});

test("a gateway that names no workspace adopts nothing and claims nothing", () => {
  const storage = fakeStorage({ "imbra.conversations": '{"conversations":[{"id":"c1"}]}' });
  adopt(storage, "");
  assert.equal(storage.getItem("imbra.conversations.claimed"), null);
});
