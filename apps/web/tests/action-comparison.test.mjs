import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const {
  actionComparisonPanel,
  mountActionComparison,
  preferredAt,
  readActionTable,
  thresholdScan,
  utilityAt,
} = await import("../dist/src/panel-action-comparison.js");
const { SelectionBus } = await import("../dist/src/selection.js");

/*
 * Commit, acquire, withdraw — and the value at which the answer changes.
 *
 * The thing this panel must not do is print one precise number and let it stand as a valuation. So
 * most of these tests are about what happens beside the number: which costs were assumed, whether a
 * spread was ever reported, which rows the threshold scan could not include, and what happens to a row
 * that never declared how it moves.
 *
 * That last one is the sharpest. A row with no declared sensitivity is *unknown* away from the value
 * it was computed at, not unchanged — and if it were carried sideways it could win a comparison at a
 * price it was never evaluated at, looking exactly like a row that had been.
 */

const table = (over = {}) => ({
  tableID: "penobscot-actions",
  basis: "expected monetary value over the posterior, discounted at 10%",
  intervalBasis: "5th to 95th posterior percentile",
  parameter: { name: "oil price", unit: "USD/bbl", value: 60, min: 40, max: 100, step: 1, because: "Flat real price over the licence; it does not cover a change in the fiscal terms." },
  rows: [
    {
      actionID: "commit", label: "Commit", utility: 20, unit: "MUSD", feasible: true, sensitivity: 1,
      interval: { low: -14, high: 61 },
      costs: [
        { name: "rig day rate", value: 340000, unit: "USD/day", source: "2026 CNSOPB tender summary" },
        { name: "abandonment", value: 22, unit: "MUSD", assumed: true },
      ],
      fromCallIDs: ["call-19"],
    },
    {
      actionID: "acquire", label: "Acquire 3D", utility: 25, unit: "MUSD", feasible: true, sensitivity: 0.4,
      interval: { low: 4, high: 39 },
      costs: [{ name: "survey", value: 8, unit: "MUSD", source: "vendor quotation 2026-08" }],
      fromCallIDs: ["call-24"],
    },
    {
      actionID: "withdraw", label: "Withdraw", utility: 0, unit: "MUSD", feasible: true, sensitivity: 0,
      interval: { low: 0, high: 0 }, costs: [],
    },
  ],
  ...over,
});
const one = (over = {}) => readActionTable(table(over));

function textOf(node) {
  if (!node || typeof node !== "object") return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  return [own, ...(node.children ?? [])?.map(textOf)].join(" ");
}

function mount(raw = table(), params = {}) {
  const body = document.createElement("div");
  const saved = [];
  const bus = new SelectionBus();
  const published = [];
  bus.subscribe((selection, origin) => published.push({ selection, origin }));
  const handle = mountActionComparison(body, raw === null ? null : readActionTable(raw), {
    instanceID: "action-under-test",
    params,
    run: null,
    bus,
    setParams(next) { saved.push(next); },
    reveal() {},
  });
  return { body, handle, saved, published };
}

/* ---------------------------------------------------------------------------------- the reading */

test("no table and an empty table are different answers", () => {
  /*
   * `null` is nobody built the comparison. A table with no rows is a comparison that was built and
   * lists nothing to choose between, which is a finding about the case rather than about the client.
   */
  assert.equal(readActionTable(null), null);
  assert.equal(readActionTable({}), null, "a document with no rows array is not a table");
  assert.deepEqual(readActionTable({ rows: [] }).rows, []);
});

test("an action is feasible only when the table says so", () => {
  // A row that defaulted to feasible could win a comparison it was never admitted to.
  const read = readActionTable({ rows: [{ label: "Farm out" }] });
  assert.equal(read.rows[0].feasible, false);
});

test("a cost with no source is assumed, not sourced", () => {
  // Defaulting the other way would let a figure acquire provenance by omission — the mechanism by
  // which an illustration's day rate becomes a Penobscot cost.
  const read = one();
  const [rate, abandonment] = read.rows[0].costs;
  assert.equal(rate.assumed, false);
  assert.equal(rate.source, "2026 CNSOPB tender summary");
  assert.equal(abandonment.assumed, true);
  assert.equal(abandonment.source, null);
});

test("a parameter with no range is refused, so no slider is drawn over one point", () => {
  assert.equal(one({ parameter: { name: "oil price", value: 60, min: 60, max: 60 } }).parameter, null);
  assert.equal(one({ parameter: { name: "oil price", value: 60 } }).parameter, null);
});

test("a spread that is not a spread is dropped rather than shown as one", () => {
  const read = one({ rows: [{ label: "Commit", feasible: true, utility: 20, interval: { low: 61, high: -14 } }] });
  assert.equal(read.rows[0].interval, null);
});

/* -------------------------------------------------------------------------------- the arithmetic */

test("a row with no declared sensitivity is unknown away from the base value, not unchanged", () => {
  /*
   * The distinction the recompute turns on. `null` is not zero: zero says the run checked and this
   * action does not move with the parameter, null says nobody said. Carrying the base number sideways
   * would let an unanalysed row win at a price it was never evaluated at.
   */
  const read = one();
  const withdraw = read.rows[2];
  const unstated = readActionTable({ rows: [{ label: "Farm out", feasible: true, utility: 30 }] }).rows[0];

  assert.equal(utilityAt(withdraw, read.parameter, 90), 0, "a declared zero really is flat");
  assert.equal(utilityAt(unstated, read.parameter, 60), 30, "at the value it was computed at, it is known");
  assert.equal(utilityAt(unstated, read.parameter, 61), null, "one dollar away, nobody knows");
});

test("an action with no computed utility is listed, not dropped", () => {
  const read = one({ rows: [...table().rows, { actionID: "wait", label: "Wait a year", feasible: true }] });
  const preference = preferredAt(read, 60);
  assert.equal(preference.row.actionID, "acquire");
  assert.match(
    preference.unranked.map((entry) => `${entry.row.label}: ${entry.because}`).join(" | "),
    /Wait a year: no utility was computed for it/,
  );
});

test("an infeasible action cannot win, however large its number", () => {
  const read = one({
    rows: [...table().rows, {
      actionID: "double", label: "Drill two wells", utility: 999, unit: "MUSD",
      feasible: false, because: "only one rig slot exists in the bid window",
    }],
  });
  const preference = preferredAt(read, 60);
  assert.equal(preference.row.actionID, "acquire");
  assert.match(
    preference.unranked.map((entry) => entry.because).join(" | "),
    /only one rig slot exists in the bid window/,
  );
});

test("a row left out of the ranking says why it was left out", () => {
  const read = one({ rows: [...table().rows, { actionID: "farm", label: "Farm out", feasible: true, utility: 30 }] });
  const away = preferredAt(read, 80);
  assert.match(
    away.unranked.map((entry) => entry.because).join(" | "),
    /no sensitivity was declared, so its value here is unknown rather than unchanged/,
  );
  // And at the value it was computed at it ranks normally, and wins.
  assert.equal(preferredAt(read, 60).row.actionID, "farm");
});

test("nothing rankable is a statement, not an empty screen", () => {
  const none = preferredAt(readActionTable({ rows: [] }), 0);
  assert.equal(none.row, null);
  assert.match(none.because, /lists no actions/);

  const allInfeasible = preferredAt(one({
    rows: [{ actionID: "commit", label: "Commit", utility: 20, feasible: false, because: "no rig" }],
  }), 60);
  assert.equal(allInfeasible.row, null);
  assert.match(allInfeasible.because, /Every row is either infeasible or has no utility/);
});

/* --------------------------------------------------------------------------------- the threshold */

test("the switch threshold is solved, not sampled", () => {
  /*
   * Commit is 20 + 1·(x−60) and Acquire is 25 + 0.4·(x−60); they cross where 0.6x = 41, at 68.333…
   * A sampled scan would report whichever grid point happened to be nearest, and a threshold quoted
   * to two decimals that is really the grid spacing is a number somebody will repeat.
   */
  const scan = thresholdScan(one());
  assert.equal(scan.scanned, true);
  assert.equal(scan.crossings.length, 1);
  assert.equal(scan.crossings[0].at, 41 / 0.6);
  assert.equal(scan.crossings[0].from, "Acquire 3D");
  assert.equal(scan.crossings[0].to, "Commit");
  assert.equal(scan.because, null);
});

test("no switch in the declared range is said, and the range is named", () => {
  // "If no threshold exists in range, say so; do not draw a threshold that isn't there."
  const scan = thresholdScan(one({
    parameter: { name: "oil price", unit: "USD/bbl", value: 60, min: 40, max: 65, step: 1 },
  }));
  assert.equal(scan.scanned, true);
  assert.deepEqual(scan.crossings, []);
  assert.match(scan.because, /Acquire 3D is preferred across the whole declared range, 40 to 65 USD\/bbl/);
});

test("a row that never declared a sensitivity is excluded from the scan and named", () => {
  /*
   * Not treated as flat. A scan that assumed it constant would report a threshold derived from an
   * assumption nobody made, and the row would vanish from the reader's view of what was compared.
   */
  const scan = thresholdScan(one({
    rows: [...table().rows, { actionID: "farm", label: "Farm out", feasible: true, utility: 30 }],
  }));
  assert.match(scan.excluded.join(" | "), /Farm out: no sensitivity to oil price was declared/);
  assert.match(scan.excluded.join(" | "), /excluded rather than assumed flat/);
  assert.equal(scan.crossings.length, 1, "the rows that can be projected still are");
});

test("an infeasible row is excluded from the scan with its reason", () => {
  const scan = thresholdScan(one({
    rows: [...table().rows, {
      actionID: "double", label: "Drill two wells", utility: 999, feasible: false, sensitivity: 3,
      because: "only one rig slot exists in the bid window",
    }],
  }));
  assert.match(scan.excluded.join(" | "), /Drill two wells: infeasible — only one rig slot/);
});

test("parallel actions never cross, and no crossing is invented for them", () => {
  const scan = thresholdScan(one({
    rows: [
      { actionID: "a", label: "A", utility: 10, feasible: true, sensitivity: 0.5 },
      { actionID: "b", label: "B", utility: 20, feasible: true, sensitivity: 0.5 },
    ],
  }));
  assert.deepEqual(scan.crossings, []);
  assert.match(scan.because, /B is preferred across the whole declared range/);
});

test("a scan that could not run says so rather than reporting nothing found", () => {
  /*
   * `scanned: false` and `crossings: []` are different findings: one is "the range was searched and
   * the leader never changes", the other is "no search was possible". Collapsing them would report a
   * missing capability as a scientific result.
   */
  const noParameter = thresholdScan(one({ parameter: undefined }));
  assert.equal(noParameter.scanned, false);
  assert.match(noParameter.because, /declares no adjustable parameter/);

  const oneLine = thresholdScan(one({
    rows: [{ actionID: "commit", label: "Commit", utility: 20, feasible: true, sensitivity: 1 }],
  }));
  assert.equal(oneLine.scanned, false);
  assert.match(oneLine.because, /Only Commit can be projected across oil price. A switch needs two/);
});

/* -------------------------------------------------------------------------------------- the panel */

test("no comparison at all says nobody built one", () => {
  const { body, handle } = mount(null);
  assert.match(textOf(body), /Nobody has compared commit, acquire and withdraw/);
  assert.equal(handle.subtitle(), "no comparison");
});

test("every utility carries its unit, its basis and its assumed costs", () => {
  const { body } = mount();
  const shown = textOf(body);
  assert.match(shown, /expected monetary value over the posterior/);
  assert.match(shown, /These are conditional figures/);
  assert.match(shown, /MUSD/);
  assert.match(shown, /ASSUMED/);
  assert.match(shown, /SOURCED/);
  assert.match(shown, /2026 CNSOPB tender summary/);
});

test("a number with no reported spread says its precision is unknown", () => {
  // The clause the plan is explicit about: a single precise figure with nothing beside it reads as a
  // measurement.
  const { body } = mount(table({
    rows: [{ actionID: "commit", label: "Commit", utility: 20, unit: "MUSD", feasible: true, sensitivity: 1 }],
  }));
  assert.match(textOf(body), /no spread was reported, so its precision is unknown/);
});

test("a row with no recorded costs says the number cannot be checked, rather than reading as free", () => {
  const { body } = mount();
  assert.match(textOf(body), /No cost assumptions are recorded against this number/);
});

test("moving the slider changes the preferred action and the panel says it extrapolated", () => {
  const { body, handle, saved } = mount();
  assert.match(handle.subtitle(), /^Acquire 3D at 60 USD\/bbl$/);
  const slider = body.querySelector(".action-slider");
  slider.value = "90";
  slider.dispatch("input");
  assert.match(handle.subtitle(), /^Commit at 90 USD\/bbl$/);
  assert.deepEqual(saved.at(-1), { at: 90 });
  assert.match(textOf(body), /extrapolated along a declared 1 per USD\/bbl; the model was not re-run/);
  // The spread was measured at 60 and is not carried to 90.
  assert.match(textOf(body), /reported at 60 only and not projected here/);
});

test("the threshold is shown as a value with the actions it separates", () => {
  const { body } = mount();
  const threshold = body.querySelector(".action-threshold");
  assert.notEqual(threshold, null);
  assert.match(textOf(threshold), /68\.3333 USD\/bbl/);
  assert.match(textOf(threshold), /Acquire 3D → Commit/);
});

test("when there is no threshold the panel says so and draws none", () => {
  const { body } = mount(table({
    parameter: { name: "oil price", unit: "USD/bbl", value: 60, min: 40, max: 65, step: 1 },
  }));
  assert.equal(body.querySelector(".action-threshold"), null);
  assert.match(textOf(body.querySelector(".action-nothreshold")), /preferred across the whole declared range/);
});

test("stepping to the threshold shows a tie rather than a winner", () => {
  /*
   * At the crossing the two actions are level, and a tie presented as a win is a decision the numbers
   * did not make. The jump exists so a reader can stand exactly there and see that.
   */
  const { body, handle } = mount();
  body.querySelector(".action-jump").dispatch("click");
  assert.match(textOf(body), /TIED/);
  assert.match(textOf(body), /Level with Acquire 3D at this value/);
  assert.match(handle.subtitle(), /^Commit \(tied\) at 68\.3333 USD\/bbl$/);
});

test("with no declared parameter the slider is disabled and says why beside it", () => {
  /*
   * Rendering it and letting it do nothing would be worse; rendering nothing would leave a reader
   * hunting for the adjustment the acceptance row promises.
   */
  const { body } = mount(table({ parameter: undefined }));
  assert.equal(body.querySelector(".action-slider").disabled, true);
  assert.match(textOf(body), /declares no adjustable scenario parameter, so there is nothing to vary/);
});

test("a parameter with no note says what varying it means is unstated", () => {
  const { body } = mount(table({
    parameter: { name: "oil price", unit: "USD/bbl", value: 60, min: 40, max: 100, step: 1 },
  }));
  assert.match(textOf(body), /Nothing records what oil price covers or excludes/);
});

test("a table with no stated basis says nothing here says what the numbers mean", () => {
  const { body } = mount(table({ basis: undefined }));
  assert.match(textOf(body), /How these utilities were produced is not recorded/);
});

test("a row links back to the call that produced it", () => {
  const { body, published } = mount();
  body.querySelector(".action-link").dispatch("click");
  assert.deepEqual(published.at(-1).selection, { kind: "call", callID: "call-19" });
});

test("the panel definition is what the dock expects", () => {
  assert.equal(actionComparisonPanel.type, "action-comparison");
  assert.equal(actionComparisonPanel.name, "Action comparison");
  assert.deepEqual(actionComparisonPanel.expresses, ["call"]);
  const body = document.createElement("div");
  const handle = actionComparisonPanel.mount(body, {
    instanceID: "a", params: { actionTable: table() }, run: null,
    bus: new SelectionBus(), setParams() {}, reveal() {},
  });
  assert.match(handle.compact(), /3 actions compared; Acquire 3D preferred, switching at 68\.3333/);
});

test("no browser dialog is used anywhere in this module", () => {
  const source = readFileSync(new URL("../dist/src/panel-action-comparison.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\b(?:window\.)?(?:prompt|confirm|alert)\s*\(/);
});
