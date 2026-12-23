import assert from "node:assert/strict";
import test from "node:test";

import {
  addToProject,
  derivedTitle,
  filterConversations,
  orderConversations,
  projectDeletionEffect,
  removeFromProject,
  unreadSummary,
} from "../dist/src/conversations.js";

const agent = (name) => ({ kind: "agent", id: name, displayName: name });
const convo = (over = {}) => ({
  id: "c1",
  title: "a conversation",
  participants: [agent("slide_maker")],
  projectIds: [],
  updatedAt: "2026-01-01T00:00:00.000Z",
  unread: 0,
  waiting: 0,
  ...over,
});

// A blocked run is not news. It sits there until answered, and burying it is how one waits overnight.
test("anything waiting on a person outranks anything newer", () => {
  const ordered = orderConversations([
    convo({ id: "new", updatedAt: "2026-06-01T00:00:00.000Z" }),
    convo({ id: "blocked", updatedAt: "2026-01-01T00:00:00.000Z", waiting: 1 }),
  ]);
  assert.deepEqual(ordered.map((c) => c.id), ["blocked", "new"]);
});

test("everything else is by recency", () => {
  const ordered = orderConversations([
    convo({ id: "old", updatedAt: "2026-01-01T00:00:00.000Z" }),
    convo({ id: "newer", updatedAt: "2026-06-01T00:00:00.000Z" }),
  ]);
  assert.deepEqual(ordered.map((c) => c.id), ["newer", "old"]);
});

test("ordering does not mutate what it was given", () => {
  const input = [convo({ id: "a" }), convo({ id: "b", waiting: 1 })];
  orderConversations(input);
  assert.deepEqual(input.map((c) => c.id), ["a", "b"]);
});

// -------------------------------------------------------------------------------- many-to-many

// A history filed in one place is one somebody cannot find from the other two.
test("a conversation can be in several projects at once", () => {
  let c = convo();
  c = addToProject(c, "client-x");
  c = addToProject(c, "q3");
  assert.deepEqual(c.projectIds, ["client-x", "q3"]);
  assert.equal(filterConversations([c], { projectId: "client-x" }).length, 1);
  assert.equal(filterConversations([c], { projectId: "q3" }).length, 1);
});

test("adding twice is the same as adding once", () => {
  const once = addToProject(convo(), "p");
  assert.deepEqual(addToProject(once, "p").projectIds, ["p"]);
});

test("removing one project leaves the others", () => {
  const c = removeFromProject(convo({ projectIds: ["a", "b"] }), "a");
  assert.deepEqual(c.projectIds, ["b"]);
});

test("a conversation in no project is still in the full list", () => {
  const c = removeFromProject(convo({ projectIds: ["a"] }), "a");
  assert.equal(filterConversations([c]).length, 1);
});

// ------------------------------------------------------------------------------------ finding

// "The one where I asked the slide maker" is how people look, and the title may never say that.
test("search covers participants, not only titles", () => {
  const c = convo({ title: "untitled", participants: [agent("slide_maker")] });
  assert.equal(filterConversations([c], { query: "slide" }).length, 1);
  assert.equal(filterConversations([c], { query: "untitled" }).length, 1);
  assert.equal(filterConversations([c], { query: "nothing" }).length, 0);
});

test("archived conversations are hidden unless asked for", () => {
  const c = convo({ archivedAt: "2026-02-01T00:00:00.000Z" });
  assert.equal(filterConversations([c]).length, 0);
  assert.equal(filterConversations([c], { includeArchived: true }).length, 1);
});

// ----------------------------------------------------------------------------------- deleting

// People hesitate over exactly this, and hesitating either avoid tidying or delete believing wrongly.
test("deleting a topic says plainly that it keeps the conversations", () => {
  const conversations = [convo({ id: "a", projectIds: ["p"] }), convo({ id: "b", projectIds: ["p", "q"] })];
  const effect = projectDeletionEffect("p", conversations);
  assert.match(effect, /2 conversations stay exactly as they are/);
  assert.match(effect, /1 of them is in no other topic/);
});

test("a topic holding one conversation is described as one", () => {
  // Read at the moment of deciding, so it has to read as a sentence.
  assert.equal(
    projectDeletionEffect("p", [convo({ id: "a", projectIds: ["p"] })]),
    "1 conversation stays exactly as it is; only this label goes. It is in no other topic, so it will only be findable in the full list.",
  );
  assert.match(projectDeletionEffect("p", [convo({ id: "a", projectIds: ["p", "q"] })]), /It is in another topic as well\.$/);
});

test("a topic holding nothing says so", () => {
  assert.match(projectDeletionEffect("p", [convo()]), /No conversations are in this topic/);
});

// -------------------------------------------------------------------------------------- names

test("an unnamed conversation is titled by what was first said", () => {
  assert.equal(derivedTitle("  build   the deck  ", []), "build the deck");
});

test("a long opening is cut on a word boundary", () => {
  const title = derivedTitle("please build the quarterly deck covering revenue and churn for the board", []);
  assert.ok(title.length <= 49, title);
  assert.ok(title.endsWith("…"));
  assert.ok(!/\s…$/.test(title), "no dangling space before the ellipsis");
});

test("with nothing said yet, the participants name it", () => {
  assert.equal(derivedTitle("", [agent("slide_maker"), agent("auditor")]), "slide_maker, auditor");
  assert.equal(derivedTitle("", []), "New conversation");
});

// Five decisions in one conversation is a different situation from one in each of five.
test("the summary keeps decisions and conversations-with-decisions apart", () => {
  const summary = unreadSummary([
    convo({ id: "a", unread: 3, waiting: 5 }),
    convo({ id: "b", unread: 1, waiting: 0 }),
    convo({ id: "c", waiting: 9, archivedAt: "2026-02-01T00:00:00.000Z" }),
  ]);
  assert.deepEqual(summary, { unread: 4, waiting: 5, conversationsWaiting: 1, conversationsUnread: 2 });
  // With the archive on screen, its rows are counted beside the rows they sit next to.
  const shown = unreadSummary([
    convo({ id: "a", unread: 3, waiting: 5 }),
    convo({ id: "c", waiting: 9, archivedAt: "2026-02-01T00:00:00.000Z" }),
  ], true);
  assert.equal(shown.conversationsWaiting, 2);
});
