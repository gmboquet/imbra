import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { mountCoupled } = await import("../dist/src/panel-coupled.js");

/*
 * The model-joins panel, against a reply whose findings are not all well formed.
 *
 * A finding with no `severity` was filtered out before anything counted it, so a reply whose only
 * finding forgot to grade itself headlined a green JOINS SOUND over a system the check had found
 * something wrong with.
 */

const context = { instanceID: "coupled", params: {}, run: null, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams() {}, reveal() {} };
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const read = (node) => every(node).map((n) => n.textContent ?? "").join(" ").replace(/\s+/g, " ");
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };

async function check(reply) {
  const body = document.createElement("div");
  const handle = mountCoupled(body, { check: async () => reply }, context);
  const form = every(body).find((n) => n.tagName === "form");
  for (const run of form.listeners.get("submit") ?? []) run({ preventDefault() {} });
  await settle();
  return { shown: read(body), handle };
}

test("a finding that did not grade itself is shown and counted, never read as sound", async () => {
  const { shown } = await check({
    findings: [{ couplingID: "c1", problem: "units", because: "bar is read as psi" }],
    loops: [], openLoops: [], says: "checked",
  });
  assert.doesNotMatch(shown, /JOINS SOUND/, "an ungraded finding vanished and the joins were called sound");
  assert.match(shown, /1 OF UNSTATED WEIGHT/);
  assert.match(shown, /c1 WEIGHT NOT STATED bar is read as psi/);
});

test("findings that cannot be read at all are said to be there", async () => {
  const { shown } = await check({ findings: [null, "units"], loops: [], openLoops: [], says: "checked" });
  assert.doesNotMatch(shown, /JOINS SOUND/);
  assert.match(shown, /FINDINGS UNREADABLE/);
  assert.match(shown, /2 findings in the reply could not be read/);
});

test("a reply with no findings and no open loops is still sound", async () => {
  const { shown } = await check({ findings: [], loops: [], openLoops: [], says: "checked" });
  assert.match(shown, /JOINS SOUND/);
});
