import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { mountInversion, readAssimilated, readFit } = await import("../dist/src/panel-inversion.js");

/*
 * The inversion panel, against replies that leave something out.
 *
 * It had no tests, and it read reply fields raw where it rendered them. An omitted field did one of
 * three wrong things depending on where it landed: a missing array threw after the answer began
 * rendering and the catch replaced a good fit with "The fit could not be run"; a missing `consistent`
 * rendered a red INCONSISTENT because undefined is falsy, a verdict against the data nothing in the
 * reply made; a missing `gain` printed "gain NaN%".
 */
const context = { instanceID: "inversion", params: {}, run: null, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams() {}, reveal() {} };
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const read = (node) => every(node).map((n) => n.textContent ?? "").join(" ").replace(/\s+/g, " ");
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };
const submit = (body) => {
  const form = every(body).find((n) => n.tagName === "form");
  for (const run of form.listeners.get("submit") ?? []) run({ preventDefault() {} });
};
const press = (body, text) => {
  const button = every(body).find((n) => n.tagName === "button" && n.textContent === text);
  for (const run of button.listeners.get("click") ?? []) run({});
};

test("an omitted consistency is not stated, and is never read as inconsistent", () => {
  assert.equal(readAssimilated({ state: { value: 1, sigma: 1 }, innovation: 1, gain: 0.5, because: "" }).consistent, null);
  assert.equal(readAssimilated({ consistent: false }).consistent, false, "an explicit false is still false");
});

test("folding in a measurement from a reply that leaves fields out keeps the answer", async () => {
  const body = document.createElement("div");
  const handle = mountInversion(body, {
    fit: async () => ({ code: "unused", message: "" }),
    // No `consistent`, no `gain`, no `innovation`.
    assimilate: async () => ({ state: { value: 2550, sigma: 22 }, because: "folded in" }),
  }, context);
  press(body, "Fold in one measurement");
  submit(body);
  await settle();
  const shown = read(body);
  assert.doesNotMatch(shown, /could not be folded in/, "the answer was thrown away");
  assert.doesNotMatch(shown, /INCONSISTENT/, "an omitted verdict was rendered as inconsistent");
  assert.match(shown, /CONSISTENCY NOT STATED/);
  assert.doesNotMatch(shown, /NaN/, "an omitted gain was printed as NaN");
  assert.equal(handle.subtitle(), "consistency not stated");
});

test("a fit whose reply omits its uncertainty and resolution still renders", async () => {
  assert.deepEqual(readFit({ parameters: [1] }).uncertainty, []);
  const body = document.createElement("div");
  mountInversion(body, {
    fit: async () => ({ parameters: [2500], chiSquared: 1, degreesOfFreedom: 2, unconstrained: [], tradeoffs: [], damping: null, says: "fitted" }),
  }, context);
  submit(body);
  await settle();
  const shown = read(body);
  assert.doesNotMatch(shown, /could not be run/, "a missing array threw and the fit was replaced with an error");
  assert.match(shown, /no uncertainty reported/);
  assert.match(shown, /RESOLUTION NOT REPORTED/);
});

test("a parameter the fit did not return keeps its place, and nothing is computed from it", async () => {
  // It became NaN: "p1 NaN ± 3.00 50% FROM THE DATA", and residuals worked out from NaN. Filtering the
  // gap instead would have printed p2's value under the name p1.
  assert.deepEqual(readFit({ parameters: [5, null, 7] }).parameters, [5, null, 7]);
  const body = document.createElement("div");
  mountInversion(body, {
    fit: async () => ({
      parameters: [5, null, 7], uncertainty: [1, 3, 1], resolution: [0.9, 0.5, 0.9], reduced: 1,
      unconstrained: [], tradeoffs: [], damping: null, says: "fitted",
    }),
  }, context);
  submit(body);
  await settle();
  const lines = every(body).filter((n) => n.className === "inv-param").map(read);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /p0 5\.0000/);
  assert.match(lines[1], /p1 not returned by the fit/);
  assert.match(lines[2], /p2 7\.0000/, "the parameters after a gap were renumbered");
  const shown = read(body);
  assert.doesNotMatch(shown, /NaN/);
  assert.doesNotMatch(shown, /within ±1/, "residuals were computed with a parameter the fit did not return");
});

test("a trade-off without the parameters it relates is counted, not printed as pundefined", async () => {
  // This fit is complete, so its residuals are drawn; the fixture has no canvas to draw them on.
  const create = document.createElement;
  document.createElement = (tag) => Object.assign(create(tag), tag === "canvas" ? { getContext: () => null } : {});
  const read1 = readFit({ parameters: [1, 2], tradeoffs: [{ b: 1, correlation: 0.9 }, { a: 0, b: 1, correlation: -0.95 }] });
  assert.deepEqual(read1.tradeoffs, [{ a: 0, b: 1, correlation: -0.95 }]);
  assert.equal(read1.unreadableTradeoffs, 1);
  const body = document.createElement("div");
  mountInversion(body, {
    fit: async () => ({
      parameters: [1, 2], uncertainty: [1, 1], resolution: [0.4, 0.4], reduced: 1, unconstrained: [],
      tradeoffs: [{ b: 1, correlation: 0.9 }, { a: 0, b: 1, correlation: -0.95 }], damping: null, says: "fitted",
    }),
  }, context);
  submit(body);
  await settle();
  const shown = read(body);
  assert.doesNotMatch(shown, /undefined/);
  assert.match(shown, /p0 and p1 move together \(correlation -0\.95\)/);
  assert.match(shown, /One trade-off came without the two parameters and correlation/);
  document.createElement = create;
});
