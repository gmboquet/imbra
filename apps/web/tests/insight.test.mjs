import assert from "node:assert/strict";
import test from "node:test";

import { binLine, indexingLine, readCalibration, readOntology, renderCalibration, renderOntology } from "../dist/src/insight.js";
import { installFakeDOM } from "./dom-fixture.mjs";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}
const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");

test("a daemon that measures nothing is not a daemon that measured zero", () => {
  // An older daemon publishes no calibration at all. Reading that as "measured, and the answer is
  // nothing" would tell somebody their numbers had been checked when they had not.
  assert.equal(readCalibration(undefined).present, false);
  installFakeDOM();
  const host = document.createElement("div");
  renderCalibration(host, readCalibration(undefined));
  assert.match(text(host), /does not measure its own calibration/);
});

test("a calibration too thin to report says so, and shows no figure", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderCalibration(host, readCalibration({
    n: 8, ece: null, brier: null, bins: [],
    verdict: "8 checked pieces against a minimum of 20. Nothing here is calibrated yet.",
  }));
  assert.match(text(host), /minimum of 20/);
  assert.doesNotMatch(text(host), /Expected calibration error/);
  assert.equal(collect(host, (n) => n.dataset?.calibration === "unmeasured").length, 1);
});

test("a bin reads as a sentence anybody can act on", () => {
  // "predicted 0.8, observed 0.55" is a number pair. "Expected 80%, actually 55%" is a finding.
  assert.equal(
    binLine({ from: 0.8, to: 1, n: 20, predicted: 0.8, observed: 0.55 }),
    "Expected 80%, actually 55% over 20 pieces — 25 points worse than expected.",
  );
  assert.match(binLine({ from: 0, to: 0.2, n: 1, predicted: 0.1, observed: 0.1 }), /1 piece — exactly as expected/);
});

test("a measured calibration shows the table the verdict can be checked against", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderCalibration(host, readCalibration({
    n: 40, ece: 0.08, brier: 0.19, verdict: "usable for ranking, not for quoting",
    bins: [{ from: 0.6, to: 0.8, n: 40, predicted: 0.7, observed: 0.62 }],
  }));
  assert.match(text(host), /usable for ranking/);
  assert.match(text(host), /Expected calibration error 0.08/);
  // A verdict nobody can check is an assertion.
  assert.match(text(host), /Expected 70%, actually 62%/);
});

test("a subject is shown with the subjects it travels with", () => {
  // A bare word is a search term. A word with its company is a topic.
  installFakeDOM();
  const host = document.createElement("div");
  renderOntology(host, readOntology({
    items: 1429,
    verdict: "40 subjects across 1429 items, 41 connections.",
    subjects: [{ term: "pptx", items: 20, with: ["xlsx", "docx"] }],
  }));
  assert.match(text(host), /40 subjects across 1429 items/);
  assert.match(text(host), /pptx/);
  assert.match(text(host), /20 items, with xlsx, docx/);
  assert.equal(collect(host, (n) => n.dataset?.subject === "pptx").length, 1);
});

test("an empty store says so instead of rendering an empty list", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderOntology(host, readOntology({ items: 3, verdict: "3 items stored, against the 8 needed.", subjects: [] }));
  assert.match(text(host), /against the 8 needed/);
  assert.equal(collect(host, (n) => n.dataset?.subject !== undefined).length, 0);
});

test("a malformed subject is dropped rather than rendered as a blank row", () => {
  const read = readOntology({ items: 10, verdict: "v", subjects: [{ items: 4 }, { term: "real", items: 4, with: [] }] });
  assert.deepEqual(read.subjects.map((s) => s.term), ["real"]);
});

/*
 * Two kinds of claim, two headings. When the documents name their own sections these *are* the
 * subjects — written by somebody who knew what the pages under them were about. When they do not, this
 * falls back to terms that cluster, which four separate measurements showed does not identify subjects
 * at all. Using the same words for both would present the guess as though it were the fact.
 */
test("stated sections and inferred terms are not described in the same words", () => {
  const { FakeElement } = installFakeDOM();
  const render = (basis) => {
    const root = new FakeElement("section");
    renderOntology(root, readOntology({
      items: 166,
      basis,
      verdict: "30 sections across 166 items.",
      subjects: [{ term: "Promotion gates", items: 5, with: [] }],
    }));
    return collect(root, () => true).map((n) => n.textContent).join(" ");
  };
  const stated = render("stated");
  assert.match(stated, /What this workspace is about/);
  assert.match(stated, /Written by whoever wrote the document, not inferred from it/);
  assert.doesNotMatch(stated, /more often than chance/);

  const inferred = render("inferred");
  assert.match(inferred, /Words that keep company here/);
  assert.match(inferred, /more often than chance/);
  assert.doesNotMatch(inferred, /What this workspace is about/);
});

// An older daemon has no headings to state, so the weaker reading is the safe default.
test("a daemon that says nothing about the basis gets the weaker claim", () => {
  assert.equal(readOntology({ items: 1, verdict: "x", subjects: [] }).basis, "inferred");
  assert.equal(readOntology({ basis: "something-else" }).basis, "inferred");
  assert.equal(readOntology({ basis: "stated" }).basis, "stated");
});

/*
 * The line under "add a folder", which has to answer two different questions at two different times.
 *
 * Written after adding a folder of screenshots to this workspace and watching it run for hours with
 * nothing on screen at all: no count, no event, no way to tell a working index from a stuck one short
 * of `lsof` on the daemon.
 */
test("while a folder is being read, the line says what is being read", () => {
  const shown = indexingLine({
    summary: "Reading folders locally has saved about 1.2M tokens.",
    indexing: "describing with base3.6:27b: docs/shot.png (12 of 55)",
  });
  assert.equal(shown.text, "Reading — describing with base3.6:27b: docs/shot.png (12 of 55)");
  assert.equal(shown.working, true, "a line about work in flight must be marked as such");
});

test("what is being read is said in the interface's language from its parts, and in English without them", async () => {
  const { setLocale } = await import("./i18n-fixture.mjs");
  const raw = {
    indexing: "recognising the words on page 3 of 12: scans/flora.pdf (2 of 5)",
    indexing_now: { step: { code: "recognising-page", values: { page: 3, pages: 12 } }, path: "scans/flora.pdf", done: 1, total: 5 },
  };
  assert.equal(indexingLine(raw).text, "Reading — recognising the words on page 3 of 12: scans/flora.pdf (2 of 5)");
  setLocale("zh-Hant");
  try {
    assert.equal(indexingLine(raw).text, "正在讀取 — 辨識第 3 頁的文字（共 12 頁）：scans/flora.pdf（第 2 個，共 5 個）");
    // Describing the figures of the last file read: the file is the last of the files, not one past them.
    const figures = { ...raw, indexing_now: { step: { code: "describing-figure", values: { figure: 2, of: 5, model: "m" } }, path: "flora.pdf", done: 1, total: 1 } };
    assert.equal(indexingLine(figures).text, "正在讀取 — 用 m 描述第 2 幅圖（共 5 幅）：flora.pdf（第 1 個，共 1 個）");
    // A code it does not know, or no parts at all: the daemon's English, as before.
    const unknown = { ...raw, indexing_now: { ...raw.indexing_now, step: { code: "tracing-contours" } } };
    assert.equal(indexingLine(unknown).text, `Reading — ${raw.indexing}`);
    assert.equal(indexingLine({ indexing: raw.indexing }).text, `Reading — ${raw.indexing}`);
  } finally {
    setLocale("en");
  }
});

test("with nothing being read, the line goes back to what indexing saved", () => {
  const shown = indexingLine({ summary: "Reading folders locally has saved about 1.2M tokens." });
  assert.equal(shown.text, "Reading folders locally has saved about 1.2M tokens.");
  assert.equal(shown.working, false);
});

test("a missing or malformed extension leaves the line empty rather than inventing one", () => {
  for (const raw of [undefined, null, "reading", 42, {}, { indexing: "   " }, { summary: 7 }]) {
    const shown = indexingLine(raw);
    assert.equal(shown.text, "", `should be empty for ${JSON.stringify(raw)}`);
    assert.equal(shown.working, false);
  }
});

/*
 * An empty store is a third state, not a weak version of the fallback.
 *
 * Both real headings describe a *result* — sections the documents named, or terms that turned out to
 * cluster. With nothing stored there is no result, and the fallback won: a first run opened the
 * Knowledge tab on "Words that keep company here" above "Nothing has been stored yet." A newcomer
 * reads a sentence about word company over a panel saying there is nothing, and learns neither what
 * the panel is for nor that they are the one who fills it.
 */
test("an empty store is not headed with how subjects would have been derived", () => {
  const { FakeElement } = installFakeDOM();
  const container = new FakeElement("div");
  renderOntology(container, { basis: "inferred", subjects: [], links: [], items: 0, verdict: "Nothing yet." });
  const heading = collect(container, (n) => n.tagName?.toLowerCase() === "h3")[0];
  assert.equal(heading.textContent, "What this workspace is about");
});

test("once terms actually cluster, the weaker claim is still described as one", () => {
  const { FakeElement } = installFakeDOM();
  const container = new FakeElement("div");
  renderOntology(container, {
    basis: "inferred",
    subjects: [{ term: "promotion", items: 4, with: ["gate", "held-out"] }],
    items: 40,
    verdict: "4 terms across 40 items.",
  });
  const heading = collect(container, (n) => n.tagName?.toLowerCase() === "h3")[0];
  assert.equal(heading.textContent, "Words that keep company here", "a guess must not borrow the fact's words");
});

test("an ontology with no verdict, or no ontology at all, is not an empty store", () => {
  // "Nothing has been stored yet." sat above a thirty-five-section list, and appeared too when the
  // daemon published no ontology at all.
  const texts = (node) => [node.textContent ?? "", ...(node.children ?? []).map(texts)].join(" ");
  const { FakeElement } = installFakeDOM();
  const listed = new FakeElement("div");
  renderOntology(listed, readOntology({ items: 412, basis: "stated", subjects: [{ term: "Geology", items: 40, with: [] }] }));
  assert.doesNotMatch(texts(listed), /Nothing has been stored yet/);
  assert.match(texts(listed), /412 items stored; the daemon sent no summary of them\./);

  const absent = new FakeElement("div");
  assert.equal(readOntology(undefined).present, false);
  renderOntology(absent, readOntology(undefined));
  assert.doesNotMatch(texts(absent), /Nothing has been stored yet/);
  assert.match(texts(absent), /This daemon does not say what the workspace is about\./);

  const empty = new FakeElement("div");
  renderOntology(empty, readOntology({ items: 0, subjects: [] }));
  assert.match(texts(empty), /Nothing has been stored yet\./, "an empty store still says so");
});
