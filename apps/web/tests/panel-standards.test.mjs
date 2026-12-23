import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { mountStandards } = await import("../dist/src/panel-standards.js");

/*
 * Whether two values may be compared, against a reply that does not say.
 *
 * An omitted `comparable` was falsy, so the panel answered "not comparable" — warning tone, and the
 * note about unrecorded changes between versions — about two values the reply had passed no judgement on.
 */

const context = { instanceID: "standards", params: {}, run: null, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams() {}, reveal() {} };
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const read = (node) => every(node).map((n) => n.textContent ?? "").join(" ").replace(/\s+/g, " ");
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };

async function compare(reply) {
  const body = document.createElement("div");
  const handle = mountStandards(body, { comparable: async () => reply }, context);
  const form = every(body).find((n) => n.tagName === "form");
  for (const run of form.listeners.get("submit") ?? []) run({ preventDefault() {} });
  await settle();
  return { shown: read(body), handle };
}

test("a reply that does not say whether they are comparable is not read as saying they are not", async () => {
  const { shown, handle } = await compare({ reason: "different_version", changes: [], says: "compared" });
  assert.match(shown, /COMPARABILITY NOT STATED/);
  assert.doesNotMatch(shown, /DIFFERENT VERSIONS OF THE SAME FORMULA/);
  assert.doesNotMatch(shown, /how far apart they are is unknown/, "a note that follows only a not-comparable answer was shown");
  assert.equal(handle.subtitle(), "comparability not stated");
});

test("an explicit answer either way still reads as the answer", async () => {
  const no = await compare({ comparable: false, reason: "different_version", changes: [], says: "compared" });
  assert.match(no.shown, /DIFFERENT VERSIONS OF THE SAME FORMULA/);
  assert.match(no.shown, /how far apart they are is unknown/);
  const yes = await compare({ comparable: true, reason: "same_version", changes: [], says: "compared" });
  assert.equal(yes.handle.subtitle(), "comparable");
});
