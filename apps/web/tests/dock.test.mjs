import assert from "node:assert/strict";
import test from "node:test";

import {
  clampRatio,
  closePanel,
  deserialiseLayout,
  dropOnRoot,
  dropPanel,
  findPanel,
  panel,
  panels,
  preset,
  PRESETS,
  serialiseLayout,
  setRatio,
  split,
  splits,
  splitTabset,
  tabset,
  tabsets,
  zoneOf,
} from "../dist/src/dock.js";
import { PANELS } from "../dist/src/workbench-view.js";

const rect = { x: 0, y: 0, width: 400, height: 200 };

test("a stored record missing its id is not given an id another record holds", async () => {
  /*
   * Reading the layout is where a missing id is minted, and ids were reserved only after reading —
   * so on a fresh page the counter had not seen the stored ones yet. A layout whose Evidence record
   * had no instanceID gave it p-1 beside a map already holding p-1, and the Evidence tab rendered the
   * map's body.
   */
  const reloaded = await import(`../dist/src/dock.js?missing=${Math.random()}`);
  const stored = JSON.stringify({
    version: 1,
    tree: { kind: "tabset", tabsetID: "ts-9", activeIndex: 0, panels: [
      { instanceID: "p-1", type: "map", params: {} },
      { type: "evidence", params: {} },
    ] },
  });
  const tree = reloaded.deserialiseLayout(stored, new Set(["map", "evidence"]));
  const ids = reloaded.panels(tree).map((item) => item.instanceID);
  assert.equal(new Set(ids).size, ids.length, `two records came back with one id: ${ids.join(", ")}`);
});

test("a panel added after a reload cannot take a restored panel's id", async () => {
  /*
   * `counter` starts at 0 on every page load and a stored layout brings its ids back unchanged, so
   * the first panel added after a reload was handed `p-1` — an id a restored panel already had. The
   * dock mounts by id and returns the record it already holds, so the new tab rendered the *other*
   * panel's body under its own label: a tab reading "Made again" showing the well panel's "This run
   * indexed no logs", with the reproducibility panel nowhere at all.
   *
   * Found by adding a panel, reloading, and adding another — which is ordinary use, and is why this
   * drives a second module instance rather than asserting on the counter.
   */
  const saved = serialiseLayout(tabset([panel("well"), panel("reproducibility"), panel("sources")]));
  const known = new Set(["well", "reproducibility", "sources", "calibration"]);

  // A fresh import is a fresh page: module state, including the counter, starts over.
  const reloaded = await import(`../dist/src/dock.js?reload=${Math.random()}`);
  const restored = reloaded.deserialiseLayout(saved, known);
  const taken = new Set(reloaded.panels(restored).map((item) => item.instanceID));
  assert.equal(taken.size, 3);

  for (let n = 0; n < 5; n += 1) {
    const added = reloaded.panel("calibration");
    assert.equal(taken.has(added.instanceID), false,
      `a new panel was handed ${added.instanceID}, which a restored panel already has`);
    taken.add(added.instanceID);
  }
});

test("a layout already saved with two panels under one id is read back with two ids", async () => {
  /*
   * Reserving ids stops a new panel colliding with a stored one. It did nothing for stored ones that
   * already collide — which is what the reload defect wrote to storage before it was fixed — so those
   * layouts kept their collision for good: pressing the well tab showed the reproducibility body.
   */
  const reloaded = await import(`../dist/src/dock.js?duplicates=${Math.random()}`);
  const stored = JSON.stringify({
    version: 1,
    tree: { kind: "split", splitID: "ts-1", orientation: "row", ratio: 0.5,
      a: { kind: "tabset", tabsetID: "ts-1", activeIndex: 0, panels: [
        { instanceID: "p-1", type: "well", params: {} },
        { instanceID: "p-1", type: "reproducibility", params: {} },
      ] },
      b: { kind: "tabset", tabsetID: "ts-1", activeIndex: 0, panels: [{ instanceID: "p-1", type: "sources", params: {} }] } },
  });
  const tree = reloaded.deserialiseLayout(stored, new Set(["well", "reproducibility", "sources"]));
  const items = reloaded.panels(tree);
  assert.deepEqual(items.map((item) => item.type), ["well", "reproducibility", "sources"]);
  assert.equal(items[0].instanceID, "p-1", "the first holder of an id keeps it");
  assert.equal(new Set(items.map((item) => item.instanceID)).size, 3, `ids: ${items.map((i) => i.instanceID).join(", ")}`);
  const containers = [tree.splitID, tree.a.tabsetID, tree.b.tabsetID];
  assert.equal(new Set(containers).size, 3, `containers: ${containers.join(", ")}`);
});

test("a stored id too large to count past does not stop the counter counting", async () => {
  // `p-zzzzzzzzzzzzzzzz` parses past 2^53; a counter moved there gives back the same number when one
  // is added, and every panel added afterwards was handed one id.
  const reloaded = await import(`../dist/src/dock.js?overflow=${Math.random()}`);
  const stored = JSON.stringify({
    version: 1,
    tree: { kind: "tabset", tabsetID: "ts-1", activeIndex: 0, panels: [{ instanceID: "p-zzzzzzzzzzzzzzzz", type: "well", params: {} }] },
  });
  reloaded.deserialiseLayout(stored, new Set(["well"]));
  const added = [reloaded.panel("well"), reloaded.panel("well"), reloaded.panel("well")].map((item) => item.instanceID);
  assert.equal(new Set(added).size, 3, `new panels shared an id: ${added.join(", ")}`);
  assert.ok(!added.includes("p-zzzzzzzzzzzzzzzz"));
});

test("the outer 28% of each edge splits; the middle adds a tab", () => {
  assert.equal(zoneOf(rect, 10, 100), "left");
  assert.equal(zoneOf(rect, 390, 100), "right");
  assert.equal(zoneOf(rect, 200, 5), "top");
  assert.equal(zoneOf(rect, 200, 195), "bottom");
  assert.equal(zoneOf(rect, 200, 100), "center");
});

test("a corner belongs to whichever edge it is proportionally deeper into", () => {
  // Otherwise corners become dead zones, or belong to whichever axis happened to be tested first.
  assert.equal(zoneOf(rect, 4, 8), "left");
  assert.equal(zoneOf({ x: 0, y: 0, width: 200, height: 400 }, 8, 4), "top");
});

test("an edge drop splits the target with the dropped panel on that side", () => {
  const chain = panel("chain");
  const data = panel("data");
  const tree = tabset([chain, data]);
  const after = dropPanel(tree, data, tree.tabsetID, "left");
  assert.equal(after.kind, "split");
  assert.equal(after.orientation, "row");
  assert.equal(after.a.panels[0].type, "data");
  assert.deepEqual(after.b.panels.map((p) => p.type), ["chain"]);
});

test("a centre drop moves the panel into the target and makes it active", () => {
  const chain = panel("chain");
  const data = panel("data");
  const left = tabset([chain]);
  const right = tabset([data]);
  const after = dropPanel(split("row", left, right), data, left.tabsetID, "center");
  const leaves = tabsets(after);
  assert.equal(leaves.length, 1, "the emptied tabset collapses out of the tree");
  assert.deepEqual(leaves[0].panels.map((p) => p.type), ["chain", "data"]);
  assert.equal(leaves[0].activeIndex, 1);
});

test("dropping a panel back on its own tabset does not duplicate it", () => {
  const only = panel("chain");
  const tree = tabset([only]);
  const after = dropPanel(tree, only, tree.tabsetID, "center");
  assert.equal(panels(after).length, 1);
});

test("closing the last panel leaves an empty workspace rather than nothing", () => {
  // An empty dock is a legitimate state — it is what "close the last one" means — and it still has to
  // be a drop target.
  const only = panel("chain");
  const after = closePanel(tabset([only]), only.instanceID);
  assert.equal(after.kind, "tabset");
  assert.deepEqual(after.panels, []);
});

test("closing a panel collapses the split it emptied", () => {
  const a = panel("chain");
  const b = panel("data");
  const after = closePanel(split("row", tabset([a]), tabset([b])), a.instanceID);
  assert.equal(after.kind, "tabset");
  assert.deepEqual(after.panels.map((p) => p.type), ["data"]);
});

test("a divider cannot squeeze either side below 120 pixels", () => {
  assert.equal(clampRatio(0.01, 1000), 0.12);
  assert.equal(clampRatio(0.99, 1000), 0.88);
  // A container too small to hold two minimum panes gets the middle, rather than a clamp whose lower
  // bound exceeds its upper and silently inverts.
  assert.equal(clampRatio(0.2, 200), 0.5);
});

test("a ratio is set on the named split and nowhere else", () => {
  const outer = split("row", tabset([panel("chain")]), split("column", tabset([panel("data")]), tabset([panel("calls")])));
  const inner = splits(outer)[1];
  const after = setRatio(outer, inner.splitID, 0.3);
  assert.equal(splits(after)[0].ratio, 0.5);
  assert.equal(splits(after)[1].ratio, 0.3);
});

test("a stored layout survives a round trip", () => {
  const tree = preset("investigate");
  const back = deserialiseLayout(serialiseLayout(tree), new Set(PANELS.map((d) => d.type)));
  assert.deepEqual(panels(back).map((p) => p.type), panels(tree).map((p) => p.type));
});

test("a layout naming a panel type that no longer exists drops that panel and keeps the rest", () => {
  // Refusing the whole layout throws away an arrangement somebody built because one panel moved on;
  // keeping the unknown panel renders a permanent empty frame nobody can identify.
  const tree = split("row", tabset([panel("chain")]), tabset([panel("withdrawn")]));
  const back = deserialiseLayout(serialiseLayout(tree), new Set(["chain"]));
  assert.deepEqual(panels(back).map((p) => p.type), ["chain"]);
});

test("storage is not a trusted input", () => {
  const known = new Set(["chain"]);
  assert.equal(deserialiseLayout("not json", known), null);
  assert.equal(deserialiseLayout(JSON.stringify({ version: 9, tree: {} }), known), null);
  assert.equal(deserialiseLayout(null, known), null);
  // Every panel unknown means nothing is left, which is a fallback to a preset rather than a blank dock.
  assert.equal(deserialiseLayout(serialiseLayout(tabset([panel("gone")])), known), null);
});

test("dropping on the workspace edge splits the root", () => {
  const chain = panel("chain");
  const data = panel("data");
  const after = dropOnRoot(split("row", tabset([chain]), tabset([data])), data, "bottom");
  assert.equal(after.kind, "split");
  assert.equal(after.orientation, "column");
  assert.deepEqual(tabsets(after.b).flatMap((t) => t.panels.map((p) => p.type)), ["data"]);
});

test("splitting the focused tabset puts the new panel beside it", () => {
  const chain = panel("chain");
  const tree = tabset([chain]);
  const added = panel("data");
  const after = splitTabset(tree, tree.tabsetID, "column", added);
  assert.equal(after.orientation, "column");
  assert.equal(findPanel(after, added.instanceID).panel.type, "data");
});

test("a workspace with nothing in it opens on the panel that has something to do", () => {
  /*
   * `investigate` reads a finished run. Opening on it before anything has run gives four panels each
   * explaining there is nothing to show, and hides the one place work begins — which is how a whole
   * feature comes to look missing.
   */
  const project = preset("project");
  assert.ok(panels(project).some((p) => p.type === "project"), "the project preset must hold one");
  /*
   * And no copy of the conversation. This preset used to carry one, which was how a plan edited by
   * typing got onto one screen with the typing while the workbench was a view of its own. The
   * workbench sits beside the chat now, so that pane would be a borrowed copy of something two inches
   * to its left — and borrowing it emptied the real one.
   */
  assert.equal(panels(project).some((p) => p.type === "chat"), false);
  assert.equal(panels(preset("investigate")).some((p) => p.type === "project"), false);
});

test("progress is in no preset, because it is above all of them", () => {
  /*
   * §7.7 was written as a strip and shipped as a tab, which made it a panel somebody had to choose.
   * It pins under the workspace title bar now, so a preset carrying one as well would put two of them
   * on screen — and the one in the tabset would be the one nobody looked at.
   */
  for (const item of PRESETS) {
    assert.equal(
      panels(item.build()).some((p) => p.type === "progress"),
      false,
      `${item.id} docks a progress panel`,
    );
  }
  assert.equal(PANELS.some((d) => d.type === "progress"), false, "and it is not offered as one to add");
});

test("the arrangements a reviewer needs are among the presets", () => {
  const named = new Set(PRESETS.map((item) => item.id));
  // Checking the science is a different reading from checking the answer, and needs different panels.
  assert.ok(named.has("derivation"), "the three panels of §7.5–§7.7 belong together");
  const derivation = panels(preset("derivation")).map((p) => p.type);
  assert.deepEqual([...derivation].sort(), ["computation", "evidence", "knowledge"]);
});

test("every shipped preset builds panels the workspace can render", () => {
  /*
   * Read from the workspace's own registry, not from a list typed here.
   *
   * A copy of the registry is a copy that goes stale, and this one did: a panel added to a preset and
   * to `PANELS` failed here against a hand-written set that had not heard of it — the test reporting a
   * problem with the code when the problem was the test. Deriving it means the assertion is about the
   * thing it claims to be about.
   */
  const registered = new Set(PANELS.map((definition) => definition.type));
  for (const item of PRESETS) {
    const built = panels(item.build());
    assert.ok(built.length > 0, `${item.id} is empty`);
    for (const instance of built) {
      assert.ok(registered.has(instance.type), `${item.id} names an unregistered panel ${instance.type}`);
    }
  }
});

test("a panel dropped where it already is stays where it is", () => {
  /*
   * A lone panel dragged a few pixels within its own strip was removed — collapsing its tabset — and then
   * added to the first tabset elsewhere: its pane vanished and it reappeared as a tab somewhere else.
   */
  const alone = panel("project");
  const other = panel("evidence");
  const tree = split("row", tabset([other]), tabset([alone]));
  const home = tabsets(tree).find((leaf) => leaf.panels.includes(alone)).tabsetID;
  for (const zone of ["center", "top", "left", "right", "bottom"]) {
    assert.deepEqual(dropPanel(tree, alone, home, zone), tree, `a lone panel dropped on its own ${zone} moved`);
  }

  // Two panels: back into its own centre is where it already is.
  const a = panel("map");
  const b = panel("data");
  const pair = tabset([a, b]);
  assert.deepEqual(dropPanel(pair, a, pair.tabsetID, "center"), pair);

  // But dragging one of two onto its own tabset's edge is a real tear-out, and still splits.
  const torn = dropPanel(pair, a, pair.tabsetID, "left");
  assert.equal(torn.kind, "split", "tearing a panel out of a shared tabset stopped working");
});
