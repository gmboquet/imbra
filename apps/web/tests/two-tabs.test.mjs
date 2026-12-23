import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
document.body = new FakeElement("body");
document.addEventListener = () => {};
document.removeEventListener = () => {};
FakeElement.prototype.getBoundingClientRect ??= function () {
  return { x: 0, y: 0, left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
};
const selectAll = FakeElement.prototype.querySelectorAll;
FakeElement.prototype.querySelectorAll = function (selector) {
  if (selector !== "button:not([disabled]), input") return selectAll.call(this, selector);
  const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];
  return walk(this).filter((n) => (n.tagName === "button" && !n.disabled) || n.tagName === "input");
};
const listeners = [];
globalThis.window ??= {};
Object.assign(globalThis.window, {
  innerWidth: 1200, innerHeight: 800,
  addEventListener: (type, run) => { if (type === "storage") listeners.push(run); },
  removeEventListener: () => {},
  localStorage: globalThis.localStorage,
});

const { WorkbenchApp } = await import("../dist/src/app.js");
const { readStored, storedKey } = await import("../dist/src/conversation-store.js");
const { archiveKey, merge, readArchive, writeArchive } = await import("../dist/src/transcript-archive.js");
const { PARAMETERS_KEY, readParameters } = await import("../dist/src/request-parameters.js");

/*
 * Two tabs of the app, one storage.
 *
 * Everything was read once at start and written whole, so each tab wrote its own stale copy over the
 * other's: a conversation started in one tab was gone after the other sent a message; a spend limit set
 * in one tab was reset to "No limit" when the other changed the time limit; and an idle tab rewrote the
 * transcript archive on every render, without the reply the other tab had just stored.
 */

const conv = (id, extra = {}) => ({
  id, title: id, participants: [], projectIds: [], unread: 0, waiting: 0, updatedAt: "2026-09-13T00:00:00.000Z", ...extra,
});

function tab(workspace) {
  const app = Object.create(WorkbenchApp.prototype);
  const stored = readStored(localStorage, storedKey(workspace));
  Object.assign(app, {
    gateway: { workspace },
    stored, storedBase: structuredClone(stored),
    archive: readArchive(localStorage, archiveKey(workspace)),
    activeConversation: null, conversationFilter: {}, unsavedPolicy: {},
    root: (() => {
      const root = new FakeElement("main");
      // The neighbouring-row lookup a delete makes is a descendant selector the fixture cannot parse.
      const findAll = root.querySelectorAll.bind(root);
      const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
      root.querySelectorAll = (selector) => (selector === "#conversation-list [data-conversation-id]"
        ? every(root).filter((n) => n.dataset?.conversationId)
        : findAll(selector));
      return root;
    })(),
    renderConversations() {}, renderMessenger() {}, announce() {}, roster: () => [],
  });
  return app;
}
/** Deliver what storage would tell the other tabs. */
const tell = (app, key) => {
  const before = listeners.length;
  app.followOtherTabs();
  const listener = listeners[before];
  listeners.length = before;
  return () => listener({ key, storageArea: localStorage });
};

test("a conversation started in one tab survives the other tab writing its own", () => {
  const workspace = `tabs-${Math.random()}`;
  localStorage.setItem(storedKey(workspace), JSON.stringify({ conversations: [conv("shared")], projects: [] }));
  const a = tab(workspace);
  const b = tab(workspace);

  a.stored = { ...a.stored, conversations: [conv("from-a"), ...a.stored.conversations] };
  a.persistConversations();
  // B has not heard about it, and sends in a conversation of its own.
  b.stored = { ...b.stored, conversations: [conv("from-b"), ...b.stored.conversations] };
  b.persistConversations();

  const ids = readStored(localStorage, storedKey(workspace)).conversations.map((c) => c.id).sort();
  assert.deepEqual(ids, ["from-a", "from-b", "shared"], "one tab's conversation was written over by the other");
  assert.deepEqual(b.stored.conversations.map((c) => c.id).sort(), ids, "and the writing tab now shows both");
});

test("a deletion in one tab is not undone by the other tab's next write", () => {
  const workspace = `tabs-${Math.random()}`;
  localStorage.setItem(storedKey(workspace), JSON.stringify({ conversations: [conv("keep"), conv("delete-me")], projects: [] }));
  const a = tab(workspace);
  const b = tab(workspace);
  a.stored = { ...a.stored, conversations: a.stored.conversations.filter((c) => c.id !== "delete-me") };
  a.persistConversations();
  b.stored = { ...b.stored, conversations: b.stored.conversations.map((c) => (c.id === "keep" ? { ...c, title: "renamed in B" } : c)) };
  b.persistConversations();
  const after = readStored(localStorage, storedKey(workspace)).conversations;
  assert.deepEqual(after.map((c) => [c.id, c.title]), [["keep", "renamed in B"]]);
});

test("a tab takes in the other tab's conversations when storage says they changed", () => {
  const workspace = `tabs-${Math.random()}`;
  localStorage.setItem(storedKey(workspace), JSON.stringify({ conversations: [conv("open")], projects: [] }));
  const a = tab(workspace);
  const b = tab(workspace);
  b.activeConversation = "open";
  const heard = tell(b, storedKey(workspace));
  a.stored = { ...a.stored, conversations: [conv("new-in-a")] };
  a.persistConversations();
  let opened = "unchanged";
  b.openConversation = (id) => { opened = id; b.activeConversation = id; };
  heard();
  assert.deepEqual(b.stored.conversations.map((c) => c.id), ["new-in-a"]);
  assert.equal(opened, null, "the conversation deleted in the other tab stayed open here");
});

test("a setting changed in one tab is not written back by the other tab changing a different one", () => {
  const workspace = `tabs-${Math.random()}`;
  localStorage.setItem(PARAMETERS_KEY, JSON.stringify({ wallSeconds: 300, confidenceTarget: 0.9, requiresEvidence: false, costLimit: 0 }));
  const form = () => {
    const root = new FakeElement("main");
    const parts = {};
    for (const [id, tag] of [["parameter-form", "form"], ["param-wall-seconds", "select"], ["param-confidence", "select"], ["param-evidence", "input"], ["param-cost-limit", "select"], ["parameter-status", "p"]]) {
      parts[id] = new FakeElement(tag);
      parts[id].id = id;
      root.append(parts[id]);
    }
    const app = tab(workspace);
    Object.assign(app, { root, parameters: readParameters(localStorage) });
    app.bindParameters();
    return { app, parts };
  };
  const a = form();
  const b = form();
  const heardByB = tell(b.app, PARAMETERS_KEY);

  a.parts["param-cost-limit"].value = "0.25";
  a.parts["param-cost-limit"].dispatch("change", { target: a.parts["param-cost-limit"] });
  assert.equal(readParameters(localStorage).costLimit, 0.25);

  // B's form still shows no limit; changing the time limit must not write that back.
  b.parts["param-wall-seconds"].value = "600";
  b.parts["param-wall-seconds"].dispatch("change", { target: b.parts["param-wall-seconds"] });
  const stored = readParameters(localStorage);
  assert.equal(stored.wallSeconds, 600);
  assert.equal(stored.costLimit, 0.25, "the other tab's spend limit was reset to no limit");

  heardByB();
  assert.equal(b.app.parameters.costLimit, 0.25, "the tab kept sending under a limit that had changed");
  assert.equal(b.parts["param-cost-limit"].value, "0.25");
});

test("an idle tab does not write the archive, and a tab that does keeps the other tab's replies", () => {
  const workspace = `tabs-${Math.random()}`;
  localStorage.setItem(storedKey(workspace), JSON.stringify({ conversations: [conv("c1")], projects: [] }));
  const post = (id, summary, at) => ({ postId: id, author: "assistant", kind: "system", eventType: "assistant_text", summary, occurredAt: at, problemId: null, parentProblemId: null, addressedTo: null, status: null, subjectId: "run-1" });
  const a = tab(workspace);
  const b = tab(workspace);
  a.archive = merge(a.archive, "c1", [post("assistant:run-1@e1", "A reply that only tab A saw.", "2026-09-13T00:00:01Z")]);
  a.writeArchiveMerged();
  // B folds in something of its own and writes: A's reply stays in storage.
  b.archive = merge(b.archive, "c1", [post("assistant:run-1@e9", "Tab B's own reply.", "2026-09-13T00:00:09Z")]);
  b.writeArchiveMerged();
  const summaries = readArchive(localStorage, archiveKey(workspace)).c1.map((p) => p.summary);
  assert.deepEqual(summaries, ["A reply that only tab A saw.", "Tab B's own reply."]);
});

/*
 * Found live on 2026-09-25: a reply's "Complete response.txt" card, dropped from the projection, came
 * back on every write, because the stored copy was merged in over this tab's and won the tie.
 */
test("what a tab corrected about a reply it already stored is what it writes", () => {
  const workspace = `tabs-${Math.random()}`;
  localStorage.setItem(storedKey(workspace), JSON.stringify({ conversations: [conv("c1")], projects: [] }));
  const reply = { postId: "assistant:run-1@completed", author: "assistant", kind: "system", eventType: "assistant_text", summary: "Gas lowers Vp.", occurredAt: "2026-09-13T00:00:01Z", problemId: null, parentProblemId: null, addressedTo: null, status: null, subjectId: "run-1" };
  const card = { id: "a".repeat(64), mediaType: "text/plain", label: "Complete response.txt" };
  writeArchive(localStorage, { c1: [{ ...reply, artifacts: [card] }] }, archiveKey(workspace));
  const a = tab(workspace);
  a.archive = merge(a.archive, "c1", [reply]);
  assert.equal(a.archive.c1[0].artifacts, undefined, "the projection's copy replaces the stored one in the tab");
  a.writeArchiveMerged();
  assert.equal(readArchive(localStorage, archiveKey(workspace)).c1[0].artifacts, undefined, "and in storage");
  assert.equal(a.archive.c1[0].artifacts, undefined, "and the write does not put it back");
});

test("deleting a conversation removes its messages from storage, and a start prunes any left behind", () => {
  const workspace = `tabs-${Math.random()}`;
  localStorage.setItem(storedKey(workspace), JSON.stringify({ conversations: [conv("gone"), conv("kept")], projects: [] }));
  const said = { postId: "p1", author: "you", kind: "draft_problem", eventType: "problem.submitted", summary: "Is it still there?", occurredAt: "2026-09-13T00:00:00Z", problemId: null, parentProblemId: null, addressedTo: null, status: null };
  writeArchive(localStorage, { gone: [said], kept: [said] }, archiveKey(workspace));
  const app = tab(workspace);
  app.activeConversation = "gone";
  // What a redraw does: archive the transcript of every conversation in the list.
  app.renderMessenger = () => {
    for (const c of app.stored.conversations) app.archive = merge(app.archive, c.id, [said]);
    app.writeArchiveMerged();
  };
  app.openConversation = (id) => { app.activeConversation = id; app.renderMessenger(); };
  app.openConversationMenu("gone", { x: 0, y: 0 }, null);
  const menu = [document.body, ...document.body.children].flatMap((n) => [n, ...(n.children ?? [])]);
  const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
  const danger = every(document.body).find((n) => n.dataset?.danger === "true");
  assert.ok(danger, `no delete item: ${menu.length}`);
  danger.dispatch("click", { target: danger });
  danger.dispatch("click", { target: danger });
  const archive = readArchive(localStorage, archiveKey(workspace));
  assert.deepEqual(Object.keys(archive), ["kept"], "the deleted conversation's messages were written back");

  // An archive entry with no conversation — left by an older build — is pruned when the app starts.
  writeArchive(localStorage, { kept: [said], orphan: [said] }, archiveKey(workspace));
  const starting = tab(workspace);
  starting.pruneOrphanTranscripts();
  assert.deepEqual(Object.keys(readArchive(localStorage, archiveKey(workspace))), ["kept"]);
  assert.deepEqual(Object.keys(starting.archive), ["kept"]);
});

test("the conversation a start opens is read, so its unread count is cleared", () => {
  const workspace = `tabs-${Math.random()}`;
  localStorage.setItem(storedKey(workspace), JSON.stringify({ conversations: [conv("newest", { unread: 1 })], projects: [] }));
  const app = tab(workspace);
  app.activeConversation = "newest";
  app.markOpenedRead();
  assert.equal(readStored(localStorage, storedKey(workspace)).conversations[0].unread, 0);
});
