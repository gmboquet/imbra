import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
await import("./i18n-fixture.mjs");
const { mountStructuredPreview } = await import("../dist/src/resource-preview-view.js");

function collect(node, found = []) { found.push(node); for (const child of node.children ?? []) collect(child, found); return found; }
const textOf = (root) => collect(root).map((n) => n.textContent ?? "").join(" ");

/*
 * A SEG-Y chip in a chat opened a preview that said "This resource preview format is not supported":
 * the daemon had read the line's header as a scientific preview, and the client knew documents,
 * meshes and rasters only. What the header states is shown, with the daemon's own limit kept.
 */
test("a scientific preview shows the header's paragraph and its named values", async () => {
  const host = document.createElement("div");
  const record = {
    schema_version: "1.0.0",
    source: { path: "/data/line-12.sgy", bytes: 51_200_000, modified_at: "2026-09-23T00:00:00Z" },
    preview: { kind: "scientific", format: "SEG-Y", text: "A SEG-Y seismic volume: 1500 samples per trace at 4000 µs.", facts: { samples_per_trace: 1500, sample_format: "IBM float", byte_order: "big-endian" } },
    limits: ["The traces themselves were not read."],
  };
  mountStructuredPreview(host, async () => record);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const shown = textOf(host);
  assert.match(shown, /1500 samples per trace at 4000 µs/);
  assert.match(shown, /sample format/, "a value is named as the format names it, without the underscore");
  assert.match(shown, /IBM float/);
  assert.match(shown, /The traces themselves were not read/, "the daemon's limit is kept under the details");
  assert.doesNotMatch(shown, /not supported/);
  const facts = collect(host).find((n) => n.className === "resource-scientific-facts");
  assert.ok(facts, "the values are a list of their own");
  assert.equal(facts.children.length, 6, "three values, each a term and a definition");
});

test("a scientific preview may carry pictures an adapter drew, and names which adapter drew them", async () => {
  const { readResourcePreview } = await import("../dist/src/resource-preview-data.js");
  const base = { schema_version: "1.0.0", source: { path: "/d/line.sgy", bytes: 10, modified_at: "2026-09-26T00:00:00Z" }, limits: [] };
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const read = readResourcePreview({ ...base, preview: { kind: "scientific", format: "SEG-Y", text: "A section.", facts: { traces: 300 },
    images: [{ media_type: "image/png", data_url: png, caption: "inline 1" }], adapter: { id: "seismic", origin: "shipped", version: 1 } } });
  assert.equal(read.preview.images[0].caption, "inline 1");
  assert.deepEqual(read.preview.adapter, { id: "seismic", origin: "shipped", version: 1 });
  assert.throws(() => readResourcePreview({ ...base, preview: { kind: "scientific", format: "X", text: "t", facts: {},
    images: [{ media_type: "image/gif", data_url: "data:image/gif;base64,R0lG" }] } }), /Unsupported preview picture/);
  const headerOnly = readResourcePreview({ ...base, preview: { kind: "scientific", format: "SEG-Y", text: "Header.", facts: {} } });
  assert.equal(headerOnly.preview.images, undefined, "a header-only preview is unchanged");
});
