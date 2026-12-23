import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { FIRST_ROWS, folderWords, readStoredFiles, renderStoredFiles } from "../dist/src/stored-files-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}
const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");
const rows = (host) => collect(host, (n) => n.dataset?.storedFile !== undefined);
const byClass = (host, name) => collect(host, (n) => String(n.className ?? "").split(/\s+/).includes(name))[0];

const file = (name, over = {}) => ({
  path: `/Users/me/.mixle-agent/daemon/dropped/abc/${name}`, name, origin: "chat", folder: null, passages: 3, modality: "text",
  read_at: "2026-09-27T10:00:00.000Z", ...over,
});
const published = (files, over = {}) => ({ total: files.length, passages: files.length * 3, files, history_passages: 0, unfiled: 0, ...over });

test("an older daemon's silence is not an empty store, and a row without a path is dropped", () => {
  assert.equal(readStoredFiles(undefined).present, false);
  const read = readStoredFiles(published([file("a.md"), { name: "no path" }, { path: "relative/b.md" }]));
  assert.equal(read.present, true);
  assert.deepEqual(read.files.map((f) => f.name), ["a.md"]);
});

test("the Library lists the stored files, a page at a time, filterable, each opening what was read from it", () => {
  installFakeDOM();
  const host = document.createElement("div");
  const opened = [];
  const names = ["pump-note.wav", "L-30.las", "section.png", "porosity.csv", "well-tops.xlsx", "notes.md", "survey.docx", "grid.grd", "store.py", "report.pdf"];
  const stored = readStoredFiles(published(names.map((name, i) => file(name, i === 1
    ? { path: "/Users/me/wells/L-30.las", origin: "folder", folder: "/Users/me/wells", passages: 12 }
    : {})), { unfiled: 4 }));
  renderStoredFiles(host, stored, { showFacts: (f) => opened.push(f.path) });

  assert.equal(host.hidden, false);
  assert.match(text(host), /10 files read into 30 passages\./);
  assert.doesNotMatch(text(host), /came from no file/, "passages from no file are Info's to list, not this one's");
  assert.equal(rows(host).length, FIRST_ROWS, "a page, so the import controls below stay in reach");
  assert.match(text(rows(host)[0]), /from a chat · 3 passages · read Sep 27, 2026/);
  assert.match(text(rows(host)[1]), /wells · 12 passages/, "a folder's file says which folder");

  const more = byClass(host, "stored-files-more");
  assert.equal(more.hidden, false);
  assert.equal(more.textContent, "Show all 10");
  more.dispatch("click");
  assert.equal(rows(host).length, 10);

  // A refresh mid-way keeps what was asked for: all rows, and the filter's words.
  const filter = byClass(host, "stored-files-filter");
  filter.value = "pump";
  filter.dispatch("input");
  assert.deepEqual(rows(host).map((r) => r.dataset.storedFile), ["/Users/me/.mixle-agent/daemon/dropped/abc/pump-note.wav"]);
  renderStoredFiles(host, stored, { showFacts: (f) => opened.push(f.path) });
  assert.equal(byClass(host, "stored-files-filter"), filter, "the same box, so its focus and words survive");
  assert.equal(rows(host).length, 1);

  collect(rows(host)[0], (n) => n.dataset?.showFacts !== undefined)[0].dispatch("click");
  assert.deepEqual(opened, ["/Users/me/.mixle-agent/daemon/dropped/abc/pump-note.wav"]);
});

test("a file deep in an added folder says which of its folders it is in", () => {
  const root = "/Users/me/archive/fields";
  assert.equal(folderWords(root, `${root}/notes.md`), "fields");
  assert.equal(folderWords(root, `${root}/decks/slide-7.png`), "fields › decks");
  assert.equal(folderWords(root, `${root}/logs/exports/core/figures/slide-7.png`), "fields › …/core/figures");
  assert.equal(folderWords(`${root}/`, `${root}/a/b.png`), "fields › a", "a trailing separator is the same folder");
  assert.equal(folderWords(root, "/elsewhere/x.png"), "fields");
});

test("an empty store says what adds to it, and a daemon that says nothing hides the list", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderStoredFiles(host, readStoredFiles(published([])));
  assert.match(text(host), /Nothing is stored yet/);
  assert.equal(rows(host).length, 0);
  assert.equal(byClass(host, "stored-files-more").hidden, true);
  renderStoredFiles(host, readStoredFiles(null));
  assert.equal(host.hidden, true);
});

test("files are chosen by the box on their row, and the chosen ones are read again with the model picked", async () => {
  installFakeDOM();
  const host = document.createElement("div");
  const asked = [];
  const stored = readStoredFiles(published([file("scan.png", { modality: "image" }), file("notes.md"), file("log.las")]));
  const options = {
    readAgain: async (files, model) => { asked.push([files.map((f) => f.name), model]); },
    readAgainModels: [{ value: "onsite:base3.6:27b", label: "base3.6:27b" }, { value: "pool:chat-k2.6", label: "chat-k2.6 · pool, remote" }],
    readerNow: "base2.5-vl-local:latest",
  };
  renderStoredFiles(host, stored, options);
  const bar = byClass(host, "stored-files-actions");
  assert.equal(bar.hidden, true, "nothing chosen, nothing to act on");
  const boxes = () => collect(host, (n) => String(n.className ?? "").includes("stored-file-choose"));
  assert.equal(boxes().length, 3);

  boxes()[0].checked = true; boxes()[0].dispatch("change");
  boxes()[2].checked = true; boxes()[2].dispatch("change");
  assert.equal(byClass(host, "stored-files-actions").hidden, false);
  assert.equal(byClass(host, "stored-files-chosen").textContent, "2 files chosen");
  const model = byClass(host, "stored-files-model");
  assert.deepEqual(model.children.map((o) => o.textContent), ["As set in Readers · base2.5-vl-local:latest", "base3.6:27b", "chat-k2.6 · pool, remote"]);

  // A refresh keeps what was chosen.
  renderStoredFiles(host, stored, options);
  assert.equal(collect(host, (n) => n.dataset?.chosen === "true").length, 2);

  model.value = "onsite:base3.6:27b";
  byClass(host, "stored-files-again").dispatch("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(asked, [[["scan.png", "log.las"], "onsite:base3.6:27b"]]);
  assert.equal(byClass(host, "stored-files-actions").hidden, true, "the choice is let go once they are queued");

  boxes()[1].checked = true; boxes()[1].dispatch("change");
  byClass(host, "stored-files-model").value = "";
  byClass(host, "stored-files-again").dispatch("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(asked[1], [["notes.md"], null], "the reader in Settings is asked for as no model");

  boxes()[0].checked = true; boxes()[0].dispatch("change");
  byClass(host, "stored-files-clear").dispatch("click");
  assert.equal(byClass(host, "stored-files-actions").hidden, true);
});

test("without a way to read again, rows cannot be chosen", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderStoredFiles(host, readStoredFiles(published([file("a.md")])), { showFacts: () => {} });
  assert.equal(collect(host, (n) => String(n.className ?? "").includes("stored-file-choose")).length, 0);
});

/*
 * Found on 2026-09-28: with 2,308 files held the Library is given the newest 300, the filter searched only
 * those, and the button under them offered to "Show all 300".
 */
test("past the newest the list holds, the button says so and the filter asks the store", async () => {
  installFakeDOM();
  const host = document.createElement("div");
  const newest = Array.from({ length: 12 }, (_, i) => file(`note-${2000 + i}.md`, { path: `/data/many/note-${2000 + i}.md`, origin: "folder", folder: "/data/many" }));
  const stored = readStoredFiles(published(newest, { total: 2308 }));
  const asked = [];
  const older = { path: "/data/many/note-1500.md", name: "note-1500.md", origin: "folder", folder: "/data/many", passages: 1, modality: "text", readAt: "" };
  const content = { path: "/data/many/note-0007.md", name: "note-0007.md", origin: "folder", folder: "/data/many", passages: 1, modality: "text", readAt: "" };
  renderStoredFiles(host, stored, { findFiles: async (text) => { asked.push(text); return [older, content]; } });
  assert.equal(byClass(host, "stored-files-more").textContent, "Show 12 of 2,308, the newest from each folder in turn");

  const filter = byClass(host, "stored-files-filter");
  filter.value = "note-1500";
  filter.dispatch("input");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(asked, ["note-1500"], "asked once the typing paused");
  assert.deepEqual(rows(host).map((row) => row.dataset.storedFile), ["/data/many/note-1500.md"],
    "the store's answer joins the list, kept to files whose name answers what was typed");
});

/*
 * Found on 2026-09-29 at 1024px: base.css gives every input `width: 100%`, so the row's box took 705px of
 * 725 and every file name was pushed past the list's right edge and clipped; a rule left from the removed
 * Open button also kept the name, now itself a button, from shrinking. The fake DOM lays nothing out, so
 * the stylesheet is what is checked.
 */
test("a file's box is only as wide as a box, and its name is not held at full width", () => {
  const css = readFileSync(new URL("../styles/library.css", import.meta.url), "utf8");
  assert.match(css, /\.stored-files li \.stored-file-choose \{[^}]*width: auto;/);
  assert.doesNotMatch(css, /\.stored-files li button \{/, "no rule sizes every button in a row, the name among them");
});
