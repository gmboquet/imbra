import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

// A window and document that keep their listeners, so the menu's own can be fired.
const listeners = new Map();
const on = (target) => {
  target.addEventListener = (type, run) => { listeners.set(`${target.name}:${type}`, [...(listeners.get(`${target.name}:${type}`) ?? []), run]); };
  target.removeEventListener = (type, run) => {
    listeners.set(`${target.name}:${type}`, (listeners.get(`${target.name}:${type}`) ?? []).filter((held) => held !== run));
  };
};
globalThis.window ??= {};
window.name = "window";
window.innerWidth = 1200;
window.innerHeight = 800;
on(window);
document.name = "document";
on(document);
document.body = new FakeElement("body");
FakeElement.prototype.getBoundingClientRect ??= function () {
  return { x: 0, y: 0, left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
};
const selectAll = FakeElement.prototype.querySelectorAll;
FakeElement.prototype.querySelectorAll = function (selector) {
  if (selector !== "button:not([disabled]), input") return selectAll.call(this, selector);
  const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];
  return walk(this).filter((n) => (n.tagName === "button" && !n.disabled) || n.tagName === "input");
};
FakeElement.prototype.contains ??= function (node) {
  for (let at = node; at; at = at.parentElement) if (at === this) return true;
  return false;
};

const { closeRowMenu, openRowMenu } = await import("../dist/src/row-menu.js");

/*
 * Scrolling a long row menu.
 *
 * Twenty topics made the menu 890 px of content in a 446 px box, with Archive and Delete below the
 * fold — and one wheel event anywhere closed it, so neither could be reached with a wheel or trackpad.
 */

const fire = (type, event) => { for (const run of listeners.get(`window:${type}`) ?? []) run(event); };
const menuOnScreen = () => document.body.children.find((n) => n.getAttribute?.("role") === "menu") ?? null;

test("a wheel over the menu scrolls it rather than closing it; a wheel over the page closes it", () => {
  const topics = Array.from({ length: 20 }, (_, i) => ({ label: `Topic ${i}`, run: () => {} }));
  openRowMenu([{ title: "Topics", items: topics }, { items: [{ label: "Archive", run: () => {} }] }], { x: 10, y: 10 }, null);
  const menu = menuOnScreen();
  assert.ok(menu, "the menu did not open");
  const item = menu.children.find((n) => n.tagName === "button");

  fire("wheel", { target: item });
  assert.ok(menuOnScreen(), "scrolling over the menu closed it");

  fire("wheel", { target: document.body });
  assert.equal(menuOnScreen(), null, "a wheel over the page left a menu anchored to a row that moved");
  assert.deepEqual(listeners.get("window:wheel"), [], "the wheel listener outlived the menu");
  closeRowMenu();
});
