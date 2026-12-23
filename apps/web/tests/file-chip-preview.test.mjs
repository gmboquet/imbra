import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
await import("./i18n-fixture.mjs");
const { passagesFor, joinPassages } = await import("../dist/src/conversation-files.js");
const { mountDataView } = await import("../dist/src/data-view.js");
const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * A chat's file chip opened a preview reading "There is no copy of this the workbench can reach" for
 * every file that was not a picture. The daemon serves the bytes of pictures only, on purpose; a file a
 * chat carries was read into the store before it could be sent, so what was read is shown instead —
 * as passages, never stitched into a file nobody wrote — and with nothing read, the preview says so.
 */

const claim = (id, statement, path) => ({ claim_id: id, statement, state: "supported", confidence: 0.9, evidence_ids: [], source_path: path });
const JSON_PATH = "/Users/me/.mixle-agent/daemon/upload-groups/g1/forecast.json";
const CSV_PATH = "/Users/me/.mixle-agent/daemon/upload-groups/g1/wells.csv";
const claims = [
  claim("file:aa#r12.1", "\"steps\": [102, 105] }", JSON_PATH),
  claim("file:bb#r12.0", "well,depth\nw1,40", CSV_PATH),
  claim("file:aa#r12.0", "{ \"status\": \"verified\",", JSON_PATH),
  claim("remembered:cc", "The solver needs revision.", null),
];

test("a file's passages are its own, in the order they were read", () => {
  assert.deepEqual(passagesFor(claims, JSON_PATH), ["{ \"status\": \"verified\",", "\"steps\": [102, 105] }"]);
  assert.deepEqual(passagesFor(claims, "/Users/me/elsewhere.txt"), []);
  assert.equal(joinPassages(["only"]), "only", "one passage is shown as itself");
  assert.equal(joinPassages(["a", "b"]), "── 1 / 2 ──\na\n\n── 2 / 2 ──\nb", "several are kept apart, never run together");
});

function app(knowledge = { claims, total_claims: claims.length }) {
  const opened = [];
  const it = Object.create(WorkbenchApp.prototype);
  Object.assign(it, {
    state: { knowledge },
    gateway: {
      resourcePreview: async () => ({}), wellLogTracks: async () => ({}),
      previewUrl: (path) => `http://127.0.0.1:8732/v1/preview?path=${encodeURIComponent(path)}`,
      mediaUrl: (path) => `http://127.0.0.1:8732/v1/preview/media?path=${encodeURIComponent(path)}`,
    },
    resourcePreview: { open: (source) => opened.push(source) },
  });
  return { it, opened };
}
const bare = (path, kind = "text") => ({ path, label: path.split("/").pop(), kind, href: null, mediaType: null, sizeBytes: null });

test("a text file the chat carries is shown as what the workspace read from it, and says so", () => {
  const { it } = app();
  const shown = it.resolvePreviewSource(bare(JSON_PATH));
  assert.equal(shown.kind, "text");
  assert.equal(shown.text, "── 1 / 2 ──\n{ \"status\": \"verified\",\n\n── 2 / 2 ──\n\"steps\": [102, 105] }");
  assert.match(shown.textNote, /2 passages/);
  assert.match(shown.textNote, /not the file itself/);
  assert.equal(typeof shown.preview, "function", "the fetchers it already had are kept");
});

test("a table's passages are shown as text, not drawn as a table nobody wrote", () => {
  const { it } = app();
  const shown = it.resolvePreviewSource(bare(CSV_PATH, "table"));
  assert.equal(shown.kind, "text");
  assert.equal(shown.text, "well,depth\nw1,40");
  assert.match(shown.textNote, /may be laid out differently/);
});

test("with nothing read from it, the preview says why in words rather than sounding like a fault", () => {
  const { it } = app();
  const shown = it.resolvePreviewSource(bare("/Users/me/notes/never-read.md"));
  assert.equal(shown.text, undefined);
  assert.match(shown.absent, /not been read into the workspace yet/);
});

test("a window holding only the newest passages says the older ones may be missing", () => {
  const { it } = app({ claims, total_claims: 900 });
  assert.match(it.resolvePreviewSource(bare(JSON_PATH)).textNote, /Older passages may not be loaded/);
});

test("pictures, recordings and formats the daemon draws itself are left as they were", () => {
  const { it } = app();
  const picture = { ...bare("/Users/me/map.png", "image"), href: "http://127.0.0.1:8732/v1/preview?path=%2FUsers%2Fme%2Fmap.png" };
  assert.equal(it.resolvePreviewSource(picture).text, undefined);
  const document = it.resolvePreviewSource(bare("/Users/me/report.docx", "document"));
  assert.equal(document.text, undefined);
  assert.equal(document.absent, undefined);
  assert.equal(typeof document.preview, "function", "the daemon draws a document from the file");
});

test("a chip opens a recording where the Library plays it, and a text file with no bytes to fetch", () => {
  const { it, opened } = app();
  it.openPath("/Users/me/standup.mp3");
  it.openPath(JSON_PATH);
  assert.equal(opened[0].href, "http://127.0.0.1:8732/v1/preview/media?path=%2FUsers%2Fme%2Fstandup.mp3");
  assert.equal(opened[1].href, null);
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const words = (node) => every(node).map((n) => n.textContent ?? "").join(" | ");

test("the viewer says what it was told about an absence, and puts a note above text that is not the file", async () => {
  const absent = new FakeElement("div");
  mountDataView(absent, { kind: "text", label: "never-read.md", href: null, mediaType: null, sizeBytes: null, absent: "Not read into the workspace yet." });
  await settle();
  assert.match(words(absent), /Not read into the workspace yet\./);
  assert.doesNotMatch(words(absent), /There is no copy/);
  const read = new FakeElement("div");
  mountDataView(read, { kind: "text", label: "forecast.json", href: null, mediaType: null, sizeBytes: null, text: "{ }", textNote: "What the workspace read." });
  const shown = every(read).map((n) => n.textContent ?? "").filter(Boolean);
  assert.ok(shown.indexOf("What the workspace read.") < shown.indexOf("{ }"), "the note comes before the text it describes");
});
