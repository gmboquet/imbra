import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";
import { formatLine, modalitySummary, readModalities, renderModalities } from "../dist/src/modalities.js";

installFakeDOM();

function collect(node, found = []) {
  found.push(node);
  for (const child of node.children ?? []) collect(child, found);
  return found;
}
const textOf = (root) => collect(root).map((n) => n.textContent).join(" ");

const ROWS = [
  {
    modality: "Seismic and sonar",
    reading: "The survey's own header.",
    formats: [".seg", ".segy", ".sgy", ".su"],
    by: "built in",
    available: true,
    missing: null,
    // Whose shortage it is when there is one. An available row carries the default; an older daemon
    // that says nothing means the machine, which is what the field always implied before it existed.
    missingFrom: "machine",
  },
  {
    modality: "Recordings",
    reading: "Sampled and described frame by frame.",
    formats: [".mp4", ".mov"],
    by: "nothing on this machine",
    available: false,
    missing: "Install ffmpeg to sample frames out of a video.",
    missingFrom: "machine",
  },
];

test("what the daemon published is read, and malformed rows are dropped rather than shown blank", () => {
  // The fixture predates `nominateWith`; an older daemon sends none, and null is the reading of that.
  assert.deepEqual(readModalities(ROWS), ROWS.map((r) => ({ ...r, nominateWith: null, formatSupport: null, executionVerified: null })));
  assert.deepEqual(readModalities(undefined), []);
  assert.deepEqual(readModalities("seismic"), []);
  // A row with no name would render as an empty bullet, which reads as something broken.
  assert.deepEqual(readModalities([{ reading: "x" }, null, 7]), []);
  const [only] = readModalities([{ modality: "Pictures", formats: ["x", 3, null], available: "yes" }]);
  assert.deepEqual(only.formats, ["x"], "non-string formats are not rendered");
  assert.equal(only.available, false, "only a real boolean counts as available");
  assert.equal(only.missing, null, "an absent reason is null, not an empty line");
});

/*
 * The heading carries the verdict so somebody who never opens the section still learns whether
 * anything is missing — which is the only part of this worth acting on.
 */
test("the summary says how much of what it could do it can do here", () => {
  assert.equal(modalitySummary(ROWS), "Readers available for 1 of 2 data kinds. 1 kind needs software or configuration. See format support and limits below; availability is not a completed read.");
  assert.equal(modalitySummary([ROWS[0]]), "Readers available for 1 of 1 data kinds. See format support and limits below; availability is not a completed read.");
  assert.equal(modalitySummary([]), "");
});

test("a long format list is trimmed with the count of what is hidden", () => {
  assert.equal(formatLine([".a", ".b"]), ".a, .b");
  assert.equal(formatLine([]), "");
  assert.equal(
    formatLine([".a", ".b", ".c", ".d", ".e", ".f", ".g", ".h"]),
    ".a, .b, .c, .d, .e, .f and 2 more",
  );
});

/*
 * The row it cannot do is the reason this panel exists. A folder of recordings indexed as nothing and
 * said nothing about why; hiding the unavailable row would reproduce exactly that silence.
 */
test("a modality this machine cannot read is shown, with what would fix it", () => {
  const container = document.createElement("div");
  renderModalities(container, ROWS);
  const said = textOf(container);
  assert.match(said, /Recordings/);
  assert.match(said, /Install ffmpeg to sample frames out of a video\./);
  assert.match(said, /Seismic and sonar/);
  assert.match(said, /\.segy/);
  assert.match(said, /Configured reader: built in\./);
  assert.doesNotMatch(said, /Point undefined/, "legacy caller rows must not invent a reader setting");

  const items = collect(container).filter((n) => n.tagName?.toLowerCase() === "li");
  assert.equal(items.length, 2);
  assert.ok(items[1].className.includes("unavailable"), "the row that cannot run is marked");
  assert.ok(!items[0].className.includes("unavailable"));
});

test("nothing published says so, rather than claiming the machine can read nothing", () => {
  const container = document.createElement("div");
  renderModalities(container, []);
  assert.match(textOf(container), /has not said what it can read/);
});

test("re-rendering replaces the list rather than appending a second copy", () => {
  const container = document.createElement("div");
  renderModalities(container, ROWS);
  renderModalities(container, ROWS);
  assert.equal(collect(container).filter((n) => n.tagName?.toLowerCase() === "li").length, 2);
});

/*
 * Two shortages that read the same in a count and are not the same fact.
 *
 * Software absent from the machine is fixed by installing something. A map that has not been fitted
 * from this workspace's own files is not, and everything needed for it is already here. Counted
 * together they read as the first, so a fresh workspace with every tool installed said "9 of 10 kinds
 * can be read on this machine" -- naming the machine for a shortage the machine does not have, and
 * sending somebody to install what they already had.
 */
const row = (over = {}) => ({
  modality: "Something", reading: "", formats: [], by: "", available: true, missing: null,
  missingFrom: "machine", ...over,
});

test("a fit this workspace has not done is not something the machine is missing", () => {
  const rows = [row(), row(), row({ available: false, missingFrom: "workspace", missing: "no pairs yet" })];
  const said = modalitySummary(rows);
  assert.match(said, /Readers available for 2 of 3 data kinds/);
  assert.match(said, /1 kind needs a workspace fit/);
  assert.doesNotMatch(said, /needs software/, "workspace fitting is not missing software");
});

test("software genuinely absent is still counted against the machine", () => {
  const rows = [row(), row({ available: false, missing: "install ffmpeg" })];
  assert.match(modalitySummary(rows), /Readers available for 1 of 2 data kinds/);
  assert.match(modalitySummary(rows), /1 kind needs software or configuration\./);
});

test("both shortages at once are told apart", () => {
  const rows = [
    row(),
    row({ available: false, missing: "install ffmpeg" }),
    row({ available: false, missingFrom: "workspace", missing: "no pairs yet" }),
  ];
  const said = modalitySummary(rows);
  // Availability never counts an unperformed workspace fit as a completed reader.
  assert.match(said, /Readers available for 1 of 3 data kinds/);
  assert.match(said, /1 kind needs a workspace fit; 1 kind needs software or configuration/);
});

test("an older daemon that does not say is read as the machine, which is what it always meant", () => {
  const read = readModalities([{ modality: "Audio", available: false, missing: "no transcriber" }]);
  assert.equal(read[0].missingFrom, "machine");
  const said = readModalities([{ modality: "Ground", available: false, missing: "x", missing_from: "workspace" }]);
  assert.equal(said[0].missingFrom, "workspace");
});

test("every reader available still does not assert every format is decoded", () => {
  assert.equal(modalitySummary([row(), row()]), "Readers available for 2 of 2 data kinds. See format support and limits below; availability is not a completed read.");
});

/*
 * The `missing` line names the variable that nominates a reader and goes null the moment one is set —
 * so a workspace with a transcriber showed which program reads its recordings and never said how to
 * point it at another. A value behaviour depends on that could not be changed without reading the
 * source, which is the one thing R8 asks about.
 */
test("a nominated reader says how to change it, and a built-in one invents no setting", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderModalities(root, readModalities([
    { modality: "Audio", reading: "Transcribed.", formats: [".wav"], by: "/usr/local/bin/speech.sh",
      available: true, missing: null, nominateWith: "MIXLE_AGENT_TRANSCRIBER" },
    { modality: "Documents", reading: "Decoded.", formats: [".md"], by: "built in", available: true, missing: null },
  ]));
  const said = textOf(root);
  assert.match(said, /Configured reader: \/usr\/local\/bin\/speech\.sh\. Point MIXLE_AGENT_TRANSCRIBER at another to change it\./);
  // Nothing nominates a built-in decoder, and offering a setting that does not exist is worse than
  // offering none. Counted rather than matched across the joined text, where one row's hint sits
  // before the next row's name and any span assertion passes for the wrong reason.
  assert.match(said, /Configured reader: built in\./);
  assert.equal((said.match(/at another to change it/g) ?? []).length, 1, "only the nominated reader offers it");
});


test("legacy advertised availability does not become decoded format support or an actual model call", () => {
  const rows = readModalities([{ modality: "Pictures", formats: [".png"], reading: "Vision descriptions", by: "Configured vision model", available: true }]);
  assert.equal(rows[0].formatSupport, null);
  assert.equal(rows[0].executionVerified, null);
  const root = document.createElement("div"); renderModalities(root, rows);
  assert.match(textOf(root), /Format-level reading support has not been reported/);
  assert.match(textOf(root), /Configured reader: Configured vision model/);
  assert.match(textOf(root), /configuration is not a completed file read/);
  assert.doesNotMatch(textOf(root), /Read by Configured vision model/);
});

test("signature recognition, metadata-only and unavailable variants retain their exact support limits", () => {
  const rows = readModalities([{ modality: "Scientific fields", formats: [".nc", ".h5"], by: "built in", available: true,
    execution_verified: false, format_support: [
      { format: "NetCDF", variant: "classic", levels: ["recognized", "metadata_only", "decoded"], available: true, limitation: "Selected scalar arrays only" },
      { format: "NetCDF", variant: "4", levels: ["recognized"], available: true, limitation: "Signature only; array decoding unavailable" },
      { format: "HDF5", variant: "wrapped", levels: ["metadata_only"], available: false, limitation: "Install the matching producer reader" },
    ] }]);
  assert.deepEqual(rows[0].formatSupport[1].levels, ["recognized"]);
  const root = document.createElement("div"); renderModalities(root, rows);
  const shown = textOf(root);
  assert.match(shown, /NetCDF \(classic\) · Available · Recognized, Metadata only, Decoded/);
  assert.match(shown, /NetCDF \(4\) · Available · Recognized\. Signature only; array decoding unavailable/);
  assert.match(shown, /HDF5 \(wrapped\) · Unavailable · Metadata only\. Install the matching producer reader/);
  assert.match(shown, /No reader execution is verified/);
});

test("unknown reading levels and malformed variant availability fail closed without inventing decoding", () => {
  const rows = readModalities([{ modality: "Future format", available: true, format_support: [
    null, { format: "custom", levels: ["perfect", "fully_read", 3], available: "yes" },
  ] }]);
  assert.equal(rows[0].formatSupport.length, 1);
  assert.deepEqual(rows[0].formatSupport[0].levels, []);
  assert.equal(rows[0].formatSupport[0].available, null);
  const root = document.createElement("div"); renderModalities(root, rows);
  assert.match(textOf(root), /custom · Availability unknown · Reading level unknown/);
});

test("OCR and descriptions are separate advertised operations, even when the reader passed a check", () => {
  const root = document.createElement("div");
  renderModalities(root, readModalities([{ modality: "Scans", available: true, by: "Test VLM", execution_verified: true,
    format_support: [{ format: "PDF", variant: "scanned", levels: ["ocr", "described"], available: true, limitation: "Page sampling may omit content" }] }]));
  const shown = textOf(root);
  assert.match(shown, /OCR text, Described/);
  assert.match(shown, /actual reader and result for each file belong to that file's receipt/);
  assert.match(shown, /Page sampling may omit content/);
});

test("a caveat true of every kind is said once, and format-by-format detail is folded", () => {
  const container = document.createElement("div");
  const rows = readModalities([
    { modality: "Tables", reading: "decoded", formats: [".csv"], by: "built in", available: true, execution_verified: false,
      format_support: [{ format: ".csv", levels: ["decoded"], available: true }, { format: ".xlsx", levels: ["decoded"], available: true }] },
    { modality: "Pictures", reading: "described", formats: [".png"], by: "built in", available: true, execution_verified: false,
      format_support: [{ format: ".png", levels: ["described"], available: true }] },
  ]);
  renderModalities(container, rows);
  const said = textOf(container);
  assert.equal(said.split("No reader execution is verified").length - 1, 1, "the shared caveat appears once, not per kind");
  const folded = collect(container).filter((n) => n.tagName?.toLowerCase() === "details");
  assert.equal(folded.length, 2, "each kind's format list is a disclosure");
  assert.match(said, /Format by format \(2\)/);
});

test("a limit every format of a kind shares is said once above them, not after each", () => {
  const needs = "No transcriber is nominated. Set MIXLE_AGENT_TRANSCRIBER to an executable that writes a transcript.";
  const rows = readModalities([{ modality: "Recordings", formats: [".wav", ".mp3", ".flac"], by: "", available: false, execution_verified: false,
    format_support: [".wav", ".mp3", ".flac"].map((format) => ({ format, levels: ["recognized"], available: false, limitation: needs })) }]);
  const root = document.createElement("div"); renderModalities(root, rows);
  const shown = textOf(root);
  assert.equal(shown.split(needs).length - 1, 1, "said once");
  assert.match(shown, /\.wav · Unavailable · Recognized/);
  assert.doesNotMatch(shown, /\.mp3 · Unavailable · Recognized\. No transcriber/);
});
