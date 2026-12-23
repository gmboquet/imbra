import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { SelectionBus, sameSelection, sourceOf } = await import("../dist/src/selection.js");

/*
 * A selection says where; its source says which version of what, and what was done to it on the way.
 *
 * The distinction these tests defend: the same four numbers under two evidence revisions are two
 * different scientific statements. A bus that treated them as one would leave every panel showing a
 * reading of a revision nobody is looking at any more, and nothing on screen would say so.
 */

const box = (source) => ({ kind: "region", bbox: [1, 2, 3, 4], crs: "EPSG:4326", ...(source ? { source } : {}) });
const at = (revision) => ({ artifactID: "case-7", revision, through: ["OGC longitude-first to latitude-first"] });

test("the same box under a different revision is a different selection", () => {
  assert.equal(sameSelection(box(at("D0")), box(at("D0+D1"))), false);
});

test("the same box under the same revision is the same selection", () => {
  assert.equal(sameSelection(box(at("D0")), box(at("D0"))), true);
});

test("a stated revision and an unstated one are not the same selection", () => {
  // Unstated is unknown, never "current": the whole point of carrying the field.
  assert.equal(sameSelection(box(at(null)), box(at("D0"))), false);
  assert.equal(sameSelection(box(), box(at(null))), false);
});

test("a box that changed only its transformations is a different selection", () => {
  const converted = { artifactID: "case-7", revision: "D0", through: ["OGC longitude-first to latitude-first"] };
  const raw = { artifactID: "case-7", revision: "D0", through: [] };
  assert.equal(sameSelection(box(converted), box(raw)), false);
});

test("the bus republishes when the evidence moved under an unchanged box", () => {
  /*
   * `publish` suppresses a no-op to stop a stream of scroll-into-view calls. Re-selecting the same
   * extent after a revision is not a no-op, and suppressing it was the failure this guards.
   */
  const bus = new SelectionBus();
  const seen = [];
  bus.subscribe((selection) => seen.push(sourceOf(selection)?.revision ?? null));
  bus.publish(box(at("D0")), "case-bar");
  bus.publish(box(at("D0")), "case-bar");
  bus.publish(box(at("D0+D1")), "case-bar");
  assert.deepEqual(seen, ["D0", "D0+D1"]);
});

test("a selection published without a source reports none, rather than an empty one", () => {
  assert.equal(sourceOf(box()), null);
  assert.equal(sourceOf(null), null);
});
