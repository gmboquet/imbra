import assert from "node:assert/strict";
import test from "node:test";

import { renderConversationHeader, renderConversationList } from "../dist/src/conversation-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}
const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");

/*
 * R10 asks that conversations belong to projects many-to-many and that filtering works over real
 * ones. Every part of that was built -- `projectIds`, the filter bar, the tags, `newProject` and
 * `deleteProject` in the store -- except any way for a person to create a project or put anything in
 * one. Both store functions had zero callers, so the bar could only ever show "All", and the
 * requirement could not be met by a user however complete the machinery beneath it was.
 */
const conv = (id, title, projectIds = []) => ({
  id, title, projectIds, participants: [], unread: 0, waiting: 0,
  updatedAt: "2026-09-07T00:00:00.000Z",
});

test("a first-time list offers a way to make a project, since nothing else can", () => {
  const { FakeElement } = installFakeDOM();
  const host = new FakeElement("div");
  renderConversationList(host, [conv("c1", "One")], { filter: {}, projects: [], activeId: null, readable: new Set(["c1"]) });
  const make = collect(host, (n) => n.dataset?.newProject !== undefined);
  assert.equal(make.length, 1, "with no projects there must still be a way to start one");
  assert.match(make[0].textContent, /Group into a topic/, "and it should say what it is for");
});

/*
 * Filing belongs to the conversation being read, not to the list rows.
 *
 * Filtering to a project hides every conversation that is not already in it, so a control on the rows
 * can only ever take things out -- the one thing nobody needs. Written after building it on the rows
 * first and watching the "Add" button turn out to be unreachable by construction.
 */
test("the open conversation offers to file itself, without repeating its own name", () => {
  const { FakeElement } = installFakeDOM();
  const host = new FakeElement("div");
  renderConversationHeader(host, conv("c1", "Porosity run"), [{ id: "p1", name: "Fieldwork" }]);
  assert.equal(host.hidden, false);
  // No title: the heading above the transcript already carries it, and on a narrow screen the two
  // sat one under the other saying the same words.
  assert.doesNotMatch(text(host), /Porosity run/, "the heading above already names it");
  assert.match(host.getAttribute("aria-label"), /Topics for Porosity run/, "named for a screen reader");
  const file = collect(host, (n) => n.dataset?.file !== undefined)[0];
  assert.ok(file, "and to file it");
  assert.deepEqual(file.children.map((o) => o.textContent), ["+ File under…", "Fieldwork", "New topic…"]);
});

test("a project it is already in is offered as a way out, not a way in twice", () => {
  const { FakeElement } = installFakeDOM();
  const host = new FakeElement("div");
  renderConversationHeader(host, conv("c1", "Porosity run", ["p1"]), [{ id: "p1", name: "Fieldwork" }]);
  const chip = collect(host, (n) => n.dataset?.unfile !== undefined)[0];
  assert.equal(chip.textContent, "Fieldwork");
  assert.match(chip.getAttribute("aria-label"), /Remove Porosity run from Fieldwork/);
  const options = collect(host, (n) => n.dataset?.file !== undefined)[0].children.map((o) => o.textContent);
  assert.deepEqual(options, ["+ File under…", "New topic…"], "already in it, so not offered again");
});

test("with no projects at all it says what the control is for", () => {
  const { FakeElement } = installFakeDOM();
  const host = new FakeElement("div");
  renderConversationHeader(host, conv("c1", "Porosity run"), []);
  const options = collect(host, (n) => n.dataset?.file !== undefined)[0].children.map((o) => o.textContent);
  assert.deepEqual(options, ["+ Group into a topic…", "New topic…"]);
});

test("nothing open shows no header, rather than an empty bar", () => {
  const { FakeElement } = installFakeDOM();
  const host = new FakeElement("div");
  renderConversationHeader(host, undefined, [{ id: "p1", name: "Fieldwork" }]);
  assert.equal(host.hidden, true);
  assert.equal(host.children.length, 0);
});
