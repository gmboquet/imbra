import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
document.body = new FakeElement("body");
const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];
FakeElement.prototype.contains ??= function (other) { return walk(this).includes(other); };

const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * The folder question, by keyboard.
 *
 * It says `aria-modal="true"`, and Tab from Cancel went on to "Skip to workbench", Search and Chat behind
 * the overlay; Cancel or Escape left focus on the page body instead of on Add files.
 */

function page() {
  const root = new FakeElement("main");
  const add = new FakeElement("button");
  add.id = "add-files";
  const dialog = new FakeElement("div");
  dialog.id = "folder-access";
  dialog.hidden = true;
  const parts = {};
  for (const [id, tag] of [["folder-access-heading", "h2"], ["folder-access-detail", "p"], ["folder-access-path", "input"], ["folder-access-browse", "button"], ["folder-access-grant", "button"], ["folder-access-cancel", "button"], ["folder-access-report", "p"]]) {
    parts[id] = new FakeElement(tag);
    parts[id].id = id;
    dialog.append(parts[id]);
  }
  parts["folder-access-browse"].hidden = true;
  root.append(add, dialog);
  // The Tab ring asks for its controls with a list selector the fixture cannot parse.
  dialog.querySelectorAll = () => walk(dialog).filter((n) => ["button", "input"].includes(n.tagName));
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, { root, announce() {} });
  app.bindFolderAccess();
  return { app, root, add, dialog, parts };
}
const press = (dialog, key, shiftKey = false) => {
  let prevented = false;
  dialog.dispatch("keydown", { key, shiftKey, preventDefault() { prevented = true; } });
  return prevented;
};

test("Tab from the last control comes back to the first, and Shift+Tab the other way", () => {
  const { app, add, dialog, parts } = page();
  add.focus();
  app.askFolderAccess(["well-07.las"], "attach");
  assert.equal(document.activeElement, parts["folder-access-path"], "focus did not move into the question");
  parts["folder-access-cancel"].focus();
  assert.equal(press(dialog, "Tab"), true, "Tab from Cancel left the dialog");
  assert.equal(document.activeElement, parts["folder-access-path"]);
  assert.equal(press(dialog, "Tab", true), true);
  assert.equal(document.activeElement, parts["folder-access-cancel"]);
  // Between the first and the last, Tab is the browser's own.
  parts["folder-access-path"].focus();
  assert.equal(press(dialog, "Tab"), false);
});

test("closing the question puts focus back on what opened it", () => {
  const { app, add, dialog, parts } = page();
  add.focus();
  app.askFolderAccess(["well-07.las"], "attach");
  press(dialog, "Escape");
  assert.equal(dialog.hidden, true);
  assert.equal(document.activeElement, add, "Escape left focus on the page body");

  add.focus();
  app.askFolderAccess(["well-07.las"], "attach");
  parts["folder-access-cancel"].dispatch("click", {});
  assert.equal(document.activeElement, add, "Cancel left focus on the page body");
});
