import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM, observedCount } from "./dom-fixture.mjs";

installFakeDOM();

const { Dock } = await import("../dist/src/dock-view.js");
const { panel, serialiseLayout, split, tabset } = await import("../dist/src/dock.js");
const { SelectionBus } = await import("../dist/src/selection.js");

/*
 * The dock's title bar, against the body underneath it.
 *
 * Nothing mounted a `Dock` before this file. The layout module had tests, every panel had tests, and
 * the container that puts a caption above a body had none — so the caption was never checked against
 * the thing it captions. Found by using the application: the "Made again" panel listed 14,754
 * derivations under a title bar reading "nothing recorded", which is this workspace's phrase for
 * looked-and-found-none, about a record that had been read in full.
 *
 * The cause is that `subtitle()` is a getter the dock has to know to call. It called it on mount, on
 * a selection change and on a parameter change — never when the panel's own request came back, which
 * is when almost every panel in here learns what its caption should say.
 */

/** Somewhere to hang a dock, with the pieces `Dock` reaches for. */
function host() {
  const root = document.createElement("div");
  root.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600, top: 0, left: 0 });
  return root;
}

function subtitleOf(root) {
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (String(node.className).split(/\s+/).includes("wb-subtitle")) found.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  return found.map((node) => node.textContent).join("|");
}

/** A panel that learns its own caption late, the way every panel that reads a gateway does. */
function latePanel(answer) {
  let caption = "nothing recorded";
  return {
    definition: {
      type: "probe",
      get name() {
        return "Probe";
      },
      minWidth: 10,
      minHeight: 10,
      expresses: [],
      mount(body) {
        void answer.then((count) => {
          // Rendering the answer and setting the caption, in that order — what the panels do.
          const line = document.createElement("p");
          line.textContent = `${count} results record what produced them.`;
          body.append(line);
          caption = `${count} recorded`;
        });
        return { subtitle: () => caption, destroy() {} };
      },
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test("a subtitle set when the panel's request returns reaches the title bar", async () => {
  const key = `dock-subtitle-${Math.random()}`;
  localStorage.setItem(key, serialiseLayout(tabset([panel("probe")])));
  let deliver;
  const answer = new Promise((resolve) => { deliver = resolve; });
  const root = host();
  const dock = new Dock(root, [latePanel(answer).definition], {
    storageKey: key,
    bus: new SelectionBus(),
    run: null,
  });

  // Before the answer: the placeholder is correct, because nothing has been read yet.
  assert.equal(subtitleOf(root), "nothing recorded");

  deliver(14754);
  await settle();

  /*
   * The whole point. This read "nothing recorded" while the body underneath listed 14,754 results,
   * and stayed that way until the reader happened to change a selection — which most readers never
   * do, and which has nothing to do with this panel.
   */
  assert.equal(subtitleOf(root), "14754 recorded",
    "the title bar still shows what the panel said before it had an answer");
  dock.destroy();
});

test("the dock stops watching a panel it has torn down", async () => {
  /*
   * `MutationObserver` has no `unobserve`, so a dock that watched a body and never let go would hold
   * every panel it had ever mounted — the same leak the `ResizeObserver` had, where three layout
   * changes left fifteen observed frames against three released ones.
   */
  const key = `dock-subtitle-${Math.random()}`;
  localStorage.setItem(key, serialiseLayout(tabset([panel("probe")])));
  let deliver;
  const answer = new Promise((resolve) => { deliver = resolve; });
  const root = host();
  const dock = new Dock(root, [latePanel(answer).definition], {
    storageKey: key,
    bus: new SelectionBus(),
    run: null,
  });
  await settle();
  assert.ok(observedCount() > 0, "the dock never watched the panel body it mounted");

  dock.destroy();
  assert.equal(observedCount(), 0, "the dock still holds a body belonging to a panel it destroyed");

  // The panel resolves after teardown. Nothing may be written to a title bar that is gone.
  deliver(14754);
  await settle();
  assert.equal(subtitleOf(root), "", "a destroyed dock still rendered a subtitle");
});

test("a dock rearranged many times watches only what it is showing", async () => {
  /*
   * The release path real use exercises, which teardown-at-the-end does not.
   *
   * `destroy()` was covered and `pruneWatched` was not, so stubbing `pruneWatched` to a no-op left
   * every test in the repository passing while the observer grew by two bodies per layout change:
   * 2, 4, 6, 8, 10, 12 across five swaps. That is precisely the leak the `ResizeObserver` half was
   * fixed for, reproduced in the new observer with nothing asserting against it — which is what a
   * test suite is for and is exactly how this module's first version passed while broken.
   */
  const key = `dock-subtitle-${Math.random()}`;
  localStorage.setItem(key, serialiseLayout(tabset([panel("probe")])));
  const root = host();
  const dock = new Dock(root, [latePanel(Promise.resolve(1)).definition], {
    storageKey: key,
    bus: new SelectionBus(),
    run: null,
  });
  await settle();
  const showing = observedCount();
  assert.ok(showing > 0, "the dock never watched the panel body it mounted");

  // Each swap tears the mounted panels down and mounts them again.
  for (let swap = 0; swap < 5; swap += 1) {
    dock.updateRun(null);
    await settle();
    assert.equal(observedCount(), showing,
      `after ${swap + 1} rearrangement(s) the dock watches ${observedCount()} bodies, not ${showing}`);
  }
  dock.destroy();
  assert.equal(observedCount(), 0);
});

test("a panel's own menu splits that panel, even when another holds focus or focus is stale", async () => {
  /*
   * "Split right" and "Split down" used whichever panel held focus, while "Close" beside them used the
   * panel whose menu it was. Evidence ⋯ → Split right put a copy of Project beside the tabset; and after
   * a layout load, when focus named a panel no longer in the tree, both items did nothing at all.
   */
  const make = (type, name) => ({
    type, get name() { return name; }, minWidth: 1, minHeight: 1, expresses: [],
    mount(body) { body.append(document.createElement("p")); return { subtitle: () => name }; },
  });
  const key = `dock-split-${Math.random()}`;
  const evidence = panel("evidence");
  const project = panel("project");
  // Two tabsets, so both panels are mounted and both have a menu: a tabset mounts only its active
  // panel, and a menu that is not on screen cannot be the one pressed.
  localStorage.setItem(key, serialiseLayout(split("row", tabset([evidence]), tabset([project]))));
  const root = host();
  const dock = new Dock(root, [make("evidence", "Evidence"), make("project", "Project")], {
    storageKey: key, bus: new SelectionBus(), run: null,
  });
  dock.focus(project.instanceID);

  const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
  const menuFor = (instanceID) => every(root).find((n) => n.dataset?.menuFor === instanceID)?.parentElement;
  const splitRight = (instanceID) => {
    const menu = menuFor(instanceID);
    assert.ok(menu, `the menu for ${instanceID} is not on screen`);
    const item = every(menu).find((n) => n.textContent === "Split right");
    assert.ok(item, `no Split right in the menu for ${instanceID}`);
    for (const run of item.listeners.get("click") ?? []) run({});
  };
  const typesOnScreen = () => JSON.parse(localStorage.getItem(key)).tree;
  const count = (node, type) => node.kind === "tabset"
    ? node.panels.filter((p) => p.type === type).length
    : count(node.a, type) + count(node.b, type);

  // Evidence's own menu, with Project focused.
  dock.focus(evidence.instanceID);
  dock.focus(project.instanceID);
  splitRight(evidence.instanceID);
  const tree = typesOnScreen();
  assert.equal(count(tree, "evidence"), 2, "Evidence's menu did not split Evidence");
  assert.equal(count(tree, "project"), 1, "Evidence's menu split the focused Project instead");
  dock.destroy();
});
