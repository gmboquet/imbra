import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  AVAILABILITY_LABEL,
  compareCurves,
  computableOn,
  readingsOver,
  datumsAgree,
  depthRange,
  readWells,
  segmentsOf,
} from "../dist/src/well-log.js";

const FIXTURE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "..",
  "reference-fixtures",
  "well-logs.reference.json",
);
const raw = JSON.parse(readFileSync(FIXTURE, "utf8"));
const wells = readWells(raw);
const wellA = wells[0];
const curve = (id) => wellA.curves.find((item) => item.curveID === id);

test("the fixture says it is synthetic, because nothing here was measured", () => {
  assert.match(raw.note, /SYNTHETIC/);
  assert.match(raw.note, /invented/);
});

test("the generated well data stays consistent across panels", () => {
  for (const [i, well] of wells.entries()) {
    assert.match(well.name, /^Synthetic /);
    const row = raw.matrices[0].rows[i];
    assert.equal(row.rowID, well.wellID);
    assert.deepEqual(row.cells, raw.wells[i].inventory);
    for (const item of well.curves) {
      assert.equal(item.values.length, item.depths.length);
      assert.ok(item.depths.every((depth, j) => !j || depth > item.depths[j - 1]));
      assert.ok(item.values.every((value) => value === null || value > 0));
    }
  }
  const core = curve("SYN-A-CPOR");
  for (const [i, diagram] of raw.images.entries()) {
    assert.equal(diagram.depthM, core.depths[i]);
    assert.equal(diagram.sample, raw.matrices[1].rows[i].rowID);
    assert.equal(raw.matrices[1].rows[i].cells.Porosity.value, `${core.values[i]}%`);
    assert.match(diagram.url, /^data:image\/svg\+xml;base64,/);
  }
  const profile = raw.sections[0];
  for (const horizon of profile.horizons) {
    assert.equal(horizon.values.length, profile.traces.length);
    assert.ok(horizon.values.every((v, i) =>
      v >= profile.start && v <= profile.start + (profile.traces[i].length - 1) * profile.sampleInterval));
  }
});

test("the archive distinguishes held, absent and unavailable records", () => {
  assert.equal(wellA.inventory["Core"].state, "held");
  assert.equal(wellA.inventory["Microscopy"].state, "absent");
  assert.equal(wellA.inventory["Array sonic"].state, "not-found");
  // Every state carries where the answer came from — including the ones that found nothing, where
  // "what was searched" is the entire content of the answer.
  for (const item of Object.values(wellA.inventory)) {
    assert.notEqual(item.source, "");
    assert.match(AVAILABILITY_LABEL[item.state], /\w/);
  }
  assert.match(wellA.inventory["Array sonic"].source, /Searched/);
  // A state the file does not recognise is `not-found`, which is the state that must never be
  // inferred away — a malformed record has not been searched for successfully.
  const odd = readWells({ wells: [{ name: "x", inventory: { a: { state: "maybe", source: "s" } } }] });
  assert.equal(odd[0].inventory["a"].state, "not-found");
});

test("a depth without a datum is not a depth", () => {
  // Two depths in different datums are two different places. `unstated` is its own value: a datum
  // nobody recorded and a datum that happens to be the kelly bushing are different facts.
  const unstated = readWells(raw)[1].curves[0];
  assert.equal(unstated.datum.kind, "unstated");
  assert.equal(unstated.datum.elevationM, null);
  // And a datum this model does not recognise becomes unstated rather than passing through, because
  // an unknown reference point cannot be compared with anything.
  const odd = readWells({
    wells: [{ name: "x", curves: [{ mnemonic: "m", depths: [1], datum: { kind: "moon" } }] }],
  });
  assert.equal(odd[0].curves[0].datum.kind, "unstated");
});

test("two curves are told whether they belong on one axis, and it is never assumed", () => {
  const log = curve("SYN-A-PHIT");
  const core = curve("SYN-A-CPOR");
  const gamma = curve("SYN-A-GR");

  const mixed = compareCurves(log, core);
  assert.equal(mixed.agree, false);
  assert.match(mixed.why, /kelly-bushing against core-shifted/);

  const same = compareCurves(log, gamma);
  assert.equal(same.agree, true);
  assert.match(same.why, /both kelly-bushing at 128 m/);
  assert.ok(same.shared > 0);

  // "In common" counts from the sparser curve, so it cannot exceed what the smaller set holds. A dense
  // log against a six-point core read "49 depths in common" when counted from the log's side.
  const mk = (depths) => ({ ...gamma, depths, values: depths.map(() => 1) });
  const dense = mk(Array.from({ length: 400 }, (_, n) => 1200 + n * 0.125));
  const sixPoints = mk([1201, 1207, 1213, 1219, 1225, 1231]);
  assert.equal(compareCurves(dense, sixPoints).shared, 6, "counted from the dense side");
  assert.equal(compareCurves(sixPoints, dense).shared, 6, "the count changed with the order the curves were passed in");
  // Out of order is not a different answer.
  assert.equal(compareCurves(mk([1231, 1201, 1219]), dense).shared, 3);

  // Same kind at different elevations is not the same datum, and a tenth of a metre is the slack.
  assert.equal(datumsAgree({ kind: "ground", elevationM: 10 }, { kind: "ground", elevationM: 10.05 }).agree, true);
  assert.equal(datumsAgree({ kind: "ground", elevationM: 10 }, { kind: "ground", elevationM: 12 }).agree, false);
  // An unstated datum agrees with nothing, including another unstated one.
  assert.equal(datumsAgree({ kind: "unstated", elevationM: null }, { kind: "unstated", elevationM: null }).agree, false);
});

test("a field read out of prose is a candidate, and the curve is not an input", () => {
  const core = curve("SYN-A-CPOR");
  assert.equal(core.candidates.length, 2);
  assert.equal(core.candidates[0].value, "Helium porosimetry");
  assert.ok(core.candidates.every((item) => item.needsHuman === true));
  // A locator on every one, so checking it is one step rather than a search.
  assert.ok(core.candidates.every((item) => item.locator !== ""));

  const usable = computableOn(core);
  assert.equal(usable.ok, false);
  assert.match(usable.why, /candidates for a person to confirm/);
  // A curve with a stated datum and no extracted fields may be computed on.
  assert.equal(computableOn(curve("SYN-A-GR")).ok, true);
  // And one whose depths say nothing about their datum may not.
  assert.equal(computableOn(readWells(raw)[1].curves[0]).ok, false);
});

test("a gap in a curve stays a gap", () => {
  const log = curve("SYN-A-PHIT");
  assert.equal(log.values[42], null);
  assert.equal(log.values[45], null);
  const segments = segmentsOf(log);
  assert.equal(segments.length, 2, "two runs of readings, not one line across the gap");
  assert.equal(segments[0].at(-1).depth, 1220.5);
  assert.equal(segments[1][0].depth, 1223);
  // Nothing was interpolated into the hole on the way through.
  assert.equal(log.values.filter((v) => v === null).length, 4);
});

test("the interval is what was logged, not what the axis could show", () => {
  // A curve whose values are null over four hundred metres does not cover them, and stretching the
  // axis to include them draws blank ground as though something had been recorded there.
  const range = depthRange(wellA.curves);
  assert.equal(range.top, 1200);
  assert.equal(range.bottom, 1248);
  assert.equal(depthRange([]), null);
});

test("a curve says how many readings it has and where, not a share of the interval", () => {
  const range = depthRange(wellA.curves);
  const dense = readingsOver(curve("SYN-A-GR"), range);
  const sparse = readingsOver(curve("SYN-A-PHIT"), range);
  assert.ok(dense.count > sparse.count,
    `the dense curve reports ${dense.count} readings and the sparse one ${sparse.count}`);
  // Both lie inside the interval they are reported against.
  for (const read of [dense, sparse]) {
    assert.ok(read.first >= range.top && read.last <= range.bottom);
  }
  // No readings is a count of none with no span, never a 100% that reads as complete coverage.
  assert.deepEqual(readingsOver({ depths: [], values: [] }, range), { count: 0, first: null, last: null });
});

test("a reading whose depth is not a number is dropped with its depth", () => {
  // Keeping the value and dropping the depth slides every later reading one place up the well.
  const odd = readWells({
    wells: [{ name: "x", curves: [{ mnemonic: "m", depths: [100, null, 300], values: [1, 2, 3] }] }],
  });
  const only = odd[0].curves[0];
  assert.deepEqual(only.depths, [100, 300]);
  // The reading that belonged to the dropped depth goes with it; 3 stays on 300 rather than sliding
  // up onto it.
  assert.deepEqual(only.values, [1, 3]);
  assert.equal(only.depths.length, only.values.length);
  assert.deepEqual(segmentsOf(only).map((s) => s.map((p) => p.depth)), [[100, 300]]);
});

test("a run that indexed no wells yields none rather than an empty well", () => {
  assert.deepEqual(readWells({}), []);
  assert.deepEqual(readWells({ wells: [{ curves: [] }] }), [], "a well with no name is not a well");
});
