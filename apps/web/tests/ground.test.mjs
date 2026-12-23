import assert from "node:assert/strict";
import test from "node:test";

import { ENOUGH_NAMES, canFit, fitLine, readGroundBinding, renderGround } from "../dist/src/ground.js";
import { installFakeDOM } from "./dom-fixture.mjs";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}
const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");

const binding = (over = {}) => readGroundBinding({
  fitted: false, pairs: 0, recall_at_1: null, chance: null,
  verdict: "v", fitted_at: null, sheets: 0, tiles: 0, names: 0, ...over,
});

/*
 * The daemon claimed "with a map fitted here" whenever an embedding model was installed. The module
 * that fits them was imported by nothing but its own test, so no map had ever been fitted anywhere.
 */
test("a daemon that fits nothing is not a daemon whose fit failed", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderGround(host, readGroundBinding(undefined));
  assert.match(text(host), /does not fit maps between modalities/);
});

test("which half is missing is what the reader is told", () => {
  // A sheet and a tile are both ordinary things to be missing, and which one decides what to do next.
  assert.match(canFit(binding()).because, /Nothing georeferenced has been read in yet/);
  assert.match(canFit(binding({ sheets: 2 })).because, /no measurement tile/);
  assert.match(canFit(binding({ tiles: 1 })).because, /no sheet whose names can be read/);
  for (const b of [binding(), binding({ sheets: 2 }), binding({ tiles: 1 })]) {
    assert.equal(canFit(b).ok, false);
  }
});

test("too few names says how few, against how many are needed", () => {
  const short = canFit(binding({ sheets: 1, tiles: 1, names: 7 }));
  assert.equal(short.ok, false);
  assert.match(short.because, /7 legible names over ground a tile covers, against the 40 needed/);
  assert.equal(canFit(binding({ sheets: 1, tiles: 1, names: ENOUGH_NAMES })).ok, true);
});

test("the button is dead when pressing it is already known to fail", () => {
  // A button that runs for a minute to report a shortage the app could have named immediately wastes
  // somebody's time twice.
  installFakeDOM();
  const cannot = document.createElement("div");
  renderGround(cannot, binding({ sheets: 1, tiles: 1, names: 7 }));
  assert.equal(collect(cannot, (n) => n.dataset?.fitGround === "true")[0].disabled, true);

  const can = document.createElement("div");
  renderGround(can, binding({ sheets: 1, tiles: 1, names: 56 }));
  const button = collect(can, (n) => n.dataset?.fitGround === "true")[0];
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "Fit a map");
});

test("a fitted map is judged against chance, not on its percentage alone", () => {
  // 24% sounds poor and is four times chance when there are seventeen candidates. The comparison is
  // the fact; the percentage on its own is a number people misread in the pessimistic direction.
  const line = fitLine(binding({ fitted: true, pairs: 39, recall_at_1: 0.2353, chance: 0.0588 }));
  assert.match(line, /Fitted on 39 pairs/);
  assert.match(line, /24% of the places it was never shown/);
  assert.match(line, /6% by chance/);
  assert.match(line, /4\.0 times better/);
});

test("an unfitted panel shows the daemon's own reason rather than inventing one", () => {
  const b = binding({ verdict: "56 legible names sit on a sheet over ground a measurement tile covers." });
  assert.equal(fitLine(b), "56 legible names sit on a sheet over ground a measurement tile covers.");
});

test("a fitted panel offers to fit again, and marks itself fitted", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderGround(host, binding({
    fitted: true, pairs: 39, recall_at_1: 0.2353, chance: 0.0588,
    fitted_at: "2026-09-06T06:34:58.446Z", sheets: 2, tiles: 1, names: 56,
  }));
  assert.equal(collect(host, (n) => n.dataset?.ground === "fitted").length, 1);
  assert.equal(collect(host, (n) => n.dataset?.fitGround === "true")[0].textContent, "Fit it again");
  assert.match(text(host), /Fitted 2026-09-06/);
  // Both halves are counted on screen before anything is pressed.
  assert.match(text(host), /1 measurement tile, 2 sheets with legible names, 56 names/);
});

test("a malformed extension is read as nothing fitted, never as a fit", () => {
  for (const raw of [null, 42, "fitted", []]) {
    const read = readGroundBinding(raw);
    if (read === null) continue;
    assert.equal(read.fitted, false);
    assert.equal(read.recallAt1, null);
  }
  assert.equal(readGroundBinding({ fitted: "yes" })?.fitted, false, "only true means fitted");
});
