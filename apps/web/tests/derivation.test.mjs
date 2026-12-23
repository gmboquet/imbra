import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  asNumber,
  compare,
  derivationsIn,
  fitVelocity,
  fusePrecision,
  produced,
  refusal,
  sweepsIn,
} from "../dist/src/derivation.js";
import { readResearchRun } from "../dist/src/research-run.js";
import { readToolCall } from "../dist/src/tool-call.js";

const FIXTURE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "..",
  "reference-fixtures",
  "research-run.reference.json",
);
const run = readResearchRun(JSON.parse(readFileSync(FIXTURE, "utf8")), "run-reference");
const derivations = derivationsIn(run.calls);
const byTool = (tool) => derivations.filter((d) => d.tool === tool);

test("a tool that returns an error object has not succeeded, whatever the trace says", () => {
  /*
   * `ok` records the call returning, not the tool working. In the reference run `apparent_velocity`
   * was invoked with two stations and returned `{"error": "need at least 3 stations", "n": 2}` with
   * `ok` true — a failure the trace calls a success, and a derivation row with no numbers in it and
   * no explanation unless this is caught.
   */
  const failed = readToolCall({ tool: "t", n: 1, ok: true, result: { error: "need at least 3 stations" } });
  assert.equal(produced(failed), false);
  assert.equal(refusal(failed), "need at least 3 stations");
  const worked = readToolCall({ tool: "t", n: 2, ok: true, result: { value: 1 } });
  assert.equal(produced(worked), true);
  assert.equal(refusal(worked), null);
});

test("the failed velocity fit is kept, and paired with the call that redid it", () => {
  // Deleting the failure deletes the reasoning: the model's response was to fetch a third station
  // 1,311 km away, which is the most interesting thing it did.
  const fits = byTool("apparent_velocity");
  assert.equal(fits.length, 2);
  assert.equal(fits[0].ok, false);
  assert.match(fits[0].refusal, /at least 3 stations/);
  assert.equal(fits[0].supersededBy, fits[1].callID);
  assert.equal(fits[1].ok, true);
});

test("the view reaches the tool's velocity by its own arithmetic", () => {
  // Times are measured from the source pulse, so the fit goes through the origin.
  const fitted = fitVelocity([52.7, 120.7, 214.2], [12.4, 28.4, 50.4]);
  assert.ok(Math.abs(fitted.velocity - 4.25) < 0.001, `got ${fitted.velocity}`);
  assert.ok(fitted.rSquared > 0.999);
  assert.equal(fitVelocity([1], [1]), null, "one station is not a line");

  const good = byTool("apparent_velocity")[1];
  assert.equal(good.check.state, "agrees");
  assert.equal(good.check.reported, 4.25);
});

test("the fusion identity reproduces the tool exactly, and the panel says so", () => {
  // Verified against the tool's own output rather than against a number typed here.
  const fused = fusePrecision([800, 683], [256, 2500], 683, 10000);
  assert.ok(Math.abs(fused.mean - 786.7234) < 1e-3, `got ${fused.mean}`);
  assert.ok(Math.abs(fused.variance - 226.950355) < 1e-2);
  // The prior is a source like any other; that is what makes it a prior rather than a nudge.
  assert.equal(fused.precisions.length, 3);

  for (const derivation of byTool("fuse_estimates")) {
    assert.equal(derivation.check.state, "agrees", `call ${derivation.callID}`);
  }
});

test("an operator the view cannot reproduce says so rather than showing a tick", () => {
  // A flood fill over a raster this view does not hold. `not-checked` with a reason is honest;
  // a checkmark would be a claim nobody earned.
  const impoundment = byTool("compute_impoundment")[0];
  assert.equal(impoundment.check.state, "not-checked");
  assert.match(impoundment.check.why, /raster this view does not hold/);
  assert.equal(impoundment.expression, null);
});

test("a mismatch carries both numbers rather than hiding one", () => {
  const differs = compare(100, 105);
  assert.equal(differs.state, "differs");
  assert.equal(differs.reported, 100);
  assert.equal(differs.recomputed, 105);
  assert.equal(differs.residual, 5);
  // The tolerance follows the reported value's own precision: a tool rounding to four figures cannot
  // be held to twelve, and anything looser would call a real mismatch agreement.
  assert.equal(compare(786.7234, 786.7234004).state, "agrees");
  assert.equal(compare(786.7234, 759.9).state, "differs");
  assert.equal(compare(null, 5).state, "not-checked");
});

test("a swept argument is one curve, not n rows", () => {
  /*
   * Ten calls at ten water levels are a stage–volume curve. Rendering them as ten rows hides the
   * shape, and the shape — that it rises, and how steeply — is what a reader can actually check.
   */
  const sweeps = sweepsIn(run.calls);
  assert.ok(sweeps.length >= 2, "the reference run sweeps two cases");
  const cobalt = sweeps.find((sweep) => sweep.tool.includes("cobalt"));
  assert.ok(cobalt.points.length >= 4);
  // Sorted by the swept parameter, so the curve is a curve and not a scribble in call order.
  for (const [index, point] of cobalt.points.entries()) {
    if (index > 0) assert.ok(point.x > cobalt.points[index - 1].x);
  }
  assert.equal(cobalt.monotonic, true, "volume rises with water level");
  // The doc's own figures, read back out of the run.
  const at2000 = cobalt.points.find((point) => point.x === 2000);
  assert.ok(Math.abs(at2000.y - 1600) < 0.1);
  // Every point reaches the calls that produced it.
  assert.ok(cobalt.points.every((point) => point.callIDs.every((id) => /^call-\d+$/.test(id))));
});

test("a level computed twice is one point carrying two calls, not two dots on top of each other", () => {
  /*
   * Found on screen. The Amber sweep runs six calls over three water levels, and drawn as six points
   * three of them sat exactly underneath the other three — which looks like a six-sample curve and
   * would hide a disagreement completely if the repeats ever returned different volumes.
   */
  const amber = sweepsIn(run.calls).find((sweep) => sweep.tool.includes("amber"));
  assert.equal(amber.calls, 6);
  assert.equal(amber.points.length, 3, "three levels, however many times each was computed");
  assert.deepEqual(amber.points.map((point) => point.x), [2955, 2956, 2957]);
  for (const point of amber.points) {
    assert.equal(point.callIDs.length, 2);
    assert.equal(point.disagrees, false, "and in this run the repeats agree");
    assert.deepEqual(point.values, []);
  }
  assert.ok(Math.abs(amber.points[1].y - 800) < 0.01, "2,956 m is the value the run went on to fuse");
});

test("repeats that disagree are flagged rather than averaged away", () => {
  // A mean of two contradictory volumes is a third number nothing computed. Both are kept and the
  // point says they differ.
  const contradictory = sweepsIn([
    ...[1, 2, 3].map((n) =>
      readToolCall({
        call_id: `call-${n}`,
        n,
        tool: "compute_impoundment",
        ok: true,
        args: { case: "x", water_level_m: 1900 + n },
        result: { volume_Mm3: 100 * n },
      }),
    ),
    readToolCall({
      call_id: "call-9",
      n: 9,
      tool: "compute_impoundment",
      ok: true,
      args: { case: "x", water_level_m: 1902 },
      result: { volume_Mm3: 555 },
    }),
  ])[0];
  const clash = contradictory.points.find((point) => point.x === 1902);
  assert.equal(clash.disagrees, true);
  assert.deepEqual(clash.values, [200, 555]);
  assert.deepEqual(clash.callIDs, ["call-2", "call-9"]);
  // The curve keeps the first answer rather than a mean, and the flag is what carries the finding.
  assert.equal(clash.y, 200);
});

/* ------------------------------------------------------------------------------- swept geometry */

const impoundmentCall = (n, waterLevel, extra = {}) =>
  readToolCall({
    call_id: `call-${n}`,
    n,
    tool: "compute_impoundment",
    ok: true,
    args: { case: "shape", water_level_m: waterLevel },
    result: { volume_Mm3: 100 * n, ...extra },
  });

test("a step that traced a shoreline carries it, and one that did not stays null", () => {
  /*
   * Nothing in the reference run populates `outline_lonlat` — eleven water levels, eleven volumes,
   * not one outline — so this is the forward-looking half of §7.8.7: the field a tool that does trace
   * a shoreline needs, read exactly as carefully as the number beside it.
   */
  const ring = [[85.1, 28.2], [85.2, 28.2], [85.15, 28.3]];
  const sweep = sweepsIn([
    impoundmentCall(1, 1900),
    impoundmentCall(2, 1910, { outline_lonlat: ring }),
    impoundmentCall(3, 1920),
  ])[0];
  assert.deepEqual(sweep.points.find((p) => p.x === 1900).geometry, null);
  assert.deepEqual(sweep.points.find((p) => p.x === 1910).geometry, ring);
  assert.deepEqual(sweep.points.find((p) => p.x === 1920).geometry, null);
});

test("a malformed outline is dropped whole rather than read as a shorter shoreline", () => {
  const sweep = sweepsIn([
    impoundmentCall(1, 1900, { outline_lonlat: [[85.1, 28.2], ["not", "a point"]] }),
    impoundmentCall(2, 1910, { outline_lonlat: "not even an array" }),
    impoundmentCall(3, 1920),
  ])[0];
  assert.equal(sweep.points.every((p) => p.geometry === null), true);
});

test("a level computed twice keeps the first call's shape, the same rule as its value", () => {
  const ringA = [[85.1, 28.2], [85.2, 28.2], [85.15, 28.3]];
  const ringB = [[86.1, 29.2], [86.2, 29.2], [86.15, 29.3]];
  const sweep = sweepsIn([
    impoundmentCall(1, 1900),
    impoundmentCall(2, 1910, { outline_lonlat: ringA }),
    impoundmentCall(3, 1920),
    // A repeat of 1910 that traced a different shape must not silently replace the first.
    readToolCall({
      call_id: "call-9",
      n: 9,
      tool: "compute_impoundment",
      ok: true,
      args: { case: "shape", water_level_m: 1910 },
      result: { volume_Mm3: 999, outline_lonlat: ringB },
    }),
  ])[0];
  const at1910 = sweep.points.find((p) => p.x === 1910);
  assert.deepEqual(at1910.geometry, ringA);
  assert.equal(at1910.callIDs.length, 2);
});

test("a number a tool spelled as text is still a number", () => {
  // `volume_Mm3` comes back as "400" and `volume_m3` as "1.1913802e+09".
  assert.equal(asNumber("400"), 400);
  assert.equal(asNumber("1.1913802e+09"), 1191380200);
  assert.equal(asNumber(""), null);
  assert.equal(asNumber("not a number"), null);
  assert.equal(asNumber(null), null);
});

test("every derivation says how it was identified, because the contract does not carry it", () => {
  // Recognised by tool name against a table, which is guesswork with a shelf life. Saying so is what
  // stops it from being read as something the runtime declared.
  assert.ok(derivations.length > 0);
  assert.ok(derivations.every((d) => d.basis === "by-tool-name"));
});

/* ------------------------------------------------------------------- operands, units, holdout */

test("an operand names the calls that produced it, which is the cross-modal join", () => {
  /*
   * The point of the panel, and the thing execution-order adjacency can only approximate: the three
   * onset times came from three separate ground-motion measurements, and the distances from the
   * catalogue. The join happens here, at the operand, and this is where it can be shown.
   */
  const fit = byTool("apparent_velocity")[1];
  const [d, t] = fit.operands;
  assert.equal(t.binding, "literal-match");
  assert.deepEqual(t.fromCallIDs, ["call-36", "call-37", "call-63"]);
  assert.equal(t.modality, "seismic");
  assert.deepEqual(t.values, [12.4, 28.4, 50.4]);
  assert.equal(t.candidates, 0, "an unambiguous binding has no candidates to count");

  /*
   * And the other operand refuses, which is the same rule doing the other half of its job: the same
   * three distances appear in four separate station listings, so no one of them produced this. Four
   * arrows would read as four sources; a count reads as what it is.
   */
  assert.equal(d.binding, "ambiguous");
  assert.equal(d.candidates, 4);
  assert.deepEqual(d.fromCallIDs, [], "an ambiguous operand draws no arrows at all");
});

test("a partly traced operand draws nothing, and says that is what happened", () => {
  /*
   * The dangerous case. Two of three arrival times located would draw two arrows and leave a reader
   * to assume the third came from the same place — the exact assumption this column exists to stop
   * somebody making. So it draws none, and `partial` says why, which is not the same finding as
   * `none`: one of them means nothing was traced, the other means some of it was.
   */
  const partial = derivationsIn([
    readToolCall({ call_id: "a", n: 1, tool: "t", ok: true, result: { onset_seconds_after_origin: 9.8 } }),
    readToolCall({
      call_id: "b",
      n: 2,
      tool: "apparent_velocity",
      ok: true,
      args: { distances_km: [1, 2, 3], onset_times_s: [9.8, 1234.5, 6789.1] },
      result: { apparent_velocity_km_s: 1 },
    }),
  ]);
  const times = partial[0].operands[1];
  assert.equal(times.binding, "partial");
  assert.deepEqual(times.fromCallIDs, [], "not two arrows and a silence");

  // Nothing found at all is its own answer, and the reference run has one: the scenario midpoint
  // came from the task statement, so no call in the run carries it.
  const nothing = derivationsIn([
    readToolCall({
      call_id: "a",
      n: 1,
      tool: "apparent_velocity",
      ok: true,
      args: { distances_km: [111.1, 222.2], onset_times_s: [1, 2] },
      result: { apparent_velocity_km_s: 1 },
    }),
  ]);
  assert.equal(nothing[0].operands[0].binding, "none");
});

test("a value that half the run contains identifies nothing, and is not made to", () => {
  /*
   * Found by looking at the panel. A 168-point precipitation series of zeroes and tenths matched nine
   * earlier weather calls, and the row drew nine provenance arrows off one operand — the pigeonhole
   * principle rendered as a finding. Worse than no arrows, because it looks like an answer.
   */
  const series = byTool("summarise_series")[0].operands[0];
  assert.equal(series.binding, "ambiguous");
  assert.ok(series.candidates > 1);
  assert.deepEqual(series.fromCallIDs, []);
});

test("an operand drawn from several modalities says mixed rather than picking one", () => {
  const mixed = derivationsIn([
    readToolCall({ call_id: "a", n: 1, tool: "t", modality: "seismic", ok: true, result: { v: 11.1 } }),
    readToolCall({ call_id: "b", n: 2, tool: "u", modality: "terrain", ok: true, result: { v: 22.2 } }),
    readToolCall({
      call_id: "c",
      n: 3,
      tool: "apparent_velocity",
      ok: true,
      args: { distances_km: [11.1, 22.2], onset_times_s: [1, 2] },
      result: { apparent_velocity_km_s: 11.1 },
    }),
  ]);
  const distances = mixed[0].operands[0];
  assert.equal(distances.binding, "literal-match");
  assert.equal(distances.modality, null, "two modalities and no agreement is not one of them");
});

test("the unit the operator implies is checked against the unit the result carries", () => {
  // Distance over time. Not a dimensional-analysis engine — one string against another, which is
  // enough to catch an operand arriving in the wrong unit or a panel reading the wrong field.
  const fit = byTool("apparent_velocity")[1];
  assert.equal(fit.units.state, "balances");
  assert.equal(fit.units.expected, "km/s");
  assert.equal(fit.units.actual, "km/s");

  // An operator with no unit algebra worth stating says so rather than claiming a balance.
  assert.equal(byTool("compute_impoundment")[0].units.state, "not-checked");
});

test("every summarised series is recomputed, and all sixteen agree", () => {
  /*
   * The cheapest operator in the run and the most worth checking: a sum over a series the call
   * carries in its own arguments. A disagreement here could only mean the view read the wrong field
   * or the tool computed the wrong thing, which is the whole defect class the check exists for.
   */
  const summaries = byTool("summarise_series");
  assert.equal(summaries.length, 16);
  assert.ok(summaries.every((d) => d.check.state === "agrees"), "all sixteen reproduce");
  assert.equal(summaries[0].resultLabel, "total");
});

test("a fit is reported by its holdout, and a rejected law is kept", () => {
  /*
   * A training score is the number a fit always has and the one that says least. `train_r2 = 0.873`
   * with `holdout_r2 = 0.0` and `passed = false` is a law the tool threw out; a panel showing 0.873
   * alone has published it.
   */
  const law = derivationsIn([
    readToolCall({
      call_id: "a",
      n: 1,
      tool: "discover_empirical_law",
      ok: true,
      args: { x: [1, 2, 3], y: [2, 4, 6], x_unit: "mm", y_unit: "m" },
      result: { train_r2: 0.873, holdout_r2: 0.0, passed: false, expression: "y = 2x" },
    }),
  ])[0];
  assert.equal(law.holdout.trainR2, 0.873);
  assert.equal(law.holdout.holdoutR2, 0);
  assert.equal(law.holdout.passed, false);
  assert.equal(law.ok, false, "a law the tool rejected did not produce a law");
  assert.equal(law.resultLabel, "holdout R²", "the headline is the score that cannot be faked");
  assert.equal(law.resultValue, 0);
  // Kept in the list rather than filtered out: that the run tried and failed is a finding.
  assert.equal(derivationsIn([
    readToolCall({
      call_id: "a",
      n: 1,
      tool: "discover_empirical_law",
      ok: true,
      args: {},
      result: { train_r2: 0.873, holdout_r2: 0, passed: false },
    }),
  ]).length, 1);

  // Refitting the same data is a second opinion, not a check, and the panel says which.
  assert.equal(law.check.state, "not-checked");
  assert.match(law.check.why, /second opinion from the same data/);
});

test("a derivation with no holdout does not grow an empty one", () => {
  // `null` says the tool measured none. An object of nulls would put "train R² —" on every row in
  // the panel, which reads as a fit that scored nothing rather than as a thing that is not a fit.
  assert.equal(byTool("apparent_velocity")[1].holdout, null);
  assert.equal(byTool("fuse_estimates")[0].holdout, null);
});
