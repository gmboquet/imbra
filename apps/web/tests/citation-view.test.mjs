import { test } from "node:test";
import assert from "node:assert/strict";
import { citationInWords, locatorInWords, readCitation, resolvable } from "../dist/src/citation-view.js";

test("a claim whose reader does not cite says so, rather than showing a blank", () => {
  // The common case today: two of five readers emit a locator. It must read as a fact about that
  // reader, not as a rendering fault.
  assert.match(citationInWords(null), /does not record where inside the source it came from/);
});

test("a locator with no kind is not a citation", () => {
  assert.equal(readCitation({ source: "/a.tif", locator: {} }), null);
  assert.equal(readCitation({ locator: { kind: "raster_window" } }), null);
  assert.equal(readCitation(null), null);
});

test("a raster window reads as pixels, with the coordinate system on the corners", () => {
  const citation = readCitation({
    source: "/data/scene.tif",
    locator: { kind: "raster_window", window: { x: 0, y: 0, width: 32, height: 32 },
               crs: "WGS 84 / UTM zone 11N", bounds: [0, 0, 1600, 1600] },
    through: [],
  });
  const words = locatorInWords(citation.locator);
  assert.match(words, /pixels 0, 0 to 32, 32/);
  assert.match(words, /in WGS 84 \/ UTM zone 11N/);
});

test("corners with no coordinate system are admitted as such, not left bare", () => {
  // Four numbers without a system are not a place, and that rule has to survive to the screen.
  const words = locatorInWords({ kind: "raster_window", window: { x: 0, y: 0, width: 4, height: 4 }, bounds: [1, 2, 3, 4] });
  assert.match(words, /in an unnamed coordinate system/);
});

test("a seismic trace always states its domain", () => {
  // The same index means a different thing in time and in depth.
  assert.match(locatorInWords({ kind: "seismic_trace", inline: 400, crossline: 1200, domain: "time" }),
    /inline 400, crossline 1200 in time/);
  assert.match(locatorInWords({ kind: "seismic_trace", trace: 17 }), /in an unstated domain/);
});

test("a curve interval carries its unit, because a range of numbers is not a depth", () => {
  assert.equal(locatorInWords({ kind: "curve_interval", mnemonic: "DRHO", from: 3057, to: 13950, unit: "FT" }),
    "DRHO over 3057–13950 FT");
});

test("the other locator kinds each read as themselves", () => {
  assert.match(locatorInWords({ kind: "document_page", page: 4, box: { x: 10, y: 20, width: 300, height: 120 } }),
    /page 4 at 300×120 from 10, 20/);
  assert.equal(locatorInWords({ kind: "database_row", table: "wells", key: "17-045" }), "row 17-045 of wells");
  assert.equal(locatorInWords({ kind: "time_span", fromMs: 65_000, toMs: 125_500 }), "1:05–2:06");
  assert.equal(locatorInWords({ kind: "byte_range", from: 0, to: 3200 }), "bytes 0–3200");
  assert.match(locatorInWords({ kind: "sample", sampleID: "C-12", depth: 3057.5, unit: "m" }), /sample C-12 at 3057.5 m/);
});

test("a kind this build does not know is named, not dropped", () => {
  // A newer daemon emitting a locator this client cannot phrase is a version mismatch, not a missing
  // citation, and the two must not look the same.
  assert.match(locatorInWords({ kind: "borehole_image_patch" }), /a borehole_image_patch this version cannot describe/);
});

test("a step that loses position ends the chain at the source", () => {
  const citation = readCitation({
    source: "/report.pdf",
    locator: { kind: "document_page", page: 4 },
    through: [{ operator: "ocr", preservesPosition: true }, { operator: "reflow" }],
  });
  const where = resolvable(citation);
  assert.equal(where.yes, false);
  // Defaults to false: an unstated claim to preserve position is not a claim that it was preserved.
  assert.match(where.because, /reflow does not preserve position/);
  assert.match(citationInWords(citation), /not at the place inside it/);
  assert.doesNotMatch(citationInWords(citation), /page 4/);
});

test("a chain that keeps position all the way still points inside", () => {
  const citation = readCitation({
    source: "/report.pdf",
    locator: { kind: "document_page", page: 4 },
    through: [{ operator: "ocr", preservesPosition: true }],
  });
  assert.equal(resolvable(citation).yes, true);
  assert.match(citationInWords(citation), /page 4 of \/report\.pdf/);
});
