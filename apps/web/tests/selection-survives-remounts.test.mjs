import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
globalThis.window ??= {};
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};
window.dispatchEvent ??= () => true;
Object.defineProperty(FakeElement.prototype, "options", {
  get() { return (this.children ?? []).filter((child) => child.tagName === "option"); },
  configurable: true,
});

const { mountWorkbench } = await import("../dist/src/workbench-view.js");
const { readResearchRun } = await import("../dist/src/research-run.js");

/*
 * A selection that still stands, after the things that rebuild what shows it.
 *
 * The verification pass found the pinned progress strip remounted when new records were applied and
 * told of no selection: call-5 marked, records applied, the strip unmarked while the bus still said
 * call-5. And in the guided view the only way to clear a selection was Escape: the bar with "clear" on it
 * belongs to the panel view and is hidden there.
 */

const recorded = JSON.parse(readFileSync(new URL("../../reference-fixtures/research-run.reference.json", import.meta.url), "utf8"));
const run = readResearchRun(recorded, "run-reference");
// The same run with one more call recorded, which is what applying new records brings.
const grown = readResearchRun({ ...recorded, chain: [...recorded.chain, { call_id: "call-extra", n: recorded.chain.length + 1, tool: "note", ok: true }] }, "run-reference");
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];

function mount() {
  const root = new FakeElement("div");
  root.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600, top: 0, left: 0 });
  const workbench = mountWorkbench(root, {
    run, problem: null, program: null, principals: [], addressable: [], workspace: `remounts-${Math.random()}`, projectRoot: null,
  });
  return { root, workbench };
}

test("the progress strip keeps its mark when new records are applied", () => {
  const { root, workbench } = mount();
  const callID = run.calls.find((call) => call.callID)?.callID;
  assert.ok(callID, "the fixture run has no calls, so nothing is tested");
  workbench.bus.publish({ kind: "call", callID }, "chain");
  const marked = () => every(root).filter((n) => String(n.className).split(/\s+/).includes("is-selected")).length;
  assert.ok(marked() > 0, "the strip never marked the selected call, so nothing is tested");

  // New records arrive, and the reader applies them.
  workbench.updateRun(grown, null);
  const apply = every(root).find((n) => n.tagName === "button" && String(n.className).includes("rw-update-button"));
  assert.ok(apply, "no way to apply new records, so nothing is tested");
  const stripBefore = every(root).find((n) => String(n.className).includes("wb-progress-strip") || n.dataset?.strip === "true");
  for (const handler of apply.listeners.get("click") ?? []) handler({});
  assert.equal(workbench.bus.selection?.callID, callID);
  assert.ok(marked() > 0, "the remounted strip dropped the mark while the selection still stood");
  workbench.destroy();
});

test("the guided view offers a clear control beside the selection it shows", () => {
  const { root, workbench } = mount();
  const callID = run.calls.find((call) => call.callID)?.callID;
  workbench.bus.publish({ kind: "call", callID }, "chain");
  const clear = every(root).find((n) => String(n.className).includes("rw-clear-selection"));
  assert.ok(clear, "the guided view showed a selection with no visible way to clear it");
  for (const handler of clear.listeners.get("click") ?? []) handler({});
  assert.equal(workbench.bus.selection, null);
  workbench.destroy();
});
