import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

// What the frame reaches for beyond the fixture.
globalThis.window ??= {};
window.dispatchEvent ??= () => true;
document.createElementNS = (_ns, tag) => new FakeElement(tag);
document.documentElement = new FakeElement("html");
const keydown = [];
document.addEventListener = (type, run) => { if (type === "keydown") keydown.push(run); };
globalThis.HTMLInputElement ??= class {};
globalThis.HTMLElement ??= FakeElement;
FakeElement.prototype.showModal ??= function () { this.open = true; };
FakeElement.prototype.close ??= function () { this.open = false; };
FakeElement.prototype.scrollIntoView ??= function () {};

const { mountWorkspaceLayout } = await import("../dist/src/workspace-layout.js");
const { holdsShortcutKey } = await import("../dist/src/shortcut-keys.js");
const { setLocale } = await import("./i18n-fixture.mjs");

/*
 * The frame around every view, in the language chosen.
 *
 * Live, after choosing 简体中文 — "225 of 225 interface strings are translated" — and reloading: the
 * rail still said Team and Resources, the header said Chat, the command palette was entirely English,
 * and searching the palette for the rail's own 设置 found "No matching commands". The palette's labels
 * had been read from the rail once, at mount, before the language was applied.
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];

function frame(navigate = () => {}) {
  const root = new FakeElement("main");
  root.style.setProperty = () => {};
  root.isConnected = true;
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => {
    // The header's lookup of a view's label, a descendant selector the fixture cannot parse.
    const label = /^\[data-view-target="([^"]+)"\] \.nav-label$/.exec(selector);
    if (label) return every(root).find((n) => n.dataset?.viewTarget === label[1])?.children[0] ?? null;
    try { return find(selector); } catch { return null; }
  };
  const findAll = root.querySelectorAll.bind(root);
  root.querySelectorAll = (selector) => { try { return findAll(selector); } catch { return []; } };
  const footer = new FakeElement("footer");
  footer.className = "workspace-statusbar";
  const appearance = new FakeElement("section");
  appearance.id = "workspace-appearance";
  const rail = new FakeElement("nav");
  for (const [view, name] of [["messenger", "Chat"], ["admin", "Settings"]]) {
    const tab = new FakeElement("button");
    tab.dataset.viewTarget = view;
    const label = new FakeElement("span");
    label.className = "nav-label";
    label.textContent = name;
    tab.append(label);
    rail.append(tab);
  }
  root.append(appearance, rail, footer);
  const layout = mountWorkspaceLayout(root, navigate, () => {});
  // What `renderLocalisedChrome` does to the rail before asking the frame to follow.
  const translateRail = (names) => {
    for (const tab of every(rail).filter((n) => n.dataset?.viewTarget)) {
      tab.children[0].textContent = names[tab.dataset.viewTarget];
    }
  };
  return { root, layout, translateRail, footer, appearance };
}

test("the footer command button, palette and appearance settings follow a change of language", () => {
  setLocale("en");
  const { root, layout, translateRail, footer, appearance } = frame();
  const text = (node) => every(node).map((n) => n.textContent ?? "").join(" | ");
  assert.match(text(footer), /Search commands/);
  assert.match(text(appearance), /Interface size/);

  setLocale("zh-Hans");
  translateRail({ messenger: "对话", admin: "设置" });
  layout.relabel();
  assert.match(text(footer), /搜索命令…/, "the palette button stayed English");
  assert.match(text(appearance), /界面大小/, "the appearance settings stayed English");
  assert.match(text(appearance), /跟随系统/, "the theme options stayed English");
  assert.doesNotMatch(text(appearance), /Interface size|Follow system/);

  const command = every(footer).find((n) => n.id === "workspace-command-button");
  command.dispatch("click");
  assert.equal(every(root).find((n) => n.id === "workspace-commands").open, true);
  const search = every(root).find((n) => n.tagName === "input" && n.type === "search");
  assert.equal(search.placeholder, "你想做什么？");
  const results = every(root).find((n) => n.id === "workspace-command-results");
  const shown = () => every(results).filter((n) => n.getAttribute?.("role") === "option").map((n) => n.children[0].textContent);

  // By the rail's own word for it, which found nothing.
  search.value = "设置";
  search.dispatch("input");
  assert.deepEqual(shown(), ["打开设置"]);
  // And by the English, for somebody who types it.
  search.value = "settings";
  search.dispatch("input");
  assert.deepEqual(shown(), ["打开设置"]);
  search.value = "font";
  search.dispatch("input");
  assert.deepEqual(shown(), ["自定义外观和布局"]);
  setLocale("en");
});

test("the shortcut key is Command on a Mac and Control elsewhere, never either", () => {
  // Control+B in a macOS text field moves the caret back one character; this took it and hid the list.
  assert.equal(holdsShortcutKey({ metaKey: false, ctrlKey: true }, true), false);
  assert.equal(holdsShortcutKey({ metaKey: true, ctrlKey: false }, true), true);
  assert.equal(holdsShortcutKey({ metaKey: false, ctrlKey: true }, false), true);
  assert.equal(holdsShortcutKey({ metaKey: true, ctrlKey: false }, false), false);
});

test("on a Mac, Control+B typed in the composer leaves the chat list alone; Command+B toggles it", () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { platform: "MacIntel", userAgent: "Macintosh" }, configurable: true });
  try {
    keydown.length = 0;
    const { root } = frame();
    const press = (keys) => {
      let prevented = false;
      const event = { key: "b", shiftKey: false, isComposing: false, defaultPrevented: false, metaKey: false, ctrlKey: false, ...keys,
        preventDefault() { prevented = true; } };
      for (const run of keydown) run(event);
      return prevented;
    };
    assert.equal(root.dataset.historyVisible, "true");
    assert.equal(press({ ctrlKey: true }), false, "Control+B was taken from the text field");
    assert.equal(root.dataset.historyVisible, "true", "Control+B hid the chat list");
    assert.equal(press({ metaKey: true }), true);
    assert.equal(root.dataset.historyVisible, "false");
  } finally {
    if (real) Object.defineProperty(globalThis, "navigator", real);
  }
});

test("the language note is written in the chosen language from the first render, not only after a change", async () => {
  const { WorkbenchApp } = await import("../dist/src/app.js");
  const root = new FakeElement("main");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const picker = new FakeElement("select");
  picker.id = "language-pick";
  const note = new FakeElement("p");
  note.id = "language-note";
  root.append(picker, note);
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, experienceMode: "simple", workspaceLayout: null, announce() {},
    preferences: { load: () => ({ language: "zh-Hans" }), save() {} },
  });
  try {
    // boot.ts applies the stored language before the application is built; Settings only describes it.
    setLocale("zh-Hans");
    app.bindLanguage();
    assert.equal(picker.value, "zh-Hans");
    assert.match(note.textContent, /界面语言为/, `the note came up in English after a reload: ${note.textContent}`);
  } finally {
    setLocale("en");
  }
});

test("while replies wait for a verdict, the palette offers them and opens Settings where they are listed", () => {
  setLocale("en");
  globalThis.HTMLDetailsElement ??= class {};
  const went = [];
  const { root, footer } = frame((view) => went.push(view));
  every(footer).find((n) => n.id === "workspace-command-button").dispatch("click");
  const search = every(root).find((n) => n.tagName === "input" && n.type === "search");
  const results = every(root).find((n) => n.id === "workspace-command-results");
  const shown = () => every(results).filter((n) => n.getAttribute?.("role") === "option").map((n) => n.children[0].textContent);
  search.value = "judge";
  search.dispatch("input");
  assert.deepEqual(shown(), [], "nothing to judge, nothing offered");

  const list = new FakeElement("div");
  list.dataset.routing = "to-judge";
  const first = new FakeElement("button");
  list.append(first);
  root.append(list);
  search.dispatch("input");
  assert.deepEqual(shown(), ["Judge recent replies"]);
  every(results).find((n) => n.getAttribute?.("role") === "option").dispatch("click");
  assert.deepEqual(went, ["admin"]);
  assert.equal(list.scrolledIntoView, true);
  assert.equal(first.focused, true, "the first verdict has the focus");
});
