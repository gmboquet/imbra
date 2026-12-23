import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
const { mountSectionFilter } = await import("../dist/src/section-filter.js");

const words = { label: "Search settings", none: (query) => `No setting mentions “${query}”.` };
function page() {
  const body = document.createElement("div");
  const section = (tag, text) => { const node = document.createElement(tag); node.textContent = text; body.append(node); return node; };
  const appearance = section("section", "Appearance and layout Theme Follow system Light Dark");
  const language = section("details", "Language English 简体中文");
  const requests = section("details", "Request defaults How requests run Time limit");
  language.open = false; requests.open = true;
  return { body, appearance, language, requests };
}
const type = (filter, text) => { filter.element.value = text; filter.element.dispatch("input"); };
const shown = (body) => body.children.filter((node) => node.tagName !== "p" && node.dataset.filteredOut !== "true");

test("a search keeps the sections that mention every word, and opens a collapsed one that matches", () => {
  const { body, appearance, language, requests } = page();
  const filter = mountSectionFilter(body, words, () => {});
  assert.equal(filter.element.placeholder, "Search settings");
  type(filter, "  THEME dark ");
  assert.deepEqual(shown(body), [appearance], "matching is by every word, whatever the case");
  type(filter, "language");
  assert.deepEqual(shown(body), [language]);
  assert.equal(language.open, true, "a matching collapsed section is opened while the search holds");
  type(filter, "");
  assert.equal(shown(body).length, 3);
  assert.equal(language.open, false, "clearing closes what the search opened");
  assert.equal(requests.open, true, "and leaves open what was open before");
});

test("nothing matching says so, and Escape clears the search before the page sees it", () => {
  const { body } = page();
  const filter = mountSectionFilter(body, words, () => {});
  type(filter, "zzqx");
  const empty = body.children.find((node) => node.tagName === "p");
  assert.equal(empty.hidden, false);
  assert.equal(empty.textContent, "No setting mentions “zzqx”.");
  let escaped = false;
  filter.element.dispatch("keydown", { key: "Escape", preventDefault() {}, stopPropagation() { escaped = true; } });
  assert.equal(filter.element.value, "");
  assert.equal(escaped, true, "the first Escape is the search's");
  assert.equal(empty.hidden, true);
  assert.equal(shown(body).length, 3);
});

test("a setting is discoverable by a common name, and Enter focuses it without changing it", () => {
  const { body, appearance, language } = page();
  const label = document.createElement("label");
  label.textContent = "Chat text size";
  const size = document.createElement("select");
  size.id = "layout-chatSize";
  size.value = "16";
  size.matches = () => false;
  size.getClientRects = () => [{}];
  label.control = size;
  label.append(size);
  appearance.append(label);
  const filter = mountSectionFilter(body, words, () => {});
  body.scrollTop = 200;
  type(filter, "chat font");
  assert.deepEqual(shown(body), [appearance]);
  assert.equal(body.scrollTop, 0);
  assert.equal(label.dataset.settingMatch, "true");
  filter.element.dispatch("keydown", { key: "Enter" });
  assert.equal(document.activeElement, size);
  assert.equal(size.value, "16");
  type(filter, "language");
  assert.equal(language.open, true);
  filter.clear();
  assert.equal(language.open, false, "a shortcut or connection link clears the previous filter");
  assert.equal(filter.element.value, "");
  assert.equal(label.dataset.settingMatch, undefined);
  assert.deepEqual(shown(body).length, 3);
});

test("within a matching section, the collapsed items that match are opened and the rest set aside until the search is cleared", () => {
  // Found on 2026-10-01: "routing" opened Advanced runtime settings and left its Routing diagnostic closed among eight others.
  const body = document.createElement("div");
  const advanced = document.createElement("details");
  advanced.open = false;
  const item = (text, open = false) => { const node = document.createElement("details"); node.textContent = text; node.open = open; advanced.append(node); return node; };
  const stored = item("Stored knowledge 349 facts");
  const routing = item("Routing 16 replies are waiting for your verdict");
  const training = item("Training 0 examples", true);
  // A browser's textContent holds the items' words too; this DOM's holds only what was set on it.
  advanced.textContent = "Advanced runtime settings Stored knowledge 349 facts Routing 16 replies are waiting for your verdict Training 0 examples";
  body.append(advanced);
  const filter = mountSectionFilter(body, words, () => {});
  type(filter, "routing");
  assert.equal(advanced.open, true);
  assert.equal(routing.open, true, "the one that matches is opened");
  assert.equal(stored.dataset.filteredOut, "true");
  assert.equal(training.dataset.filteredOut, "true", "the others are set aside");
  assert.equal(routing.dataset.filteredOut, undefined);
  type(filter, "advanced");
  assert.equal(stored.dataset.filteredOut, undefined, "words the section holds but none of its items, and every item stays");
  assert.equal(routing.open, false, "and what the search opened is closed again");
  type(filter, "");
  assert.equal(advanced.open, false);
  assert.equal(training.open, true, "an item that was open before is left open");
  assert.equal(training.dataset.filteredOut, undefined);
});
