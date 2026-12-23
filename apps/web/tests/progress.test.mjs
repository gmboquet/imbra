import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  failuresOf,
  inFlightOf,
  phasesOf,
  planCoverage,
  progressOf,
  timeSplit,
  verificationOf,
} from "../dist/src/progress.js";
import { readResearchRun, researchRunFromCalls } from "../dist/src/research-run.js";
import { readToolCall } from "../dist/src/tool-call.js";

const FIXTURE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "..",
  "reference-fixtures",
  "research-run.reference.json",
);
const run = readResearchRun(JSON.parse(readFileSync(FIXTURE, "utf8")), "run-reference");

test("plan coverage separates never-attempted from cannot-be-told", () => {
  /*
   * Three outcomes, not two. A step that named a tool nobody called is a hole in the work; a step that
   * named no tool at all cannot be scored either way. Folding the second into the first would report
   * eighty-one abandoned sub-tasks in a run that abandoned three.
   */
  const coverage = planCoverage(run);
  assert.equal(coverage.listed, 116);
  assert.equal(coverage.neverAttempted, 2);
  assert.equal(coverage.undetermined, 79);
  assert.equal(coverage.attempted, 35);
  assert.equal(coverage.completed + coverage.withFailures, coverage.attempted);
  // The four outcomes partition the plan, so the bar's segments cannot sum to more than the whole.
  const whole =
    coverage.completed + coverage.withFailures + coverage.neverAttempted + coverage.undetermined;
  assert.equal(whole, coverage.listed);
});

test("a run whose own plan count disagrees with its plan says both numbers", () => {
  /*
   * This run's own count agrees with what it listed — 116 against 116 — so the disagreement this field
   * exists to catch has to be demonstrated on a run built to show it. Rendering either number alone
   * would make the denominator a choice nobody can see, whichever way the two counts differ.
   */
  const coverage = planCoverage(run);
  assert.equal(coverage.declared, 116);
  assert.equal(coverage.countsDisagree, false, "this run's own count and what it listed agree");

  const grew = readResearchRun({
    reasoning: {
      n_plan: 5,
      plan: Array.from({ length: 8 }, (_, index) => ({ n: index + 1, text: `step ${index + 1}` })),
    },
  });
  const mismatched = planCoverage(grew);
  assert.equal(mismatched.declared, 5);
  assert.equal(mismatched.listed, 8);
  assert.equal(mismatched.countsDisagree, true, "5 declared against 8 listed is a real disagreement");

  const agreeing = planCoverage(researchRunFromCalls([]));
  assert.equal(agreeing.countsDisagree, false, "an absent count is not a disagreement");
});

test("a step whose tool returned an error object did not complete", () => {
  const calls = [
    readToolCall({ call_id: "a", n: 1, tool: "fit", ok: true, result: { error: "need 3 stations" } }),
  ];
  const built = readResearchRun({
    chain: [{ call_id: "a", n: 1, tool: "fit", ok: true, result: { error: "need 3 stations" } }],
    reasoning: { plan: [{ n: 1, text: "Run fit over the stations." }] },
  });
  assert.equal(calls.length, 1);
  const coverage = planCoverage(built);
  assert.equal(coverage.attempted, 1);
  assert.equal(coverage.completed, 0, "ok: true over an error result is not a completed sub-task");
  assert.equal(coverage.withFailures, 1);
});

test("segments are grouped on a basis the panel names, because the runtime declares none", () => {
  const phases = phasesOf(run);
  assert.equal(phases.basis, "by-modality");
  assert.match(phases.why, /records no phases/);
  // Nine kinds of data, and the run left one for another twenty times — twenty-one contiguous runs
  // of calls. The strip shows the nine and states the twenty, rather than drawing twenty-one
  // unreadable slivers or nine tidy blocks that would make a thrashing run look orderly.
  assert.equal(phases.segments.length, 9);
  assert.equal(phases.switches, 20);
  const shares = phases.segments.reduce((total, segment) => total + segment.share, 0);
  assert.ok(Math.abs(shares - 1) < 1e-9, `shares should sum to 1, got ${shares}`);
});

test("segment widths follow measured time when there is any, and say so when there is not", () => {
  // The reference run timed none of its 137 calls, so a strip proportional to elapsed would be a
  // picture of a quantity nobody measured.
  const untimed = phasesOf(run);
  assert.equal(untimed.widthBasis, "call-count");
  assert.match(untimed.why, /timed no calls/);
  assert.ok(untimed.segments.every((segment) => segment.seconds === null));

  const timed = phasesOf(
    researchRunFromCalls([
      readToolCall({ call_id: "a", n: 1, tool: "t", modality: "seismic", duration_s: 30 }),
      readToolCall({ call_id: "b", n: 2, tool: "u", modality: "terrain", duration_s: 10 }),
    ]),
  );
  assert.equal(timed.widthBasis, "elapsed");
  assert.equal(timed.segments[0].share, 0.75, "thirty seconds against forty");
  assert.equal(timed.segments[0].seconds, 30);
});

test("a segment containing a failure is marked as one rather than counted as done", () => {
  const phases = phasesOf(
    researchRunFromCalls([
      readToolCall({ call_id: "a", n: 1, tool: "t", modality: "seismic", ok: false }),
      readToolCall({ call_id: "b", n: 2, tool: "t", modality: "seismic", ok: true, result: { v: 1 } }),
      readToolCall({ call_id: "c", n: 3, tool: "u", modality: "terrain", ok: true, result: { v: 1 } }),
    ]),
  );
  assert.equal(phases.segments[0].state, "done-with-failures");
  assert.equal(phases.segments[0].failed, 1);
  assert.equal(phases.segments[1].state, "done");
});

test("a segment does not roll a refusal into its failure count", () => {
  /*
   * Caught on screen rather than in a suite: the seismic segment's chip read `5 FAILED` over four
   * failed calls and one `apparent_velocity` that returned `{"error": …}` with `ok` true. The strip is
   * exactly where a reader skims for that number, so it is the worst place to overstate it.
   */
  const seismic = phasesOf(run).segments.find((segment) => segment.name === "seismic");
  assert.equal(seismic.failed, 4);
  assert.equal(seismic.refused, 1);
  assert.equal(seismic.state, "done-with-failures", "a refusal still marks the segment");
  // Across the whole run the two add up to what the failures block reports, and neither is inflated.
  const phases = phasesOf(run);
  const failed = phases.segments.reduce((total, segment) => total + segment.failed, 0);
  const refused = phases.segments.reduce((total, segment) => total + segment.refused, 0);
  assert.equal(failed, failuresOf(run).count);
  assert.equal(refused, failuresOf(run).refused);
});

test("tool time against wall clock is refused when either half is unmeasured", () => {
  /*
   * The gap between them is the model and the verifier, and it is the most decision-relevant number
   * about a run. Which is exactly why it must not be computed from an absent numerator — a percentage
   * like that is what gets quoted back later as if somebody measured it.
   */
  const absent = timeSplit(run);
  assert.equal(absent.toolFraction, null);
  assert.match(absent.why, /timed none of its 137 calls/);
  assert.ok(absent.elapsedSeconds > 1000, "the wall clock is known even though the calls are not");

  const measured = timeSplit({ ...run, toolSeconds: 648, elapsedSeconds: 1725 });
  assert.ok(Math.abs(measured.toolFraction - 0.3757) < 1e-3, `got ${measured.toolFraction}`);
  assert.equal(measured.otherSeconds, 1725 - 648);
  assert.equal(measured.why, null);
});

test("overlapping calls cannot make the tool bar wider than the run", () => {
  // Parallel calls sum past the wall clock, and a segment wider than its own track renders as a
  // measurement rather than as the layout bug it is.
  const split = timeSplit({ ...run, toolSeconds: 5000, elapsedSeconds: 1000 });
  assert.equal(split.toolFraction, 1);
  assert.equal(split.otherSeconds, 0);
});

test("a tool that refused is counted apart from a call that broke", () => {
  /*
   * `apparent_velocity` returned `{"error": "need at least 3 stations"}` with `ok` true. Adding it to
   * the failure count overstates what the platform detected; dropping it understates what happened.
   * So both numbers are reported and neither is invented.
   */
  const failures = failuresOf(run);
  assert.equal(failures.count, 5);
  assert.equal(failures.of, 137);
  assert.equal(failures.callIDs.length, 5);
  assert.equal(failures.refused, 1);
  assert.match(failures.refusals[0].why, /at least 3 stations/);
  assert.equal(failures.refusals[0].tool, "apparent_velocity");
});

test("a rejected run does not report as a finished one", () => {
  const rejected = verificationOf(run);
  assert.equal(rejected.state, "rejected");
  assert.equal(rejected.unsupported, 16);
  assert.equal(rejected.claims, 38);
  assert.match(rejected.line, /16 of 38 claims unsupported/);
  assert.equal(rejected.stoppedReason, "verifier_rejected");

  // No verdict is its own state. Rendering it as either of the other two is a verdict nobody reached.
  const unknown = verificationOf(researchRunFromCalls([]));
  assert.equal(unknown.state, "unknown");
  assert.match(unknown.line, /no verdict recorded/);
  assert.equal(verificationOf(researchRunFromCalls([]), true).state, "not-verified");
});

test("a call is in flight only when the run said when it started", () => {
  /*
   * In a run that timed nothing, every call has no duration — so "no duration" alone would put a live
   * waiting indicator on a run that finished twenty minutes ago. The started-at is what makes it a
   * finding.
   */
  assert.equal(inFlightOf(run), null);
  const live = researchRunFromCalls([
    readToolCall({ call_id: "a", n: 1, tool: "t", started_at_s: 10, duration_s: 2 }),
    readToolCall({ call_id: "b", n: 2, tool: "fetch_weather_series", started_at_s: 12 }),
  ]);
  const flight = inFlightOf(live, 87);
  assert.equal(flight.callID, "b");
  assert.equal(flight.tool, "fetch_weather_series");
  assert.equal(flight.elapsedSeconds, 75, "the platform's default connect timeout, as it happens");
  assert.equal(inFlightOf(live).elapsedSeconds, null, "with no clock, the wait is not invented");
});

test("the whole strip is one read of one run", () => {
  const progress = progressOf(run);
  assert.equal(progress.coverage.listed, 116);
  assert.equal(progress.verification.state, "rejected");
  assert.equal(progress.inFlight, null);
  // A run with an open call marks its segment running rather than done.
  const live = progressOf(
    researchRunFromCalls([
      readToolCall({ call_id: "a", n: 1, tool: "t", modality: "weather", started_at_s: 0 }),
    ]),
    75,
  );
  assert.equal(live.phases.segments[0].state, "running");
  assert.equal(live.verification.state, "not-verified");
});
