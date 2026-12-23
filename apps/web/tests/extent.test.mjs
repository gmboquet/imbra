import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { largestOf, peakOf, spanOf } = await import("../dist/src/extent.js");
const { Dock } = await import("../dist/src/dock-view.js");
const { panel, serialiseLayout, split, tabset } = await import("../dist/src/dock.js");
const { SelectionBus } = await import("../dist/src/selection.js");

/*
 * The range of a set of numbers, and what happens to the window when one panel cannot draw.
 *
 * `Math.max(...values)` passes every element as a separate argument and the engine has a limit on how
 * many a call may take. Measured here: 108,542 elements fine, 110,101 throwing. A 240-trace seismic
 * section at 4 ms sampling is 180,000 samples and a 120,000-reading well log is an ordinary one, so
 * this never failed on pathological input — it failed on real input, and passed on every fixture in
 * this repository, which is how it reached an eighth review.
 */

/** Big enough to be past the argument limit, small enough to build quickly. */
const many = (n) => {
  const values = new Array(n);
  for (let i = 0; i < n; i += 1) values[i] = Math.sin(i) * 10;
  return values;
};

test("a range is taken from more values than a call can carry arguments", () => {
  const values = many(180000);
  // The shape being replaced, asserted to still be broken — so this test says why the helper exists
  // rather than merely exercising it.
  assert.throws(() => Math.max(...values), RangeError,
    "the argument limit has moved; this suite's premise needs rechecking");
  const span = spanOf(values);
  assert.ok(span.low < -9.9 && span.high > 9.9, `folded range was ${JSON.stringify(span)}`);
  assert.ok(peakOf(values) > 9.9);
  assert.equal(largestOf(values), span.high);
});

test("no values is null, not negative infinity", () => {
  // `Math.max()` of nothing is -Infinity, and a caller that treats that as a number draws an axis
  // from -∞ to +∞ — which renders as a blank panel rather than as "there was nothing to draw".
  assert.equal(spanOf([]), null);
  assert.equal(peakOf([]), null);
  assert.equal(largestOf([]), null);
});

test("one unreadable sample does not flatten every other one", () => {
  // An Infinity in a reading set makes every real value a flat line against it, which reads as a log
  // that recorded nothing rather than as one bad sample.
  assert.deepEqual(spanOf([1, Infinity, 3]), { low: 1, high: 3 });
  assert.deepEqual(spanOf([1, NaN, -3]), { low: -3, high: 1 });
  assert.equal(peakOf([2, -Infinity, -5]), 5);
  // All unreadable is the same as none: nothing to draw, said as nothing rather than as a number.
  assert.equal(spanOf([NaN, Infinity]), null);
});

test("a single value is a range of zero width, not an absence", () => {
  assert.deepEqual(spanOf([7]), { low: 7, high: 7 });
  assert.equal(peakOf([-7]), 7);
});

test("a panel that throws does not take the workbench with it", () => {
  /*
   * `render()` builds the whole tree and only then calls `replaceChildren`, so a throw from any
   * panel's `mount` escaped before anything was attached: the reader got an empty window rather than
   * one panel saying something went wrong. Driven with the real failure — a seismic section whose
   * sample count exceeded the argument limit — the entire dock went blank.
   */
  const root = document.createElement("div");
  root.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600, top: 0, left: 0 });
  const good = {
    type: "good",
    get name() { return "Good"; },
    minWidth: 1,
    minHeight: 1,
    expresses: [],
    mount(body) {
      body.append(document.createElement("p"));
      return { subtitle: () => "fine" };
    },
  };
  const bad = {
    type: "bad",
    get name() { return "Seismic"; },
    minWidth: 1,
    minHeight: 1,
    expresses: [],
    mount() { throw new RangeError("Maximum call stack size exceeded"); },
  };
  const key = `extent-${Math.random()}`;
  localStorage.setItem(key, serialiseLayout(split("row", tabset([panel("good")]), tabset([panel("bad")]))));

  const dock = new Dock(root, [good, bad], { storageKey: key, bus: new SelectionBus(), run: null });
  const read = (node) => {
    let out = node.textContent ?? "";
    for (const child of node.children ?? []) out += ` ${read(child)}`;
    return out;
  };
  const shown = read(root);
  assert.ok(root.children.length > 0, "the workbench was left empty by one panel");
  assert.match(shown, /fine/, "the panel beside the broken one was lost too");
  // Named, because "something went wrong" is not something a reader can act on and this is the one
  // place that knows which panel it was.
  assert.match(shown, /Seismic panel could not be drawn/);
  assert.match(shown, /Maximum call stack size/, "the reason was swallowed");
  dock.destroy();
});


test("a panel whose subtitle, react or resize throws does not take the dock with it", () => {
  /*
   * Only `mount` was contained. A `subtitle()` that throws made `new Dock()` throw, because render
   * refreshes every subtitle; a `react` that throws escaped `bus.publish` and stopped the panels after
   * it from hearing the selection; a `resize` that throws escaped the dock entirely.
   */
  const box = () => {
    const root = document.createElement("div");
    root.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600, top: 0, left: 0 });
    return root;
  };
  const read = (node) => {
    let out = node.textContent ?? "";
    for (const child of node.children ?? []) out += ` ${read(child)}`;
    return out;
  };
  let heard = 0;
  const listener = {
    type: "listener", get name() { return "Listener"; }, minWidth: 1, minHeight: 1, expresses: ["call"],
    mount(body) { body.append(document.createElement("p")); return { subtitle: () => "fine", react() { heard += 1; } }; },
  };
  const breaks = (where) => ({
    type: `breaks-${where}`, get name() { return `Breaks in ${where}`; }, minWidth: 1, minHeight: 1, expresses: ["call"],
    mount(body) {
      body.append(document.createElement("p"));
      return {
        subtitle: () => { if (where === "subtitle") throw new Error("subtitle blew up"); return "ok"; },
        react: () => { if (where === "react") throw new Error("react blew up"); },
        resize: () => { if (where === "resize") throw new Error("resize blew up"); },
      };
    },
  });

  for (const where of ["subtitle", "react", "resize"]) {
    heard = 0;
    const root = box();
    const bus = new SelectionBus();
    const key = `guard-${where}-${Math.random()}`;
    // The breaking panel is placed FIRST, so a throw that escapes would stop the listener after it.
    localStorage.setItem(key, serialiseLayout(split("row", tabset([panel(`breaks-${where}`)]), tabset([panel("listener")]))));
    let dock;
    assert.doesNotThrow(() => {
      dock = new Dock(root, [breaks(where), listener], { storageKey: key, bus, run: null });
    }, `a throwing ${where} made the dock itself throw`);
    assert.doesNotThrow(() => bus.publish({ kind: "call", callID: "c-1" }, "elsewhere"),
      `a throwing ${where} escaped a selection`);
    assert.doesNotThrow(() => dock.updateRun(null), `a throwing ${where} escaped a re-render`);
    const shown = read(root);
    assert.match(shown, /fine/, `the listener beside a throwing ${where} was lost`);
    if (where === "react") assert.ok(heard > 0, "the listener after a throwing react never heard the selection");
    dock.destroy();
  }
});

test("a panel whose react throws when first shown the current selection is marked, not thrown from a timer", async () => {
  // The deferred react at mount ran outside every guard: select a call, add a panel whose react
  // throws, and the error escaped as uncaught while the panel was never marked as stopped.
  const root = document.createElement("div");
  root.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600, top: 0, left: 0 });
  const bus = new SelectionBus();
  bus.publish({ kind: "call", callID: "call-5" }, "elsewhere");
  const breaks = {
    type: "breaks", get name() { return "Breaks"; }, minWidth: 1, minHeight: 1, expresses: ["call"],
    mount(body) { body.append(document.createElement("p")); return { subtitle: () => "ok", react() { throw new Error("react at mount"); } }; },
  };
  const key = `mount-react-${Math.random()}`;
  localStorage.setItem(key, serialiseLayout(tabset([panel("breaks")])));
  const dock = new Dock(root, [breaks], { storageKey: key, bus, run: null });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const read = (node) => [node.textContent ?? "", ...(node.children ?? []).map(read)].join(" ");
  assert.match(read(root), /Breaks panel stopped working/);
  assert.match(read(root), /react at mount/);
  dock.destroy();
});

test("a panel whose destroy throws does not stop the dock releasing and redrawing", () => {
  const root = document.createElement("div");
  root.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600, top: 0, left: 0 });
  let mounts = 0;
  const sticky = {
    type: "sticky", get name() { return "Sticky"; }, minWidth: 1, minHeight: 1, expresses: [],
    mount(body) { mounts += 1; body.append(document.createElement("p")); return { subtitle: () => "ok", destroy() { throw new Error("destroy"); } }; },
  };
  const key = `destroy-${Math.random()}`;
  localStorage.setItem(key, serialiseLayout(split("row", tabset([panel("sticky")]), tabset([panel("sticky")]))));
  const dock = new Dock(root, [sticky], { storageKey: key, bus: new SelectionBus(), run: null });
  assert.equal(mounts, 2);
  assert.doesNotThrow(() => dock.updateRun(null), "a throwing destroy escaped a redraw");
  assert.equal(mounts, 4, "the panels after the throwing one were never released and remounted");
  assert.doesNotThrow(() => dock.destroy());
});
