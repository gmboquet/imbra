import assert from "node:assert/strict";
import test from "node:test";

import { candidatesFrom } from "../dist/src/completion.js";
import { EMPTY, announceActive, keyFor, moveSelection, renderCompletions, stateFor } from "../dist/src/completion-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

const ALL = candidatesFrom({
  agents: [{ id: "a1", name: "slide_maker", description: "builds decks" }],
  localModels: [{ name: "base3.6:27b", sizeBytes: 17_800_000_000 }],
  remoteModels: [{ name: "open5", provider: "provider-b", configured: true }],
});

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}
const rows = (root) => collect(root, (n) => n.dataset?.index !== undefined);
const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");

// A list appearing over the send key that then lets Enter send is worse than no list at all.
test("Enter selects rather than sending while the box is open", () => {
  assert.equal(keyFor({ key: "Enter" }), "select");
  assert.equal(keyFor({ key: "Tab" }), "select");
  assert.equal(keyFor({ key: "Escape" }), "dismiss");
  assert.equal(keyFor({ key: "ArrowDown" }), "down");
  assert.equal(keyFor({ key: "a" }), null, "anything else belongs to the composer");
});

// Holding Down and stopping silently on the last row reads as a dropped keystroke.
test("the selection wraps at both ends", () => {
  const s = stateFor("", ALL);
  // Two routing modes -- @cheap and @fast, which order the same qualified set by cost and by measured
  // speed -- plus one agent, one local model and one remote.
  assert.equal(s.candidates.length, 5);
  const last = s.candidates.length - 1;
  assert.equal(moveSelection(s, -1).active, last, "up from the first goes to the last");
  assert.equal(moveSelection({ ...s, active: last }, 1).active, 0);
});

test("moving an empty list changes nothing rather than throwing", () => {
  assert.deepEqual(moveSelection(EMPTY, 1), EMPTY);
});

// The list under the caret has changed, so an index into the old one selects something arbitrary.
test("a new query resets the selection to the best match", () => {
  const s = moveSelection(stateFor("", ALL), 2);
  assert.equal(s.active, 2);
  assert.equal(stateFor("sli", ALL).active, 0);
});

test("nothing matching closes the box rather than showing an empty one", () => {
  const s = stateFor("zzzz", ALL);
  assert.equal(s.open, false);
  const { FakeElement } = installFakeDOM();
  const box = new FakeElement("div");
  renderCompletions(box, s, ALL);
  assert.equal(box.hidden, true);
  assert.equal(rows(box).length, 0);
});

test("candidates render grouped, with the heading for each source", () => {
  const { FakeElement } = installFakeDOM();
  const box = new FakeElement("div");
  renderCompletions(box, stateFor("", ALL), ALL);
  const out = text(box);
  for (const heading of ["Agents", "Local models", "Remote models"]) {
    assert.ok(out.includes(heading), `missing ${heading}`);
  }
  assert.equal(rows(box).length, ALL.length);
  assert.equal(box.hidden, false);
});

test("only the active row is selected, and it moves with the selection", () => {
  const { FakeElement } = installFakeDOM();
  const box = new FakeElement("div");
  const s = stateFor("", ALL);
  renderCompletions(box, s, ALL);
  const selection = (n) => rows(box).map((r) => r.getAttribute("aria-selected")).indexOf("true");
  assert.equal(selection(), 0, "the first row is selected to begin with");
  assert.equal(rows(box).filter((r) => r.getAttribute("aria-selected") === "true").length, 1);
  renderCompletions(box, moveSelection(s, 1), ALL);
  assert.equal(selection(), 1, "and the selection moves with it");
  assert.equal(rows(box).filter((r) => r.getAttribute("aria-selected") === "true").length, 1,
    "exactly one, however many candidates there are");
});

/*
 * A remote row says where the model runs, and carries its source so styling can mark it.
 *
 * It used to assert the row reads "billed, leaves this machine", and `completion.test.mjs` now
 * asserts the opposite — that the detail contains no billing claim at all — because this app cannot
 * know the arrangement behind somebody's endpoint: a self-hosted or included-tier model bills
 * nothing, and saying it does is inventing a policy. Where it runs is the part that is always true,
 * and it is what a reader needs to decide whether the text leaves the machine.
 */
test("a remote row says where it runs, and carries its source for styling", () => {
  const { FakeElement } = installFakeDOM();
  const box = new FakeElement("div");
  renderCompletions(box, stateFor("open", ALL), ALL);
  const row = rows(box)[0];
  assert.equal(row.dataset.source, "remote");
  assert.match(text(row), /on another server/);
  assert.doesNotMatch(text(row), /billed|free|costs nothing/);
});

// A collision must show what it will insert, or clicking it does something other than it says.
test("a row shows the text that would be inserted, prefixed only when it must be", () => {
  const { FakeElement } = installFakeDOM();
  const clash = candidatesFrom({
    agents: [{ id: "a", name: "open5", description: "mine" }],
    localModels: [],
    remoteModels: [{ name: "open5", provider: "provider-b", configured: true }],
  });
  const box = new FakeElement("div");
  renderCompletions(box, stateFor("open", clash), clash);
  assert.deepEqual(rows(box).map((r) => r.dataset.insertion).sort(), ["@agent:open5", "@api:open5"]);

  const plain = new FakeElement("div");
  renderCompletions(plain, stateFor("sli", ALL), ALL);
  assert.equal(rows(plain)[0].dataset.insertion, "@slide_maker");
});

test("the textbox names the option Enter would take", () => {
  // The rows carried aria-selected and the textbox carried aria-expanded, but nothing joined them: a
  // screen reader announced that a list had opened and never said which entry was about to be chosen.
  const { FakeElement } = installFakeDOM();
  const input = new FakeElement("textarea");

  announceActive(input, { candidates: [{ name: "cheap" }, { name: "external" }], active: 1, open: true });
  assert.equal(input.getAttribute("aria-activedescendant"), "completion-1");

  // Closed, there is no option to point at, and a stale pointer names a row that is no longer rendered.
  announceActive(input, { candidates: [], active: 0, open: false });
  assert.equal(input.getAttribute("aria-activedescendant"), null);
});
