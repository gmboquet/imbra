import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
Object.defineProperty(globalThis, "navigator", { value: { platform: "Linux x86_64", userAgent: "Node.js" }, configurable: true });

const { setLocale, MESSAGES } = await import("./i18n-fixture.mjs");
const { readVolumes } = await import("../dist/src/seismic-volume-data.js");
const { imageryPanel, readObservations } = await import("../dist/src/panel-imagery.js");
const { wellPanel } = await import("../dist/src/panel-well.js");
const { readWells } = await import("../dist/src/well-log.js");
const { mountCaseBar, readCaseState } = await import("../dist/src/case-bar.js");
const { SelectionBus } = await import("../dist/src/selection.js");
const { Dock } = await import("../dist/src/dock-view.js");
const { panel, serialiseLayout, split, tabset } = await import("../dist/src/dock.js");

/*
 * Words the panels wrote in one language for every reader.
 *
 * The well panel's tops table was headed 地层顶界（原文） and MD 原始值; a 3D volume with no axis note
 * was given one in Chinese when it was read; the imagery panel's compare button, a figure's scale note
 * and a satellite image's facts and note were Chinese; and the controls added by other fixes —
 * "use this area" and a maximised panel's "Restore" — were English in every language.
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const text = (node) => every(node).map((n) => n.textContent ?? "").join(" ").replace(/\s+/g, " ");
const context = (run) => ({
  instanceID: "language", params: {}, run, setParams() {}, reveal() {},
  bus: { publish() {}, subscribe() { return () => {}; }, selection: null },
});

async function inLocale(code, body) {
  setLocale(code);
  try {
    return await body();
  } finally {
    setLocale("en");
  }
}

test("a volume that records no source or axis note is read as saying nothing, not as a sentence in Chinese", () => {
  const volume = { volumeID: "v", label: "v", shape: [2, 3, 4], arrays: { amplitude: { url: "./a.bin", sha256: "a".repeat(64), bytes: 96, dtype: "float32" } } };
  const [silent] = readVolumes({ volumes: [volume] });
  assert.equal(silent.axisNote, null);
  assert.equal(silent.source, null);
  const [said] = readVolumes({ volumes: [{ ...volume, axisNote: "TWT from the survey datum", source: "Survey report 2019" }] });
  assert.equal(said.axisNote, "TWT from the survey datum");
  assert.equal(said.source, "Survey report 2019");
});

function imagery(images) {
  const body = document.createElement("div");
  imageryPanel.mount(body, context({ observations: readObservations({ images }), absences: {} }));
  return body;
}

const satellite = { url: "./s.png", label: "Scene", kind: "satellite", settings: { platform: "Sentinel-2" } };
const figure = { url: "./f.png", label: "Figure 3", kind: "figure" };

test("the imagery panel speaks the reader's language for satellite scenes and figures", async () => {
  const english = text(imagery([satellite, figure]));
  assert.match(english, /Sentinel-2 · surface observation/);
  assert.match(english, /Switching dates does not interpolate/);
  assert.match(english, /Compare with the first frame/);
  assert.doesNotMatch(english, /[一-鿿]/, "an English reader was shown Chinese");

  const translated = await inLocale("zh-Hans", () => text(imagery([satellite, figure])));
  assert.ok(translated.includes(MESSAGES["imagery.surfaceObservation"]["zh-Hans"].replace("{platform}", "Sentinel-2")));
  assert.ok(translated.includes(MESSAGES["imagery.compareFirst"]["zh-Hans"]));

  // A scene with no platform recorded is still called a satellite scene, in the reader's language.
  assert.match(text(imagery([{ ...satellite, settings: {} }])), /satellite · surface observation/);
  const chinese = await inLocale("zh-Hans", () => text(imagery([{ ...satellite, settings: {} }])));
  assert.match(chinese, /卫星 · 地表观测/);
  assert.match(chinese, /日期切换不插值/);
});

test("a figure's scale note is written in the reader's language", async () => {
  // The note replaces the scale bar, which is drawn only once the image has a size.
  const body = imagery([figure]);
  const image = every(body).find((n) => n.className === "wb-imagery-image");
  for (const run of image.listeners.get("load") ?? []) run({});
  assert.match(text(body), /Read against the figure's own axes/);
  const translated = await inLocale("zh-Hans", () => {
    const again = imagery([figure]);
    const shown = every(again).find((n) => n.className === "wb-imagery-image");
    for (const run of shown.listeners.get("load") ?? []) run({});
    return text(again);
  });
  assert.ok(translated.includes(MESSAGES["imagery.figureScale"]["zh-Hans"].slice(0, 20)));
});

test("the well tops table is headed in the reader's language", async () => {
  const run = { wells: readWells({ wells: [{ name: "W1", tops: [{ name: "Longmaxi", md: 1932 }] }] }), absences: {} };
  const mount = () => {
    const body = document.createElement("div");
    wellPanel.mount(body, context(run));
    return every(body).filter((n) => n.tagName === "th").map((n) => n.textContent);
  };
  assert.deepEqual(mount(), ["Formation top (as written)", "MD, raw value"]);
  assert.deepEqual(await inLocale("zh-Hans", mount), ["地层顶界（原文）", "MD 原始值"]);
});

test("the study area's control is labelled in the reader's language", async () => {
  const record = { studyArea: { label: "Weiyuan block", bbox: [104.1, 29.2, 105.0, 29.9], crs: "EPSG:4326" } };
  const button = () => {
    const host = document.createElement("div");
    mountCaseBar(host, readCaseState(record), { ...context(null), bus: new SelectionBus() });
    return host.querySelector(".case-bar-area-link");
  };
  assert.equal(button().textContent, "use this area");
  const translated = await inLocale("zh-Hans", button);
  assert.equal(translated.textContent, MESSAGES["caseBar.useArea"]["zh-Hans"]);
  assert.equal(translated.getAttribute("title"), MESSAGES["caseBar.useAreaTitle"]["zh-Hans"]);
});

test("a maximised panel's way back is labelled in the reader's language", async () => {
  const probe = { type: "well", get name() { return "Wells"; }, minWidth: 1, minHeight: 1, expresses: [],
    mount(body) { body.append(document.createElement("p")); return { subtitle: () => "Wells" }; } };
  const shown = await inLocale("zh-Hans", () => {
    const root = document.createElement("div");
    root.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600, top: 0, left: 0 });
    const key = `language-dock-${Math.random()}`;
    const only = panel("well");
    localStorage.setItem(key, serialiseLayout(split("row", tabset([only]), tabset([panel("well")]))));
    const dock = new Dock(root, [probe], { storageKey: key, bus: new SelectionBus(), run: null, announce() {} });
    dock.focus(only.instanceID);
    root.dispatch("keydown", { key: "f", ctrlKey: true, metaKey: false, shiftKey: true, preventDefault() {} });
    const restore = every(root).find((n) => String(n.className).includes("wb-restore"));
    const result = restore && { label: restore.textContent, aria: restore.getAttribute("aria-label") };
    dock.destroy();
    return result;
  });
  assert.ok(shown, "maximising drew no way back");
  assert.equal(shown.label, MESSAGES["layout.restoreMaximised"]["zh-Hans"]);
  assert.equal(shown.aria, MESSAGES["layout.restoreMaximisedLabel"]["zh-Hans"].replace("{name}", "Wells"));
});
