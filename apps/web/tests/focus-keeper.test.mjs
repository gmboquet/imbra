import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { describeFocus, findEquivalent } = await import("../dist/src/focus-keeper.js");

/*
 * Which control, after a redraw, is the one that had focus before it.
 *
 * Watched in the running app: the ten-second refresh replaced a focused starter button in the chat, a
 * "Correct" button in Settings and the Library's "all 533", and focus fell to the page body each time.
 * The browser wiring is checked in the running app; this is the part that decides where focus goes.
 */

const el = (tag, { id, text, data = {}, attrs = {} } = {}, ...children) => {
  const node = new FakeElement(tag);
  if (id) node.id = id;
  if (text !== undefined) node.textContent = text;
  Object.assign(node.dataset, data);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children);
  return node;
};

const settings = () => el("main", {},
  el("section", { id: "stored-claims" },
    el("ul", {},
      el("li", {}, el("button", { text: "Correct", data: { correct: "claim-1" } })),
      el("li", {}, el("button", { text: "Correct", data: { correct: "claim-2" } })),
      el("li", {}, el("button", { text: "Correct", data: { correct: "claim-3" } })))));

test("a redrawn list gives back the button that stands where the focused one stood", () => {
  const before = settings();
  const focused = before.children[0].children[0].children[1].children[0];
  const mark = describeFocus(focused, before);
  assert.equal(mark.anchorID, "stored-claims");

  const after = settings();
  const found = findEquivalent(after, mark);
  assert.equal(found.dataset.correct, "claim-2", "focus went to a different claim's button");
});

test("identical controls are told apart by position, and a shorter list gives the nearest", () => {
  const list = (n) => el("div", { id: "tasks" }, ...Array.from({ length: n }, () => el("button", { text: "remove" })));
  const before = list(3);
  const mark = describeFocus(before.children[2], before);
  assert.equal(mark.index, 2);
  const same = list(3);
  assert.equal(findEquivalent(same, mark), same.children[2]);
  const shorter = list(2);
  assert.equal(findEquivalent(shorter, mark), shorter.children[1], "after the last row went, focus did not land on the row before it");
});

test("a control that is gone, hidden or disabled is not given focus", () => {
  const page = (id, button) => el("main", {}, el("div", { id }, button));
  const before = page("facets", el("button", { text: "all 533" }));
  const mark = describeFocus(before.children[0].children[0], before);
  assert.equal(findEquivalent(page("facets", el("button", { text: "all 12" })), mark), null,
    "focus went to a control that says something else");
  const hidden = page("facets", el("button", { text: "all 533" }));
  hidden.children[0].children[0].hidden = true;
  assert.equal(findEquivalent(hidden, mark), null);
  const disabled = page("facets", el("button", { text: "all 533" }));
  disabled.children[0].children[0].disabled = true;
  assert.equal(findEquivalent(disabled, mark), null);
  assert.equal(findEquivalent(page("elsewhere", el("button", { text: "all 533" })), mark), null,
    "focus was placed outside the part of the page it came from");
});

test("an input is found again by what names it, since it has no text", () => {
  const form = () => el("form", { id: "plan" }, el("input", { attrs: { placeholder: "task title", type: "text" } }));
  const before = form();
  const mark = describeFocus(before.children[0], before);
  const after = form();
  assert.equal(findEquivalent(after, mark), after.children[0]);
});
