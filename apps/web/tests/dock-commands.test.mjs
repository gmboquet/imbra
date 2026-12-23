import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
// Pinned, because the dock holds shortcuts with Command on a Mac and Control elsewhere, and Node reports
// the machine it runs on: these presses use Control, so this is not a Mac wherever the suite runs.
Object.defineProperty(globalThis, "navigator", { value: { platform: "Linux x86_64", userAgent: "Node.js" }, configurable: true });

const { Dock } = await import("../dist/src/dock-view.js");
const { panel, serialiseLayout, split, tabset } = await import("../dist/src/dock.js");
const { SelectionBus } = await import("../dist/src/selection.js");

/*
 * The dock's keyboard commands at the edges, and a drop onto somebody else's tabs.
 *
 * Found by the verification pass after the layout fixes: ⌘⇧F on an empty dock announced "Panel
 * restored."; ⌘W on the only panel left "Nothing docked here. Drag a panel in." with nothing to drag,
 * no announcement and focus outside the dock; ⌘\\ and ⌘W on an empty dock did nothing and said nothing;
 * and dropping a tab on another tabset's strip split that tabset instead of joining it.
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const text = (node) => every(node).map((n) => n.textContent ?? "").join(" ");
const probe = (type, name) => ({
  type, get name() { return name; }, minWidth: 1, minHeight: 1, expresses: [],
  mount(body) { body.append(document.createElement("p")); return { subtitle: () => name }; },
});

function dockWith(tree, definitions = [probe("well", "Wells"), probe("map", "Map")]) {
  const root = document.createElement("div");
  root.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600, top: 0, left: 0 });
  const said = [];
  const key = `dock-commands-${Math.random()}`;
  localStorage.setItem(key, serialiseLayout(tree));
  const dock = new Dock(root, definitions, { storageKey: key, bus: new SelectionBus(), run: null, announce: (line) => said.push(line) });
  const press = (key, extra = {}) => {
    let prevented = false;
    root.dispatch("keydown", { key, ctrlKey: true, metaKey: false, shiftKey: false, ...extra, preventDefault() { prevented = true; } });
    return prevented;
  };
  return { root, dock, said, press };
}

test("closing the only panel names it, and leaves a way back with focus on it", () => {
  const only = panel("well");
  const { root, dock, said, press } = dockWith(tabset([only]));
  dock.focus(only.instanceID);
  assert.equal(press("w"), true);
  assert.equal(said.at(-1), "Wells closed. Nothing is docked now.");
  assert.doesNotMatch(text(root), /Drag a panel in/, "an empty dock still said to drag a panel in");
  const back = every(root).find((n) => String(n.className).includes("wb-empty-layout"));
  assert.ok(back, "nothing offered a way back");
  assert.equal(document.activeElement, back, "focus was left outside the dock");
  dock.destroy();
});

test("every command on an empty dock says there is nothing for it", () => {
  const only = panel("well");
  const { dock, said, press } = dockWith(tabset([only]));
  dock.close(only.instanceID);
  said.length = 0;
  press("f", { shiftKey: true });
  press("\\");
  press("w");
  assert.deepEqual(said, [
    "There is no panel to maximise.",
    "There is no panel to split.",
    "There is no panel to close.",
  ]);
  dock.destroy();
});

test("closing one of several says which, without the empty-dock sentence", () => {
  const first = panel("well");
  const { dock, said } = dockWith(split("row", tabset([first]), tabset([panel("map")])));
  dock.close(first.instanceID);
  assert.equal(said.at(-1), "Wells closed.");
  dock.destroy();
});

test("a tab dropped on another tabset's strip joins that tabset", () => {
  const moving = panel("well");
  const other = tabset([panel("map")]);
  const { root, dock } = dockWith(split("row", tabset([moving]), other));
  // Both tabsets side by side, each with a 22-pixel strip across its top.
  dock.tabsetRects = () => every(root)
    .filter((n) => n.dataset?.tabsetId)
    .map((n, index) => ({ tabsetID: n.dataset.tabsetId, rect: { x: index * 400, y: 0, width: 400, height: 600 } }));
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => {
    const strip = /data-tabset-id="([^"]+)"\] \.wb-titlebar$/.exec(selector);
    if (!strip) { try { return find(selector); } catch { return null; } }
    const index = every(root).filter((n) => n.dataset?.tabsetId).findIndex((n) => n.dataset.tabsetId === strip[1]);
    return { getBoundingClientRect: () => ({ x: index * 400, y: 0, width: 400, height: 22, top: 0, left: index * 400 }) };
  };
  dock.dragging = moving;
  const target = dock.targetAt(600, 10);
  assert.deepEqual(target, { tabsetID: dock.tree.b.tabsetID, zone: "center" }, "a drop among another tabset's tabs split it");
  dock.destroy();
});
