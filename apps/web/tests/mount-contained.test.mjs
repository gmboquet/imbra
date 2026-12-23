import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { mountContained } = await import("../dist/src/panel-frame.js");

/*
 * Panels mounted outside the dock, contained the way the dock contains its own.
 *
 * In the guided workbench a panel whose mount threw made the Data stage click throw and left the stage
 * empty; one whose react threw escaped `bus.publish`, so later subscribers never heard the selection;
 * one whose destroy threw made leaving the workbench throw.
 */

const read = (node) => [node.textContent ?? "", ...(node.children ?? []).map(read)].join(" ");

test("a mount that throws leaves a named failure in the body and an inert handle", () => {
  const body = document.createElement("div");
  let handle;
  assert.doesNotThrow(() => { handle = mountContained("Seismic", body, () => { throw new RangeError("too many arguments"); }); });
  assert.match(read(body), /The Seismic panel stopped working\./);
  assert.match(read(body), /too many arguments/);
  assert.equal(handle.subtitle(), "stopped working");
  assert.equal(handle.react, undefined, "a panel that never mounted offered to react");
  assert.doesNotThrow(() => handle.destroy());
});

test("a react that throws is said once and not called again; the panel's other methods stop too", () => {
  const body = document.createElement("div");
  let reacted = 0;
  const handle = mountContained("Chain", body, () => ({
    subtitle: () => "3 calls",
    react() { reacted += 1; throw new Error("bad selection"); },
    resize() { throw new Error("never reached"); },
  }));
  assert.equal(handle.subtitle(), "3 calls");
  assert.doesNotThrow(() => handle.react({ kind: "call", callID: "c" }, "elsewhere"));
  assert.doesNotThrow(() => handle.react({ kind: "call", callID: "d" }, "elsewhere"));
  assert.equal(reacted, 1, "a panel that had stopped was called into again");
  assert.match(read(body), /The Chain panel stopped working\..*bad selection/s);
  assert.equal(handle.subtitle(), "stopped working");
  assert.doesNotThrow(() => handle.resize(10, 10));
});

test("destroy is still attempted after a failure, and its own throw is swallowed", () => {
  const body = document.createElement("div");
  let destroyed = 0;
  const handle = mountContained("Map", body, () => ({
    subtitle: () => { throw new Error("subtitle"); },
    destroy() { destroyed += 1; throw new Error("destroy"); },
  }));
  assert.equal(handle.subtitle(), "stopped working");
  assert.doesNotThrow(() => handle.destroy());
  assert.equal(destroyed, 1, "a failed panel was not released");
});

test("a panel without a compact form is not given one", () => {
  const handle = mountContained("Plain", document.createElement("div"), () => ({ subtitle: () => "" }));
  assert.equal(handle.compact, undefined);
  assert.equal(handle.resize, undefined);
});
