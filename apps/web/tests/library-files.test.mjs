import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
FakeElement.prototype.select ??= function () {};

const { mountKnowledgeExplorer } = await import("../dist/src/panel-explorer.js");
const { claimsToItems } = await import("../dist/src/knowledge-explorer.js");
const { cellRef, columnName, isSpreadsheetPath, readSpreadsheet, readSpreadsheetSaved } = await import("../dist/src/spreadsheet-data.js");
const { mountSpreadsheet } = await import("../dist/src/spreadsheet-view.js");
const { mountDataView } = await import("../dist/src/data-view.js");

/*
 * What a file in the Library shows: the file.
 *
 * A picture read from a meeting folder showed its description and "The picture itself was never
 * stored" while the daemon served that very file. A workbook showed every cell run together as one
 * column of text, and could not be changed.
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const words = (node) => every(node).map((n) => n.textContent ?? "").join(" | ");
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function explorer(claims, options = {}) {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const handle = mountKnowledgeExplorer(root, {
    items: () => claimsToItems(claims), artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {}, ...options,
  });
  const open = (label) => {
    const row = every(root).find((n) => String(n.className).includes("kx-open") && words(n).includes(label));
    assert.ok(row, `no row for ${label}`);
    for (const run of row.listeners.get("click") ?? []) run({});
  };
  return { root, handle, open };
}

/* ----------------------------------------------------------------------------------- pictures */

test("a picture read from a folder is fetched from where it lies, not declared lost", async () => {
  const fetched = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (href) => { fetched.push(String(href)); return new Promise(() => {}); };
  try {
    const path = "/Users/me/standup/ddad1d07.png";
    const { root, handle, open } = explorer([{
      claim_id: "c1", statement: "A screenshot of a results table.", state: "supported", confidence: 0.7, evidence_ids: [],
      modality: "image", basis: "described", source_path: path, media_type: "image/png", artifact_ref: null,
    }], { pictureHref: (p) => `http://127.0.0.1:8732/v1/preview?path=${encodeURIComponent(p)}` });
    open("A screenshot of a results table.");
    await settle();
    const viewer = every(root).find((n) => String(n.className).includes("kx-viewer"));
    assert.ok(every(viewer).some((n) => n.tagName === "img"), "no picture was drawn");
    assert.doesNotMatch(words(viewer), /never stored/);
    assert.deepEqual(fetched, [`http://127.0.0.1:8732/v1/preview?path=${encodeURIComponent(path)}`]);
    handle.destroy();
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("without a way to fetch it, the pane still says the picture was not kept rather than drawing a broken one", () => {
  const { root, handle, open } = explorer([{
    claim_id: "c1", statement: "A screenshot.", state: "supported", confidence: 0.7, evidence_ids: [],
    modality: "image", basis: "described", source_path: "/x/y.png", media_type: "image/png", artifact_ref: null,
  }]);
  open("A screenshot.");
  const viewer = every(root).find((n) => String(n.className).includes("kx-viewer"));
  assert.match(words(viewer), /never stored/);
  assert.equal(every(viewer).some((n) => n.tagName === "img"), false);
  handle.destroy();
});

test("a recording read from a folder plays from where it lies, beside its transcript", () => {
  const path = "/Users/me/standup/09-11 standup.mp3";
  const { root, handle, open } = explorer([{
    claim_id: "a1", statement: "那个最近很多出差的", state: "supported", confidence: 0.6, evidence_ids: [],
    modality: "audio", basis: "described", source_path: path, media_type: "audio/mpeg", artifact_ref: null,
  }], { mediaHref: (p) => `http://127.0.0.1:8732/v1/preview/media?path=${encodeURIComponent(p)}` });
  open("那个最近很多出差的");
  const viewer = every(root).find((n) => String(n.className).includes("kx-viewer"));
  const player = every(viewer).find((n) => n.tagName === "audio");
  assert.ok(player, "no player for the recording");
  assert.equal(player.src, `http://127.0.0.1:8732/v1/preview/media?path=${encodeURIComponent(path)}`);
  assert.doesNotMatch(words(viewer), /never stored/);
  handle.destroy();
});

/* ------------------------------------------------------------------------------- spreadsheets */

const workbook = (overrides = {}) => ({
  schema_version: "1.0.0", path: "/w/实验记录0911.xlsx", name: "实验记录0911.xlsx", sha256: "a".repeat(64), size_bytes: 76511,
  modified_at: "2026-09-11T02:11:00.000Z",
  sheets: [
    { name: "训练记录", rows: 2, columns: 3, truncated: false, cells: [["模型", "MSEarth-MCQ", "合计"], ["Base3.5-4B", "53.56", "107.12"]], kinds: { B2: "number", C2: "formula" } },
    { name: "评测", rows: 1, columns: 1, truncated: true, total_rows: 9000, total_columns: 300, cells: [["x"]], kinds: {} },
  ],
  ...overrides,
});

test("A1 references and column names count the way a spreadsheet does", () => {
  assert.equal(cellRef(0, 0), "A1");
  assert.equal(cellRef(2, 1), "B3");
  assert.equal(columnName(25), "Z");
  assert.equal(columnName(26), "AA");
  assert.equal(columnName(701), "ZZ");
  assert.equal(columnName(702), "AAA");
  assert.equal(isSpreadsheetPath("/a/b.XLSX"), true);
  assert.equal(isSpreadsheetPath("/a/b.docx"), false);
});

test("a daemon reply of the wrong shape is refused before anything is drawn from it", () => {
  const doc = readSpreadsheet(workbook());
  assert.equal(doc.sheets[1].totalRows, 9000);
  assert.deepEqual(doc.sheets[0].kinds, { B2: "number", C2: "formula" });
  assert.throws(() => readSpreadsheet({ ...workbook(), schema_version: "2.0.0" }), /format this app does not read/);
  assert.throws(() => readSpreadsheet(workbook({ sheets: [{ name: "s", rows: 2, columns: 1, cells: [["a"]], kinds: {} }] })), /rows it says/);
  assert.throws(() => readSpreadsheet(workbook({ sheets: [{ name: "s", rows: 1, columns: 2, cells: [["a"]], kinds: {} }] })), /wrong width/);
  assert.deepEqual(readSpreadsheetSaved({ sha256: "b", previous_sha256: "a", backup_path: "/bk", edited: 2, reread: { job_id: "j", path: "/w" } }),
    { sha256: "b", previousSha256: "a", backupPath: "/bk", edited: 2, reread: { jobId: "j", path: "/w" } });
});

function sheetView({ load, save, editable = true }) {
  const host = new FakeElement("div");
  const find = host.querySelector.bind(host);
  host.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const loads = [];
  const saves = [];
  const view = mountSpreadsheet(host, "/w/实验记录0911.xlsx", {
    load: async (path) => { loads.push(path); return readSpreadsheet(await load(loads.length)); },
    // Read the way the gateway reads it, so the view sees what production hands it.
    save: async (input) => { saves.push(input); return readSpreadsheetSaved(await save(input)); },
  }, { editable });
  const cell = (ref) => every(host).find((n) => n.dataset?.cell === ref);
  const button = (label) => every(host).find((n) => n.tagName === "button" && n.textContent === label);
  const type = (ref, value, key = "Enter") => {
    for (const run of cell(ref).listeners.get("click") ?? []) run({});
    const input = every(cell(ref)).find((n) => n.tagName === "input");
    assert.ok(input, `${ref} did not open for editing`);
    input.value = value;
    input.dispatch("keydown", { key });
  };
  return { host, view, loads, saves, cell, button, type };
}

test("a workbook opens as its cells, one sheet at a time, and says when it shows only part", async () => {
  const { host, view, cell, button } = sheetView({ load: () => workbook(), save: () => { throw new Error("no"); } });
  await settle();
  assert.equal(cell("A1").textContent, "模型");
  assert.equal(cell("B2").textContent, "53.56");
  assert.ok(cell("B2").classList.contains("is-number"));
  assert.ok(cell("C2").classList.contains("is-formula"));
  assert.equal(button("Save changes").disabled, true, "Save was offered with nothing changed");
  const tab = every(host).find((n) => n.getAttribute?.("role") === "tab" && n.textContent === "评测");
  for (const run of tab.listeners.get("click") ?? []) run({});
  assert.match(words(host), /Showing the first 1 rows and 1 columns of 9,000 × 300/);
  view.destroy();
});

test("edits are held until saved, sent with the version they were made against, and the table reloads", async () => {
  const saved = workbook({ sha256: "b".repeat(64) });
  saved.sheets[0].cells[1][1] = "60.1";
  const { host, view, loads, saves, cell, button, type } = sheetView({
    load: (n) => (n === 1 ? workbook() : saved),
    save: async () => ({ sha256: "b".repeat(64), previous_sha256: "a".repeat(64), backup_path: "/ws/.mixle-agent/backups/spreadsheets/x.xlsx", edited: 2, reread: { job_id: "j1", path: "/w/实验记录0911.xlsx" } }),
  });
  await settle();
  type("B2", "60.1");
  type("A2", "Base3.5-4B-sft", "Tab");
  assert.equal(cell("B2").textContent, "60.1");
  assert.ok(cell("B2").classList.contains("is-edited"));
  assert.match(words(host), /2 cells changed, not saved yet/);
  assert.equal(button("Save changes").disabled, false);

  for (const run of button("Save changes").listeners.get("click") ?? []) await run({});
  await settle();
  assert.deepEqual(saves, [{ path: "/w/实验记录0911.xlsx", expectedSha256: "a".repeat(64), edits: [
    { sheet: "训练记录", cell: "B2", value: "60.1" }, { sheet: "训练记录", cell: "A2", value: "Base3.5-4B-sft" },
  ] }]);
  assert.equal(loads.length, 2, "the table was not read again after saving");
  assert.match(words(host), /Saved 2 cells\. The previous version is kept at \/ws\/\.mixle-agent\/backups\/spreadsheets\/x\.xlsx\. The Library is reading the file again\./);
  assert.equal(cell("B2").classList.contains("is-edited"), false);
  view.destroy();
});

test("a file that changed since it was opened is not overwritten, and the reader is told how to recover", async () => {
  const { host, view, cell, button, type } = sheetView({
    load: () => workbook(),
    save: async () => { throw Object.assign(new Error("changed"), { status: 409, code: "changed" }); },
  });
  await settle();
  type("B2", "1");
  for (const run of button("Save changes").listeners.get("click") ?? []) await run({});
  await settle();
  assert.match(words(host), /This file changed after it was opened, so nothing was saved/);
  assert.equal(button("Reload").hidden, false);
  assert.equal(cell("B2").textContent, "1", "the unsaved edit was thrown away before the reader chose to");
  view.destroy();
});

test("a formula cell is not opened for editing, because a typed value would erase the formula", async () => {
  const { host, view, cell } = sheetView({ load: () => workbook(), save: () => { throw new Error("no"); } });
  await settle();
  for (const run of cell("C2").listeners.get("click") ?? []) run({});
  assert.equal(every(cell("C2")).some((n) => n.tagName === "input"), false);
  assert.match(words(host), /C2 holds a formula/);
  view.destroy();
});

test("in the Library a workbook is read-only: no Save, and a click opens nothing", async () => {
  const { host, view, cell, button } = sheetView({ load: () => workbook(), save: () => { throw new Error("no"); }, editable: false });
  await settle();
  assert.equal(button("Save changes").hidden, true);
  assert.equal(button("Discard").hidden, true);
  for (const run of cell("B2").listeners.get("click") ?? []) run({});
  assert.equal(every(cell("B2")).some((n) => n.tagName === "input"), false, "a read-only cell opened for editing");
  assert.match(words(host), /Read-only\./);
  view.destroy();
});

test("the Library's viewer opens a workbook as a table when it can reach one, read-only", async () => {
  const host = new FakeElement("div");
  const find = host.querySelector.bind(host);
  host.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const handle = mountDataView(host, {
    kind: "document", path: "/w/实验记录0911.xlsx", label: "实验记录0911.xlsx", href: null, mediaType: null, sizeBytes: null,
    text: "模型 MSEarth-MCQ 合计 Base3.5-4B 53.56 107.12",
    spreadsheet: { load: async () => readSpreadsheet(workbook()), save: async () => { throw new Error("no"); } },
  });
  await settle();
  assert.ok(every(host).some((n) => n.tagName === "table"), "the workbook was not drawn as a table");
  const save = every(host).find((n) => n.tagName === "button" && n.textContent === "Save changes");
  assert.equal(save?.hidden, true, "the Library offered to save a file");
  handle.destroy();
});
