import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { mountReproducibility } = await import("../dist/src/panel-reproducibility.js");

/*
 * The re-run answer, against replies that leave out their run list or a verdict.
 *
 * An omitted `ran` read as an empty list and headlined "0 NOT TESTABLE BY RE-RUNNING" over "3 asked
 * for and 0 came back"; an entry with no `verdict` was dropped, so a result that ran was counted as one
 * that never came back.
 */

const context = { instanceID: "repro", params: {}, run: null, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams() {}, reveal() {} };
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const read = (node) => every(node).map((n) => n.textContent ?? "").join(" ").replace(/\s+/g, " ");
const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); };
const derivations = async () => ({
  because: "3 results record what made them.", count: 3,
  derivations: ["a", "b", "c"].map((ref) => ({ outputRef: `sha256:${ref}`, operator: "decode", operatorVersion: "1" })),
});

async function rerun(reply) {
  const body = document.createElement("div");
  const handle = mountReproducibility(body, { derivations, rerun: async () => reply }, context);
  await settle();
  const go = every(body).find((n) => n.tagName === "button" && /^Re-run/.test(n.textContent));
  assert.ok(go, "no re-run button, so nothing is tested");
  for (const run of go.listeners.get("click") ?? []) run({});
  await settle();
  return { shown: read(body), handle };
}

test("a reply with no list of what ran gives no verdict about the batch", async () => {
  const { shown, handle } = await rerun({ says: "done" });
  assert.doesNotMatch(shown, /NOT TESTABLE BY RE-RUNNING/, "a missing list was read as every result untestable");
  assert.doesNotMatch(shown, /came back/);
  assert.match(shown, /NO RUNS RETURNED/);
  assert.equal(handle.subtitle(), "no runs returned");
});

test("a result that ran without a verdict is counted as run, and as unstated rather than untestable", async () => {
  const { shown, handle } = await rerun({ says: "done", ran: [
    { outputRef: "sha256:a", verdict: "reproduced" },
    { outputRef: "sha256:b" },
    { outputRef: "sha256:c" },
  ] });
  assert.doesNotMatch(shown, /came back, so/, "results without a verdict were counted as never having come back");
  assert.match(shown, /2 WITHOUT A VERDICT/);
  assert.match(shown, /2 verdict not stated/);
  assert.equal(handle.subtitle(), "2 without a verdict");
});
