import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { mountHypotheses } = await import("../dist/src/panel-hypotheses.js");

/*
 * The hypotheses panel, against a reply that leaves out a posterior or the unlisted share.
 *
 * An explanation returned without its `posterior` was filtered out, so the bars left behind read as
 * the whole set; and an omitted `remainder` removed the "explanations nobody listed" bar — 24% of the
 * belief — from a set the reader had said was not exhaustive.
 */

const context = { instanceID: "hypotheses", params: {}, run: null, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams() {}, reveal() {} };
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const read = (node) => every(node).map((n) => n.textContent ?? "").join(" ").replace(/\s+/g, " ");
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };

async function believe(reply, { exhaustive = false } = {}) {
  const body = document.createElement("div");
  const handle = mountHypotheses(body, { believe: async () => reply }, context);
  const tick = every(body).find((n) => n.tagName === "input" && n.type === "checkbox");
  tick.checked = exhaustive;
  const form = every(body).find((n) => n.tagName === "form");
  for (const run of form.listeners.get("submit") ?? []) run({ preventDefault() {} });
  await settle();
  return { shown: read(body), handle };
}

test("an explanation returned without its posterior is listed and said to be missing", async () => {
  const { shown } = await believe({
    posteriors: [
      { id: "h1", statement: "a fault seals the trap", prior: 0.5, posterior: 0.7, movedBy: 1.4, because: "" },
      { id: "h2", statement: "the seal is stratigraphic", prior: 0.3, movedBy: 1, because: "" },
    ],
    remainder: 0.1, says: "updated",
  });
  assert.match(shown, /a fault seals the trap .*70%/);
  assert.match(shown, /the seal is stratigraphic POSTERIOR NOT RETURNED/, "an explanation vanished from the set");
});

test("a set sent as not exhaustive that comes back without its unlisted share says so", async () => {
  const posteriors = [{ id: "h1", statement: "a fault seals the trap", prior: 0.5, posterior: 0.76, movedBy: 1.5, because: "" }];
  const open = await believe({ posteriors, says: "updated" }, { exhaustive: false });
  assert.match(open.shown, /did not say how much belief is left for explanations nobody listed/);
  const closed = await believe({ posteriors, says: "updated" }, { exhaustive: true });
  assert.doesNotMatch(closed.shown, /did not say how much belief is left/);
  const stated = await believe({ posteriors, remainder: 0.24, says: "updated" }, { exhaustive: false });
  assert.match(stated.shown, /explanations nobody listed .*24%/);
});
