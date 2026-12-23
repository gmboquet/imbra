import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_LAYOUT, LAYOUT_KEY, decodeLayout, readLayout, matchingCommands } from "../dist/src/workspace-layout.js";

test("saved workspace choices survive reload independently of conversation data", () => {
  const custom = { ...DEFAULT_LAYOUT, interfaceSize: 16, chatSize: 18, history: false,
    navLabels: false, researchSplit: true, historyWidth: 288, researchWidth: 560, theme: "dark", sendShortcut: "modifier" };
  const values = new Map([[LAYOUT_KEY, JSON.stringify(custom)], ["imbra.app:conversations", "untouched chat edits"]]);
  assert.deepEqual(readLayout({ getItem: key => values.get(key) ?? null }), custom);
  assert.equal(values.get("imbra.app:conversations"), "untouched chat edits");
  assert.equal(values.size, 2);
});

test("damaged or unavailable preferences cannot make the workspace unusable", () => {
  assert.deepEqual(readLayout(null), DEFAULT_LAYOUT);
  assert.deepEqual(readLayout({ getItem: () => "{broken" }), DEFAULT_LAYOUT);
  assert.deepEqual(readLayout({ getItem: () => { throw new Error("Storage disabled"); } }), DEFAULT_LAYOUT);
  const recovered = decodeLayout({ interfaceSize: -40, chatSize: 1000, historyWidth: 99999, researchWidth: -1,
    history: "false", navLabels: null, theme: "custom-code", density: "unknown" });
  assert.equal(recovered.interfaceSize, 12); assert.equal(recovered.chatSize, 22);
  assert.equal(recovered.historyWidth, 420); assert.equal(recovered.researchWidth, 320);
  assert.equal(recovered.history, true); assert.equal(recovered.navLabels, DEFAULT_LAYOUT.navLabels);
  assert.equal(recovered.theme, "system"); assert.equal(recovered.density, "compact");
  assert.equal(recovered.sendShortcut, "enter");
  assert.equal(decodeLayout({ sendShortcut: "invalid" }).sendShortcut, "enter");
});

test("command search matches intent words without invoking any action", () => {
  let invoked = false;
  const commands = [
    { id: "appearance", label: "Customize appearance and layout", detail: "Fonts text size theme density settings", run: () => { invoked = true; } },
    { id: "files", label: "Add files to chat", detail: "Attach documents images research", run: () => { invoked = true; } },
  ];
  assert.deepEqual(matchingCommands(commands, " TEXT size ").map(item => item.id), ["appearance"]);
  assert.deepEqual(matchingCommands(commands, "research files").map(item => item.id), ["files"]);
  assert.deepEqual(matchingCommands(commands, "unknown command"), []);
  assert.equal(invoked, false);
});

test("a command whose name holds the words comes before one that answers to them only as a keyword", () => {
  // Found on 2026-10-01: "watched" listed "Open Library" first, and Enter opened the Library at Files.
  const commands = [
    { id: "open-library", label: "Open Library", detail: "", keywords: "files folders watched stores", run() {} },
    { id: "files", label: "Add files to chat", detail: "Attach documents, images or research from watched folders", run() {} },
    { id: "watched", label: "Library: Watched folders", detail: "", run() {} },
  ];
  assert.deepEqual(matchingCommands(commands, "watched").map(item => item.id), ["watched", "files", "open-library"]);
  assert.deepEqual(matchingCommands(commands, "").map(item => item.id), ["open-library", "files", "watched"], "with nothing typed, the list's own order");
});
