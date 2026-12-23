import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { setLocale, MESSAGES } = await import("./i18n-fixture.mjs");
const { imageryPanel, readObservations } = await import("../dist/src/panel-imagery.js");
const { evidenceLineage } = await import("../dist/src/research-lineage.js");
const { readResearchRun } = await import("../dist/src/research-run.js");

/*
 * What an image record does not say.
 *
 * A record with no kind, or a kind this panel does not know, was read as a figure — and a figure is drawn
 * with claims about itself: a FIGURE marker, "figure · source attached", and a note that its originals
 * and redrawings are marked in the source notes, for an image that recorded neither a kind nor a source.
 * A figure with no source made the same "source attached" claim beside "source not recorded". And the
 * defaults for a missing source and a scale's missing provenance were English sentences written into the
 * record when it was read, so no other language could show them.
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const text = (node) => every(node).map((n) => n.textContent ?? "").join(" ").replace(/\s+/g, " ");
const context = (run) => ({
  instanceID: "imagery", params: {}, run, setParams() {}, reveal() {},
  bus: { publish() {}, subscribe() { return () => {}; }, selection: null },
});

function mount(images, { sized = false } = {}) {
  const body = document.createElement("div");
  const handle = imageryPanel.mount(body, context({ observations: readObservations({ images }), absences: {} }));
  if (sized) {
    // The bar is drawn against the displayed size, which only a loaded image in a laid-out page has.
    const image = every(body).find((n) => n.className === "wb-imagery-image");
    image.getBoundingClientRect = () => ({ width: 400, height: 300 });
    image.naturalWidth = 800;
    for (const run of image.listeners.get("load") ?? []) run({});
  }
  return { body, handle, shown: text(body) };
}

test("an image whose record names no kind is not drawn as a figure", () => {
  const [read] = readObservations({ images: [{ url: "./x.png", label: "Frame 30" }] });
  assert.equal(read.kind, null);
  assert.equal(read.source, null);

  const { shown, handle } = mount([{ url: "./x.png", label: "Frame 30" }]);
  assert.match(shown, /KIND NOT STATED/);
  assert.doesNotMatch(shown, /FIGURE/, "a kindless image was marked as a figure");
  assert.doesNotMatch(shown, /source attached/);
  assert.doesNotMatch(shown, /originals and redrawn figures/);
  assert.doesNotMatch(shown, /axes, legend or scale bar/, "the figure's scale note stood in for a missing scale");
  assert.match(shown, /NO SCALE RECORDED/);
  assert.match(shown, /does not say what kind of image this is/);
  assert.match(shown, /source not recorded/);
  assert.equal(handle.subtitle(), "kind not stated · Frame 30 · NO SCALE");

  // A kind the panel does not know is the same as none, not a guess at the nearest.
  assert.equal(readObservations({ images: [{ url: "./x.png", label: "x", kind: "lidar" }] })[0].kind, null);
});

test("a figure with no source does not say its source is attached", () => {
  const unsourced = mount([{ url: "./f.png", label: "Figure 3", kind: "figure" }]).shown;
  assert.match(unsourced, /figure · source not recorded/);
  assert.doesNotMatch(unsourced, /source attached/);
  const sourced = mount([{ url: "./f.png", label: "Figure 3", kind: "figure", source: "Zhang 2019, fig. 3" }]).shown;
  assert.match(sourced, /figure · source attached/);
  assert.match(sourced, /Zhang 2019, fig\. 3/);
});

test("a scale that does not say how it was established says so, in the reader's language", () => {
  const scaled = { url: "./t.png", label: "Thin section", kind: "thin-section", scale: { micronsPerPixel: 2 } };
  assert.equal(readObservations({ images: [scaled] })[0].scale.from, null);
  assert.match(mount([scaled], { sized: true }).shown, /how the scale was established is not stated/);
  setLocale("zh-Hans");
  try {
    const translated = mount([scaled], { sized: true }).shown;
    assert.ok(translated.includes(MESSAGES["imagery.scaleFromNotStated"]["zh-Hans"]));
    assert.ok(translated.includes(MESSAGES["imagery.sourceNotRecorded"]["zh-Hans"]));
  } finally {
    setLocale("en");
  }
  const stamped = { ...scaled, scale: { micronsPerPixel: 2, from: "stamped scale bar" } };
  assert.match(mount([stamped], { sized: true }).shown, /stamped scale bar/);
});

test("the lineage names an image's missing source rather than showing nothing", () => {
  const run = readResearchRun({ chain: [], images: [{ imageID: "new", url: "./new.png", label: "new image" }] }, "run");
  const node = evidenceLineage(run).nodes.find((n) => n.id === "image:new");
  assert.equal(node.detail, "source not recorded");
});
