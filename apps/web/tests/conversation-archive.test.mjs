import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

// What the row menu reaches for, which the fixture does not provide.
document.body = new FakeElement("body");
document.addEventListener = () => {};
document.removeEventListener = () => {};
FakeElement.prototype.getBoundingClientRect ??= function () {
  return { x: 0, y: 0, left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
};
// The menu's focus ring asks for its focusable controls with a selector the fixture cannot parse.
const selectAll = FakeElement.prototype.querySelectorAll;
FakeElement.prototype.querySelectorAll = function (selector) {
  if (selector !== "button:not([disabled]), input") return selectAll.call(this, selector);
  const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];
  return walk(this).filter((n) => (n.tagName === "button" && !n.disabled) || n.tagName === "input");
};
globalThis.window ??= {};
globalThis.window.innerWidth = 1200;
globalThis.window.innerHeight = 800;
globalThis.window.addEventListener ??= () => {};
globalThis.window.removeEventListener ??= () => {};
globalThis.window.localStorage ??= globalThis.localStorage;

const { WorkbenchApp } = await import("../dist/src/app.js");
const { renderConversationList } = await import("../dist/src/conversation-view.js");
const { closeRowMenu } = await import("../dist/src/row-menu.js");

/*
 * Archived conversations, and topics, after they are made.
 *
 * The archive menu said "Hidden from the list; nothing is lost", and nothing could bring an archived
 * conversation back: `includeArchived` existed on the filter and nothing set it, so searching the exact
 * title said "Nothing matches.", and the menu's own "Unarchive" could never be reached. A message sent
 * after archiving the open conversation went into the hidden one. And a topic, once made, could never
 * be deleted: `deleteProject` had no caller.
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const text = (node) => every(node).map((n) => n.textContent ?? "").join(" ");
const conv = (id, title, extra = {}) => ({
  id, title, projectIds: [], participants: [], unread: 0, waiting: 0, updatedAt: "2026-09-07T00:00:00.000Z", ...extra,
});
const archived = conv("c-old", "Porosity from the east bank", { archivedAt: "2026-09-08T00:00:00.000Z" });

test("an archived conversation found by its exact title is named rather than reported missing", () => {
  const host = new FakeElement("div");
  renderConversationList(host, [conv("c1", "Budget"), archived], {
    filter: { query: "Porosity from the east bank" }, projects: [], activeId: null,
  });
  assert.doesNotMatch(text(host), /Nothing matches\.\s*$/, "the archive was searched past without a word");
  assert.match(text(host), /1 archived conversation matches — press Archived to show it\./);
});

test("the list offers the archive only when something is in it, and marks what it shows from there", () => {
  const plain = new FakeElement("div");
  renderConversationList(plain, [conv("c1", "Budget")], { filter: {}, projects: [], activeId: null });
  assert.equal(every(plain).filter((n) => n.dataset?.showArchived).length, 0, "a toggle over nothing");

  const host = new FakeElement("div");
  renderConversationList(host, [conv("c1", "Budget"), archived], { filter: { includeArchived: true }, projects: [], activeId: null });
  const toggle = every(host).find((n) => n.dataset?.showArchived);
  assert.equal(toggle.textContent, "Archived 1");
  assert.equal(toggle.getAttribute("aria-pressed"), "true");
  const row = every(host).find((n) => n.dataset?.conversationId === "c-old");
  assert.ok(row, "shown when asked for");
  assert.equal(row.dataset.archived, "true");
  assert.match(text(row), /Archived/);
});

function listApp(stored, filter = {}) {
  const root = new FakeElement("main");
  const list = new FakeElement("div");
  list.id = "conversation-list";
  const query = new FakeElement("input");
  query.id = "conversation-query";
  root.append(list, query);
  const said = [];
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, stored, conversationFilter: filter, activeConversation: null, archive: {},
    gateway: { workspace: `archive-${Math.random()}` },
    announce: (line) => said.push(line),
    unsavedPolicy: {},
  });
  app.bindConversations();
  app.renderConversations();
  const click = (predicate) => {
    const target = every(root).find(predicate);
    assert.ok(target, "the control is not on screen");
    target.closest ??= (selector) => {
      const attribute = /^\[data-([a-z-]+)\]$/.exec(selector)?.[1];
      if (!attribute) return null;
      const key = attribute.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      return target.dataset?.[key] !== undefined ? target : null;
    };
    list.dispatch("click", { target });
  };
  return { app, root, list, query, said, click };
}

test("pressing Archived shows them, and choosing a topic or searching keeps it that way", () => {
  const stored = { conversations: [conv("c1", "Budget", { projectIds: ["t1"] }), { ...archived, projectIds: ["t1"] }], projects: [{ id: "t1", name: "Fieldwork" }] };
  const { app, query, click } = listApp(stored);
  click((n) => n.dataset?.showArchived);
  assert.equal(app.conversationFilter.includeArchived, true);

  // Every other change to the filter rebuilt it from scratch and dropped this.
  click((n) => n.dataset?.project === "t1");
  assert.deepEqual(app.conversationFilter, { includeArchived: true, projectId: "t1" });
  query.value = "Porosity";
  query.dispatch("input");
  assert.deepEqual(app.conversationFilter, { includeArchived: true, projectId: "t1", query: "Porosity" });
  click((n) => n.dataset?.project === "");
  assert.deepEqual(app.conversationFilter, { includeArchived: true, query: "Porosity" });

  click((n) => n.dataset?.showArchived);
  assert.equal("includeArchived" in app.conversationFilter, false);
});

test("a topic can be deleted from the bar while filtered to it, and its conversations stay", () => {
  const stored = { conversations: [conv("c1", "Budget", { projectIds: ["t1"] })], projects: [{ id: "t1", name: "Fieldwork" }] };
  const { app, root, click, said } = listApp(stored, { projectId: "t1" });
  click((n) => n.dataset?.deleteProject === "t1");
  const menu = every(document.body).find((n) => n.getAttribute?.("role") === "menu");
  assert.ok(menu, "no confirmation opened");
  assert.match(text(menu), /1 conversation stays exactly as it is/, "the confirmation does not say what happens");
  const item = every(menu).find((n) => n.dataset?.danger === "true");
  // A danger item arms on the first press and acts on the second.
  item.dispatch("click", { target: item });
  item.dispatch("click", { target: item });
  assert.deepEqual(app.stored.projects, [], "the topic is still there");
  assert.deepEqual(app.stored.conversations.map((c) => [c.id, c.projectIds]), [["c1", []]]);
  assert.equal("projectId" in app.conversationFilter, false, "still filtered to a topic that no longer exists");
  assert.match(said.at(-1), /Deleted the topic “Fieldwork”/);
  assert.equal(every(root).filter((n) => n.dataset?.deleteProject).length, 0);
  closeRowMenu();
});

test("sending into an archived conversation brings it back, and a refused send puts it back in the archive", () => {
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    stored: { conversations: [archived], projects: [] },
    activeConversation: "c-old", conversationFilter: {}, unsavedPolicy: {},
    root: { querySelector: () => null },
    gateway: { workspace: `archive-${Math.random()}` },
    roster: () => [], renderConversations() {}, renderMessenger() {},
  });
  const before = app.stored.conversations[0];
  app.noteSent("And the west bank?");
  assert.equal("archivedAt" in app.stored.conversations[0], false, "the message went into a conversation the list hides");

  app.unsend("c-old", before, false);
  assert.equal(app.stored.conversations[0].archivedAt, archived.archivedAt, "a message that was not sent unarchived it");
});

test("deleting a conversation from its menu leaves focus on the next row, not the top of the page", () => {
  const stored = { conversations: [conv("c1", "Budget", { updatedAt: "2026-09-09T00:00:00.000Z" }), conv("c2", "Porosity", { updatedAt: "2026-09-08T00:00:00.000Z" }), conv("c3", "Faults", { updatedAt: "2026-09-07T00:00:00.000Z" })], projects: [] };
  const { app, root } = listApp(stored);
  const newChat = new FakeElement("button");
  newChat.id = "conversation-new";
  root.append(newChat);
  // The row lookup is a descendant selector the fixture cannot parse.
  const find = root.querySelector.bind(root);
  const findAll = root.querySelectorAll.bind(root);
  root.querySelectorAll = (selector) => (selector === "#conversation-list [data-conversation-id]"
    ? every(root).filter((n) => n.dataset?.conversationId)
    : findAll(selector));
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  app.openConversation = () => {};
  const remove = (id) => {
    app.openConversationMenu(id, { x: 0, y: 0 }, null);
    const item = every(document.body).find((n) => n.dataset?.danger === "true");
    item.dispatch("click", { target: item });
    item.dispatch("click", { target: item });
    closeRowMenu();
  };
  remove("c2");
  assert.equal(document.activeElement?.dataset?.conversationId, "c3", "focus did not move to the row after the deleted one");
  remove("c3");
  assert.equal(document.activeElement?.dataset?.conversationId, "c1", "with nothing after it, the row before");
  remove("c1");
  assert.equal(document.activeElement, newChat, "with nothing left, the control that starts a conversation");
});

test("with the archive shown, a topic counts its archived rows, and the Library lists them", () => {
  const stored = { conversations: [conv("c1", "Budget", { projectIds: ["t1"] }), { ...archived, projectIds: ["t1"] }], projects: [{ id: "t1", name: "Fieldwork" }] };
  const host = new FakeElement("div");
  renderConversationList(host, stored.conversations, { filter: { includeArchived: true }, projects: stored.projects, activeId: null });
  const chip = every(host).find((n) => n.dataset?.project === "t1");
  assert.equal(chip.textContent, "Fieldwork 2", "the topic chip read 1 beside two rows under it");

  // The Library is built from the whole list, archived included.
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, { stored, resources: [], projects: [], tasks: [], people: [], state: null });
  const conversations = app.explorerItems().filter((item) => item.kind === "conversation");
  assert.deepEqual(conversations.map((item) => [item.id, item.modality]).sort(), [["c-old", "archived conversation"], ["c1", "conversation"]]);
});
