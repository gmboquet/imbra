import assert from "node:assert/strict";
import test from "node:test";

import { readReaders, renderPictureReader } from "../dist/src/readers-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

const extension = (over = {}) => ({
  picture: {
    chosen: null,
    effective: { value: "onsite:base2.5-vl-local:latest", model: "base2.5-vl-local:latest", provider: "onsite", local: true, how: "automatic" },
    options: [
      { value: "onsite:base3.6:27b", model: "base3.6:27b", provider: "onsite", local: true },
      { value: "onsite:base2.5-vl-local:latest", model: "base2.5-vl-local:latest", provider: "onsite", local: true },
      { value: "pool:chat-k2.6", model: "chat-k2.6", provider: "pool", local: false },
    ],
    ...over,
  },
});

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}

test("an older daemon says nothing about readers, and nothing is drawn for it", () => {
  installFakeDOM();
  const readers = readReaders(undefined);
  assert.equal(readers.present, false);
  const host = document.createElement("div");
  renderPictureReader(host, readers, { choose: async () => true });
  assert.equal(host.hidden, true);
});

test("Settings offers the machine's own choice first, by name, then every model that can read pictures", async () => {
  installFakeDOM();
  const host = document.createElement("div");
  const asked = [];
  renderPictureReader(host, readReaders(extension()), { choose: async (picture) => { asked.push(picture); return true; } });
  const select = collect(host, (n) => n.tagName === "select")[0];
  assert.deepEqual(select.children.map((o) => o.textContent), [
    "Automatic · base2.5-vl-local:latest", "base3.6:27b", "base2.5-vl-local:latest", "chat-k2.6 · pool, remote",
  ]);
  assert.equal(select.value, "", "nothing chosen is the automatic entry");
  const note = collect(host, (n) => String(n.className).includes("reader-note"))[0];
  assert.ok(note.hidden && note.textContent === "", "the menu names the model; nothing under it says so again");

  select.value = "onsite:base3.6:27b";
  select.dispatch("change");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(asked, ["onsite:base3.6:27b"]);
  select.value = "";
  select.dispatch("change");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(asked, ["onsite:base3.6:27b", null], "automatic is asked for as no choice");
});

test("a chosen reader is named as chosen in Settings", () => {
  installFakeDOM();
  const readers = readReaders(extension({ chosen: "onsite:base3.6:27b", effective: { value: "onsite:base3.6:27b", model: "base3.6:27b", provider: "onsite", local: true, how: "chosen" } }));
  const host = document.createElement("div");
  renderPictureReader(host, readers, { choose: async () => true });
  assert.equal(collect(host, (n) => n.tagName === "select")[0].value, "onsite:base3.6:27b");
  assert.ok(collect(host, (n) => String(n.className).includes("reader-note"))[0].hidden);
});

test("with nothing that can read pictures, the line under the menu says so", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderPictureReader(host, readReaders({ picture: { chosen: null, effective: null, options: [] } }), { choose: async () => true });
  const note = collect(host, (n) => String(n.className).includes("reader-note"))[0];
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /\S/);
});
