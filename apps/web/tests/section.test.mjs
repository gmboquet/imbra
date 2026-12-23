import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { hang, sectionPanel } = await import("../dist/src/panel-section.js");
const { readWells } = await import("../dist/src/well-log.js");
const { readResearchRun } = await import("../dist/src/research-run.js");
const { SelectionBus } = await import("../dist/src/selection.js");

const FIXTURE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "..",
  "reference-fixtures",
  "well-logs.reference.json",
);
const raw = JSON.parse(readFileSync(FIXTURE, "utf8"));
const wells = readWells(raw);
const run = readResearchRun(raw);

function textOf(node) {
  if (!node || typeof node !== "object") return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  return [own, ...(node.children ?? []).map(textOf)].join(" ");
}

function classesUnder(node, wanted) {
  const found = [];
  const visit = (item) => {
    if (String(item?.className ?? "").split(/\s+/).includes(wanted)) found.push(item);
    for (const child of item?.children ?? []) visit(child);
  };
  visit(node);
  return found;
}

function mount(runForPanel, params = {}) {
  const body = document.createElement("div");
  const bus = new SelectionBus();
  const published = [];
  bus.subscribe((selection, origin) => published.push({ selection, origin }));
  const setCalls = [];
  const handle = sectionPanel.mount(body, {
    instanceID: "section-under-test",
    params,
    run: runForPanel,
    bus,
    setParams: (next) => setCalls.push(next),
    reveal() {},
  });
  return { body, handle, bus, published, setCalls, text: () => textOf(body) };
}

/* --------------------------------------------------------------------------------- hang(), unhung */

test("Synthetic B is refused a place on a sea-level section, not drawn where it lands", () => {
  const hung = hang(wells, "sea-level", null);
  assert.equal(hung.length, 4, "two wells — three curves on Synthetic A, one on Synthetic B");
  const refused = hung.find((item) => item.well.wellID === "SYN-B");
  assert.equal(refused.shiftM, null);
  assert.match(refused.why, /no datum elevation recorded/);

  const placed = hung.filter((item) => item.shiftM !== null);
  assert.equal(placed.length, 3, "sea-level: 3 of 4 curves placed");
  // Every placed curve is on Synthetic A, with the same reference elevation.
  assert.ok(placed.every((item) => item.shiftM === -128));
});

test("measured depth never refuses a curve, because every well was drilled to some depth", () => {
  const hung = hang(wells, "measured-depth", null);
  assert.equal(hung.length, 4, "measured-depth: 4 of 4 curves placed");
  assert.ok(hung.every((item) => item.shiftM === 0));
  assert.ok(hung.every((item) => item.why === "drawn at measured depth, as drilled"));
});

test("hanging on a marker with none chosen refuses every curve honestly, not by falling back silently", () => {
  const hung = hang(wells, "marker", null);
  assert.ok(hung.every((item) => item.shiftM === null));
  assert.ok(hung.every((item) => item.why === "no marker chosen to hang on"));
});

test("a marker no well recorded a pick for is refused by its own name", () => {
  const hung = hang(wells, "marker", "UNKNOWN_MARKER");
  assert.ok(hung.every((item) => item.shiftM === null));
  for (const item of hung) assert.match(item.why, /no pick for UNKNOWN_MARKER in this well/);
});

/* ------------------------------------------------------------------------------ the mounted panel */

test("the mounted panel's subtitle and notes agree with hang(): three placed, one named and refused", () => {
  const panel = mount(run, { hang: "sea-level" });
  assert.match(panel.handle.subtitle(), /^2 wells · 3 of 4 curves hung on sea-level$/);
  assert.match(panel.text(), /Synthetic B/);
  assert.match(panel.text(), /NOT ON THIS SECTION/);
  assert.match(panel.text(), /no datum elevation recorded, so it cannot be put on a sea-level section/);
  // The datum in force is named on the page, not left for a reader to infer from the numbers alone.
  assert.match(panel.text(), /sea level — recorded elevations determine the vertical offset for each well/);
});

test("switching the toolbar to measured depth places the refused well and tells the workspace to remember it", () => {
  const panel = mount(run, { hang: "sea-level" });
  const select = classesUnder(panel.body, "wb-select")[0];
  select.value = "measured-depth";
  select.dispatch("change");

  assert.match(panel.handle.subtitle(), /^2 wells · 4 of 4 curves hung on measured-depth$/);
  assert.equal(panel.text().includes("NOT ON THIS SECTION"), false, "nothing is refused any more");
  assert.match(panel.text(), /Synthetic B · PHIT/, "the text lists the curve even without a gateway call");
  assert.equal(classesUnder(panel.body, "wb-link").length, 0);
  // The choice has to survive a reload: this is exactly the parameter the dock persists per instance.
  assert.deepEqual(panel.setCalls.at(-1), { hang: "measured-depth" });
});

test("mounting straight into a remembered measured-depth choice skips the refusal on the first paint", () => {
  const panel = mount(run, { hang: "measured-depth" });
  assert.match(panel.handle.subtitle(), /4 of 4 curves hung on measured-depth/);
});

test("the compact summary names what could not be placed instead of only counting wells", () => {
  const panel = mount(run, { hang: "sea-level" });
  assert.equal(
    panel.handle.compact(),
    "2 wells hung on sea-level. 1 curve could not be placed and is left off rather than drawn where it lands.",
  );
  const select = classesUnder(panel.body, "wb-select")[0];
  select.value = "measured-depth";
  select.dispatch("change");
  assert.equal(panel.handle.compact(), "2 wells hung on measured-depth. Every curve could be placed.");
});

test("clicking a curve's call link publishes it, the same as every other panel with a call reference", () => {
  const linked = structuredClone(raw);
  linked.wells[0].curves[0].fromCallID = "synthetic-log-call";
  const panel = mount(readResearchRun(linked), { hang: "sea-level" });
  const link = classesUnder(panel.body, "wb-link").find((node) => node.textContent === "synthetic-log-call");
  link.dispatch("click");
  assert.deepEqual(panel.published.at(-1).selection, { kind: "call", callID: "synthetic-log-call" });
});

/* --------------------------------------------------------------------------------- fewer than two */

test("one well is not a cross-section, and the panel says so rather than drawing a single column", () => {
  const one = readResearchRun({ wells: [raw.wells[0]] });
  const panel = mount(one);
  assert.match(panel.text(), /Only one well is loaded, and a cross-section needs at least two/);
  assert.equal(panel.handle.subtitle(), "no section");
});

test("a run that indexed no wells reports the run's own absence, not a panel-specific placeholder", () => {
  /*
   * `research-run.ts` writes this sentence into `absences.well` for exactly this case, and it names
   * logs, core analyses and depth-registered reports specifically — more than this panel could say
   * about a run it knows nothing else about.
   */
  const none = readResearchRun({});
  const panel = mount(none);
  assert.match(panel.text(), /This run indexed no logs, core analyses or depth-registered reports/);
});

test("no run loaded at all falls back to the generic sentence, because there is no run to ask", () => {
  const panel = mount(null);
  assert.match(panel.text(), /No run is loaded/);
});

test("a section hangs on a formation top the wells record, never on a value read from prose", () => {
  /*
   * The marker picker listed the curves' candidate fields and hung on their values as depths. Those
   * are method fields extracted from a report: two wells whose cores carried a confining pressure of 25
   * were hung with "围压 flattened at 25 m", a pressure drawn as a depth, while two wells sharing a real
   * formation top got nothing hung at all.
   */
  const curve = () => ({
    mnemonic: "GR", depths: [100, 200], values: [1, 2], datum: { kind: "KB", elevationM: 0 },
    candidates: [{ name: "围压", value: "25", locator: "p1", needsHuman: true }], source: "log",
  });
  const wells = [
    { wellID: "a", name: "A", inventory: {}, curves: [curve()], tops: [{ name: "Marker A", md: 2310 }] },
    { wellID: "b", name: "B", inventory: {}, curves: [curve()], tops: [{ name: "Marker A", md: 2344 }] },
  ];
  const onTop = hang(wells, "marker", "Marker A");
  assert.deepEqual(onTop.map((h) => h.shiftM), [-2310, -2344], "a shared formation top did not hang the section");
  const onPressure = hang(wells, "marker", "围压");
  assert.ok(onPressure.every((h) => h.shiftM === null), "a confining pressure was hung as a depth");
});
