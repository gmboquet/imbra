import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

globalThis.window ??= {};
window.dispatchEvent ??= () => true;
document.createElementNS = (_ns, tag) => new FakeElement(tag);
document.documentElement = new FakeElement("html");
document.addEventListener = () => {};
globalThis.HTMLInputElement ??= class {};
globalThis.HTMLElement ??= FakeElement;
FakeElement.prototype.showModal ??= function () { this.open = true; };
FakeElement.prototype.close ??= function () { this.open = false; };

const { viewAvailable, unavailableBecause } = await import("../dist/src/unavailable-views.js");
const { WorkbenchApp } = await import("../dist/src/app.js");
const { mountWorkspaceLayout } = await import("../dist/src/workspace-layout.js");
const { mountWorkspaceHubs } = await import("../dist/src/workspace-hubs.js");

/*
 * What is still withheld, and that it stays withheld on every route in.
 *
 * Activity is greyed out in the side panel. Projects came back on 2026-09-17 — the local, daemon-backed
 * editor is usable now, so its tab, its Team/Resources buttons and its own tests moved from "withheld"
 * to "works"; only Activity's coverage stays in this file. Recording a meeting is gone from the GUI:
 * meetings are processed as files in the Library. A greyed-out tab that a remembered view, an arrow key,
 * the command palette or a button on another page could still open would not be withheld.
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const words = (node) => every(node).map((n) => n.textContent ?? "").join(" | ");

function rail(views) {
  const nav = new FakeElement("nav");
  for (const [view, name] of views) {
    const tab = new FakeElement("button");
    tab.dataset.viewTarget = view;
    const label = new FakeElement("span");
    label.className = "nav-label";
    label.textContent = name;
    tab.append(label);
    nav.append(tab);
  }
  return nav;
}

test("Activity is the one view still withheld, and says why; Projects came back on 2026-09-17", () => {
  assert.equal(viewAvailable("activity"), false);
  assert.equal(unavailableBecause("activity"), "Activity isn't available yet.");
  for (const view of ["messenger", "research", "info", "team", "resources", "knowledge", "admin", "projects"]) {
    assert.equal(viewAvailable(view), true, `${view} was withheld`);
  }
});

test("the count of approvals waiting is on Chat, where they are answered, and says nothing when none are", () => {
  for (const page of ["index.html", "local.html", "production.html", "demo.html"]) {
    const html = readFileSync(new URL(`../${page}`, import.meta.url), "utf8");
    const chat = /<button[^>]*id="tab-messenger"[\s\S]*?<\/button>/.exec(html)?.[0] ?? "";
    assert.match(chat, /id="approval-count"[^>]*hidden/, `${page}: the approval count is not on Chat`);
    // Withheld and greyed out, it was a rail entry that answered no press — so it is not offered at
    // all. The view itself stays refused (below), for a link or a remembered route that still names it.
    assert.doesNotMatch(html, /id="tab-activity"/, `${page}: the rail still offers Activity`);
  }
  const badge = new FakeElement("span");
  badge.id = "approval-count";
  const root = new FakeElement("div");
  root.append(badge);
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, { root });
  app.showApprovalCount(2);
  assert.equal(badge.textContent, "2");
  assert.equal(badge.hidden, false);
  app.showApprovalCount(0);
  assert.equal(badge.textContent, "");
  assert.equal(badge.hidden, true, "a permanent 0 sat beside Chat");
});

test("the side panel greys Activity out, binds nothing to it, and arrows step over it", () => {
  const root = new FakeElement("div");
  const nav = rail([["messenger", "Chat"], ["activity", "Activity"], ["research", "Research"]]);
  root.append(nav);
  const shown = [];
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, { root, showView: (view) => shown.push(view) });
  WorkbenchApp.prototype.bindNavigation.call(app);

  const [chat, activity, research] = nav.children;
  assert.equal(activity.disabled, true);
  assert.equal(activity.getAttribute("aria-disabled"), "true");
  assert.equal(activity.title, "Activity isn't available yet.");
  assert.equal(activity.dispatch("click"), 0, "a click on the greyed-out tab does something");
  assert.equal(chat.disabled, undefined, "an available tab was disabled");

  chat.dispatch("keydown", { key: "ArrowDown" });
  research.dispatch("keydown", { key: "ArrowUp" });
  assert.deepEqual(shown, ["research", "messenger"], "the arrow keys landed on Activity");
});

test("every other route into Activity is refused and explained, and changes nothing", () => {
  const announced = [];
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, { announce: (message) => announced.push(message) });
  assert.doesNotThrow(() => WorkbenchApp.prototype.showView.call(app, "activity"));
  assert.deepEqual(announced, ["Activity isn't available yet."]);
});

test("the command palette offers neither Projects nor recording a meeting", () => {
  const root = new FakeElement("main");
  root.style.setProperty = () => {};
  root.isConnected = true;
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => {
    const label = /^\[data-view-target="([^"]+)"\] \.nav-label$/.exec(selector);
    if (label) return every(root).find((n) => n.dataset?.viewTarget === label[1])?.children[0] ?? null;
    try { return find(selector); } catch { return null; }
  };
  const findAll = root.querySelectorAll.bind(root);
  root.querySelectorAll = (selector) => { try { return findAll(selector); } catch { return []; } };
  const header = new FakeElement("header");
  header.className = "app-header";
  const appearance = new FakeElement("section");
  appearance.id = "workspace-appearance";
  const nav = rail([["messenger", "Chat"], ["projects", "Projects"], ["knowledge", "Library"]]);
  nav.children[1].setAttribute("aria-disabled", "true");
  root.append(header, appearance, nav);
  const layout = mountWorkspaceLayout(root, () => {}, () => {});
  layout.openCommands();
  const search = every(root).find((n) => n.tagName === "input" && n.type === "search");
  const results = every(root).find((n) => n.id === "workspace-command-results");
  const shown = (query) => {
    search.value = query;
    search.dispatch("input");
    return every(results).filter((n) => n.getAttribute?.("role") === "option").map((n) => n.children[0].textContent);
  };
  assert.deepEqual(shown("open"), ["Open Chat", "Open Library"]);
  assert.deepEqual(shown("meeting"), [], "Record meeting is still in the palette");
});

/*
 * Budgets and coordination belong to a team workspace. Offered without one, both buttons opened the project
 * editor on its specification tab, the Resources refresh sat disabled with nothing to refresh, and three
 * sentences sent people to a "Projects" page the rail does not have.
 */
test("Team and Resources offer project budgets and coordination only while a team workspace is connected", () => {
  const root = new FakeElement("div");
  for (const id of ["team-actions", "resource-actions", "team-workers", "resource-models", "resource-balances"]) {
    const node = new FakeElement("div");
    node.id = id;
    root.append(node);
  }
  const navigated = [];
  const hubs = mountWorkspaceHubs(root, { navigate: (view) => navigated.push(view), message() {}, group() {} });
  const buttons = () => every(root).filter((n) => n.tagName === "button");
  const find = (name) => buttons().find((b) => b.textContent === name || b.getAttribute("aria-label") === name);
  for (const name of ["Project budgets", "Open project coordination", "Refresh resources"]) {
    assert.ok(find(name), `${name} is missing entirely`);
    assert.equal(find(name).hidden, true, `${name} is offered with no team workspace to act on`);
  }
  assert.doesNotMatch(words(root), /Projects/, "no sentence points at a page the rail does not have");
  assert.match(words(root), /Settings › Team workspace/);
  hubs.setConnection({ policy: async () => ({}) }, null);
  for (const name of ["Project budgets", "Open project coordination", "Refresh resources"]) {
    assert.equal(find(name).hidden, false, `${name} is not offered once a team workspace is connected`);
  }
  find("Project budgets").dispatch("click");
  find("Open project coordination").dispatch("click");
  assert.deepEqual(navigated, ["projects", "projects"]);
  hubs.setConnection(null, null);
  assert.equal(find("Project budgets").hidden, true, "disconnecting takes them away again");
  assert.match(words(root), /Settings › Team workspace/);
});

test("no page carries the Meetings recorder, and each says where meetings went", () => {
  for (const page of ["index.html", "local.html", "production.html", "demo.html"]) {
    const html = readFileSync(new URL(`../${page}`, import.meta.url), "utf8");
    assert.doesNotMatch(html, /team-meeting-tools|<h3>Meetings<\/h3>|Record meeting/, `${page} still offers meeting recording`);
    assert.match(html, /Meeting files are processed in the Library\./, `${page} does not say the recorder is withheld`);
  }
});
