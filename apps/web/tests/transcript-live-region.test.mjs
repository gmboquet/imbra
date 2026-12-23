import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { renderMessengerView } = await import("../dist/src/messenger-view.js");
const { patchChildren, sameElement } = await import("../dist/src/dom-patch.js");

/*
 * The transcript is a live region, and a redraw with nothing new in it is not news.
 *
 * It was put back with `replaceChildren` on every refresh, so a screen reader was handed the whole
 * conversation as removed and re-added every few seconds: idle for thirty-one seconds, three batches and
 * 1,251 characters, with nothing said.
 */

const post = (id, author, summary, at) => ({
  postId: id, author, kind: author === "you" ? "draft_problem" : "system",
  eventType: author === "you" ? "problem.submitted" : "assistant_text",
  summary, occurredAt: at, problemId: null, parentProblemId: null, addressedTo: null, status: null, subjectId: "run-1",
});
const thread = (posts) => [{ problemId: null, posts, replies: [] }];

function watch(node) {
  const changes = [];
  const wrap = (element) => {
    for (const method of ["append", "replaceChildren", "before", "remove"]) {
      const original = element[method].bind(element);
      element[method] = (...args) => { changes.push(method); return original(...args); };
    }
  };
  wrap(node);
  return { changes, wrapChildren: () => node.children.forEach(wrap) };
}

test("redrawing an unchanged conversation leaves the transcript untouched", () => {
  const stream = document.createElement("div");
  const posts = [post("q", "you", "Which basin?", "2026-09-13T00:00:00Z"), post("a", "assistant", "The Cobalt Basin.", "2026-09-13T00:00:05Z")];
  renderMessengerView(stream, thread(posts), [], { experience: "simple" });
  const before = [...stream.children];
  const { changes } = watch(stream);
  renderMessengerView(stream, thread(posts), [], { experience: "simple" });
  assert.deepEqual(changes, [], "an idle redraw replaced the transcript");
  assert.deepEqual([...stream.children], before);
});

test("a new message is added, and the messages already shown stay where they are", () => {
  const stream = document.createElement("div");
  const first = [post("q", "you", "Which basin?", "2026-09-13T00:00:00Z")];
  renderMessengerView(stream, thread(first), [], { experience: "simple" });
  const list = stream.children.find((n) => n.tagName === "ol");
  assert.ok(list, "no message list was drawn");
  const shown = [...list.children];
  renderMessengerView(stream, thread([...first, post("a", "assistant", "The Cobalt Basin.", "2026-09-13T00:00:05Z")]), [], { experience: "simple" });
  const after = stream.children.find((n) => n.tagName === "ol");
  assert.equal(after, list, "the list was swapped for a new one");
  assert.equal(after.children[0], shown[0], "the question already on screen was replaced");
  assert.equal(after.children.length, shown.length + 1);
});

test("elements differing in text, attributes, state or children are not the same", () => {
  const make = (text, extra = () => {}) => { const node = document.createElement("p"); node.textContent = text; extra(node); return node; };
  assert.equal(sameElement(make("a"), make("a")), true);
  assert.equal(sameElement(make("a"), make("b")), false);
  assert.equal(sameElement(make("a", (n) => n.setAttribute("aria-label", "x")), make("a")), false);
  assert.equal(sameElement(make("a", (n) => { n.dataset.state = "ready"; }), make("a")), false);
  assert.equal(sameElement(make("a", (n) => { n.hidden = true; }), make("a")), false);
  const parent = document.createElement("div");
  patchChildren(parent, [make("one"), make("two")]);
  patchChildren(parent, [make("one")]);
  assert.deepEqual(parent.children.map((n) => n.textContent), ["one"]);
});

test("an icon is the same icon, though a browser gives an SVG an object for a class", () => {
  /*
   * `className` on an SVG element is an `SVGAnimatedString`, so two identical icons are never `===` by
   * it and every message holding one was handed over again on each refresh — the reply flickering once
   * a heartbeat. The fixture's elements carry strings, so this stands in for what a browser does.
   */
  const icon = () => {
    const node = document.createElement("svg");
    node.setAttribute("class", "post-icon");
    Object.defineProperty(node, "className", { value: { baseVal: "post-icon", animVal: "post-icon" }, configurable: true });
    return node;
  };
  assert.equal(sameElement(icon(), icon()), true);
  const differing = icon();
  differing.setAttribute("class", "other-icon");
  Object.defineProperty(differing, "className", { value: { baseVal: "other-icon", animVal: "other-icon" }, configurable: true });
  assert.equal(sameElement(icon(), differing), false, "a different class is still a different element");
});
