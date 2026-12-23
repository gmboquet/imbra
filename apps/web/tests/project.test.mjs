import assert from "node:assert/strict";
import test from "node:test";

import {
  authoredBy,
  emptyProject,
  exportProject,
  importProject,
  readIndex,
  readProject,
} from "../dist/src/project-store.js";
import {
  buildTimeline,
  inputSummary,
  matchInput,
  matchInputs,
  rollUp,
  spendByRun,
  tasksAsNodes,
} from "../dist/src/project-model.js";
import { layout as programLayout } from "../dist/src/decomposition.js";
import {
  advanceDraft,
  advanceSubmission,
  correlate,
  draftRequest,
  markerIn,
  newDraft,
  newMarker,
  stripMarker,
  waitedFor,
} from "../dist/src/project-draft.js";
import {
  boxFromDrag,
  grabAt,
  isDrawn,
  moveBox,
  normaliseBox,
  nudge,
  resizeBox,
  toSpace,
  viewportFor,
} from "../dist/src/mockup-canvas.js";

const AT = "2026-09-07T10:00:00.000Z";

/* -------------------------------------------------------------------------------------- the store */

test("a project read back is the project that was written", () => {
  const project = emptyProject("Cobalt impoundment", AT);
  project.spec.objective = authoredBy("Estimate the impoundment volume.", { kind: "person", id: "you" }, AT);
  const back = readProject(JSON.parse(exportProject(project)));
  assert.equal(back.name, "Cobalt impoundment");
  assert.equal(back.spec.objective.text, "Estimate the impoundment volume.");
  assert.deepEqual(back.spec.objective.by, { kind: "person", id: "you" });
});

test("storage is not a trusted input and never throws", () => {
  // Browser storage is writable by anything the person has installed, and an application that fails
  // to open because something once wrote a bad byte is worse than one that drops a field.
  assert.equal(readProject(null), null);
  assert.equal(readProject({}), null);
  assert.equal(readProject({ projectID: "p1" }), null, "a project with no name is not a project");
  const salvaged = readProject({
    projectID: "p1",
    name: "Salvage",
    tasks: [{ title: "keep me" }, { nonsense: true }, 7],
    milestones: [{ name: "" }],
    spec: { criteria: [{ text: "" }] },
  });
  assert.equal(salvaged.tasks.length, 1);
  assert.equal(salvaged.tasks[0].state, "planned");
  assert.equal(salvaged.milestones.length, 0);
  assert.equal(salvaged.spec.criteria.length, 0);
});

test("a missing evidence flag reads as required, not as waived", () => {
  // The stricter reading of a missing flag is the safe one: a spec that silently stopped requiring
  // evidence is the failure the whole workbench exists to catch.
  assert.equal(readProject({ projectID: "p", name: "n", spec: {} }).spec.evidenceRequired, true);
  assert.equal(
    readProject({ projectID: "p", name: "n", spec: { evidenceRequired: false } }).spec.evidenceRequired,
    false,
  );
});

test("a recorded figure with no recorded source is not treated as measured", () => {
  const held = readProject({
    projectID: "p",
    name: "n",
    intent: { external: [{ name: "cluster", used: 40 }] },
  });
  assert.equal(held.intent.external[0].used, 40);
  assert.equal(held.intent.external[0].usedFrom, "entered");
  const none = readProject({ projectID: "p", name: "n", intent: { external: [{ name: "c" }] } });
  assert.equal(none.intent.external[0].usedFrom, null);
});

test("an import that would overwrite a held project renames instead", () => {
  // Silently replacing somebody's plan with a file they dragged in is unrecoverable, and a browser
  // has no wastebasket.
  const project = emptyProject("Held", AT);
  const raw = exportProject(project);
  const fresh = importProject(raw, new Set());
  assert.equal(fresh.renamedFrom, null);
  assert.equal(fresh.project.projectID, project.projectID);

  const clash = importProject(raw, new Set([project.projectID]));
  assert.equal(clash.renamedFrom, project.projectID);
  assert.notEqual(clash.project.projectID, project.projectID);
  assert.match(clash.project.name, /imported/);
  assert.equal(importProject("not json", new Set()), null);
});

test("the index survives rubbish without losing the rows it can read", () => {
  const held = readIndex(JSON.stringify([{ projectID: "a", name: "A" }, { name: "" }, 3]));
  assert.deepEqual(held.map((row) => row.projectID), ["a"]);
  assert.deepEqual(readIndex("not json"), []);
});

/* ------------------------------------------------------------------------------- the data formats */

const modalities = [
  { modality: "seismic", reading: "", formats: [".segy", ".mseed"], by: "obspy", available: true, missingFrom: "machine", missing: null, formatSupport: [{ format: ".segy", variant: null, levels: ["decoded"], available: true, limitation: null }, { format: ".mseed", variant: null, levels: ["decoded"], available: true, limitation: null }] },
  { modality: "video", reading: "", formats: [".mp4"], by: "", available: false, missingFrom: "machine", missing: "Install ffmpeg to sample frames out of a video." },
];

const input = (over) => ({
  inputID: "i",
  name: "n",
  modality: "",
  format: "",
  where: "",
  approximateBytes: null,
  note: null,
  ...over,
});

test("an input this machine can read says what reads it", () => {
  const match = matchInput(input({ format: "SEGY" }), modalities);
  assert.equal(match.readiness, "readable");
  assert.equal(match.modality, "seismic");
  assert.match(match.detail, /obspy/);
});

test("an input it cannot read carries the daemon's own sentence about what is missing", () => {
  // The actionable half. "Install ffmpeg" turns a folder that quietly indexed as nothing into a thing
  // somebody can fix in a minute.
  const match = matchInput(input({ format: ".mp4" }), modalities);
  assert.equal(match.readiness, "unreadable");
  assert.match(match.detail, /ffmpeg/);
});

test("an input nothing has classified is a third state, not a refusal", () => {
  /*
   * "This machine cannot read it" and "nobody has said whether this machine can read it" are
   * different findings, and a project planned on the wrong one discovers it at the worst moment.
   */
  const match = matchInput(input({ format: ".las" }), modalities);
  assert.equal(match.readiness, "unmatched");
  assert.equal(match.detail, "");
  assert.equal(matchInput(input({ format: ".segy" }), []).readiness, "unmatched");
});

test("format spelling does not decide readability", () => {
  for (const spelling of ["segy", ".segy", "SEGY", " .SegY "]) {
    assert.equal(matchInput(input({ format: spelling }), modalities).readiness, "readable", spelling);
  }
});

test("the summary counts the two kinds of trouble apart", () => {
  const matches = matchInputs(
    [input({ format: ".segy" }), input({ format: ".mp4" }), input({ format: ".las" })],
    modalities,
  );
  const line = inputSummary(matches);
  assert.match(line, /1 of 3 have advertised decoding support/);
  assert.match(line, /1 cannot/);
  assert.match(line, /1 match nothing/);
  assert.equal(inputSummary([]), "No inputs declared.");
});

/* ---------------------------------------------------------------------------------- the work plan */

const task = (id, over = {}) => ({
  taskID: id,
  title: id,
  dependsOn: [],
  assignedTo: [],
  estimate: { hours: null, tokens: null },
  milestoneID: null,
  state: "planned",
  carriedOutBy: [],
  note: null,
  ...over,
});

test("tasks are laid out by decomposition.ts rather than a second implementation of it", () => {
  const tasks = [task("write", { dependsOn: ["analyse"] }), task("gather"), task("analyse", { dependsOn: ["gather"] })];
  const rows = programLayout(tasksAsNodes(tasks));
  assert.deepEqual(rows.map((r) => [r.node.node_id, r.depth]), [
    ["gather", 0],
    ["analyse", 1],
    ["write", 2],
  ]);
});

test("an unestimated task is counted as unestimated, not as zero", () => {
  // A total over a plan that is half unestimated is a smaller number wearing a confident face.
  const rolled = rollUp([
    task("a", { estimate: { hours: 3, tokens: 1000 } }),
    task("b"),
    task("c", { state: "done" }),
  ]);
  assert.equal(rolled.total, 3);
  assert.equal(rolled.estimated, 1);
  assert.equal(rolled.hours, 3);
  assert.equal(rolled.byState.done, 1);
  assert.equal(rolled.byState.planned, 2);
});

/* ----------------------------------------------------------------------------------- the timeline */

const milestone = (id, over = {}) => ({
  milestoneID: id,
  name: id,
  dueISO: null,
  state: "open",
  note: null,
  ...over,
});

test("a missed milestone stays missed", () => {
  // A timeline that quietly re-baselines is a timeline that has never been late.
  const timeline = buildTimeline([milestone("m", { dueISO: "2026-09-01" })], [], AT);
  assert.equal(timeline.dated.length, 1);
  assert.equal(timeline.dated[0].overdueDays, 6);
});

test("an undated milestone is shown rather than hidden until somebody dates it", () => {
  // Hiding it is how a commitment goes missing.
  const timeline = buildTimeline([milestone("m")], [], AT);
  assert.equal(timeline.undated.length, 1);
  assert.equal(timeline.dated.length, 0);
});

test("a milestone marked met whose tasks are not done shows the disagreement", () => {
  const timeline = buildTimeline(
    [milestone("m", { state: "met", dueISO: "2026-10-01" })],
    [task("a", { milestoneID: "m" }), task("b", { milestoneID: "m", state: "done" })],
    AT,
  );
  // Shown rather than resolved: the panel is not entitled to overrule either the person or the tasks.
  assert.match(timeline.dated[0].disagreement, /1 of 2 tasks still open/);
  assert.equal(timeline.dated[0].overdueDays, null, "a met milestone is not overdue");
});

test("today is always inside the axis, even when every date has passed", () => {
  const timeline = buildTimeline([milestone("m", { dueISO: "2020-01-01" })], [], AT);
  const now = Date.parse(AT);
  assert.ok(timeline.fromMs < now && timeline.toMs > now);
});

/* -------------------------------------------------------------------------------- what was spent */

const event = (type, subject, payload) => ({
  schema_version: "1.0.0",
  event_id: `${type}-${subject}-${JSON.stringify(payload)}`,
  stream_id: subject,
  sequence: 1,
  event_type: type,
  subject_id: subject,
  subject_revision: 1,
  occurred_at: AT,
  payload,
  artifacts: [],
  causation_id: null,
  correlation_id: null,
  extensions: {},
});

test("tokens and cost are read from what the daemon actually reported", () => {
  /*
   * Nothing here can price a task that has not run. But a run that *has* happened reports both:
   * `usage` carries token counts and `model_selected` carries the daemon's own estimated cost. The
   * asymmetry is the honest one — an estimate nobody can make is not made, and a measurement somebody
   * published is not thrown away.
   */
  const spend = spendByRun([
    event("usage", "run-1", { usage: { inputTokens: 3563, outputTokens: 1 } }),
    event("usage", "run-1", { usage: { inputTokens: 100, outputTokens: 20 } }),
    event("model_selected", "run-1", { model: "base3.6:27b", provider: "onsite", estimated_cost: 0 }),
  ]);
  const row = spend.get("run-1");
  assert.equal(row.inputTokens, 3663);
  assert.equal(row.outputTokens, 21);
  // A zero the daemon stated is a real measurement of a free local model.
  assert.equal(row.cost, 0);
  assert.deepEqual(row.models, ["base3.6:27b"]);
});

test("a run nobody costed reports no cost rather than zero", () => {
  const spend = spendByRun([event("usage", "run-2", { usage: { inputTokens: 5 } })]);
  assert.equal(spend.get("run-2").cost, null);
});

/* ------------------------------------------------------------------------------- draft correlation */

test("a marker is put in the objective because nothing else correlates", () => {
  /*
   * `CommandReceipt` carries no problem id, and a running daemon sends `causation_id: null` on every
   * event — the contract has the field and nothing fills it. The marker is the only exact route from
   * a request to the run it produced.
   */
  const marker = newMarker();
  assert.match(marker, /^\[ask:[0-9a-f]{6}\]$/);
  assert.equal(markerIn(`do a thing\n\n${marker}`), marker);
  assert.equal(markerIn("no marker here"), null);
});

test("the request carries the project as context and ends with the marker", () => {
  const project = emptyProject("P", AT);
  project.spec.objective = authoredBy("Estimate the volume.", { kind: "person", id: "you" }, AT);
  project.inputs = [input({ name: "dem", format: "GeoTIFF" })];
  const marker = "[ask:abc123]";
  const request = draftRequest("criteria", "Write acceptance criteria.", project, marker);
  assert.match(request, /Estimate the volume/);
  assert.match(request, /dem \(GeoTIFF\)/);
  // Last, so it is the least likely thing a model treats as part of the question.
  assert.ok(request.trimEnd().endsWith(marker));
});

test("an answer is found by its marker, through the events a daemon really sends", () => {
  const marker = "[ask:abc123]";
  const answers = correlate([
    event("problem.submitted", "run-9", { objective: `Draft this. ${marker}`, problem_id: "problem-9" }),
    event("model_selected", "run-9", { model: "base3.6:27b" }),
    event("assistant_text", "run-9", { text: "First part. " }),
    event("assistant_text", "run-9", { text: "Second part." }),
    event("run.finished", "run-9", { status: "succeeded", terminal: "done" }),
    event("assistant_text", "run-other", { text: "not mine" }),
  ]);
  const answer = answers.get(marker);
  assert.equal(answer.problemID, "problem-9");
  assert.equal(answer.runID, "run-9");
  // Joined rather than replaced: a run answers in pieces, and keeping the last loses the rest.
  assert.equal(answer.text, "First part. Second part.");
  assert.equal(answer.model, "base3.6:27b");
  assert.equal(answer.finished, "ok");
});

test("a draft moves from asking to ready, and never back from accepted", () => {
  const marker = "[ask:abc123]";
  const draft = newDraft("objective", "req", marker, AT);
  assert.equal(draft.state, "asking");

  const running = advanceDraft(draft, correlate([
    event("problem.submitted", "run-1", { objective: marker, problem_id: "p1" }),
  ]));
  assert.equal(running.state, "running");
  assert.equal(running.problemID, "p1");

  const answers = correlate([
    event("problem.submitted", "run-1", { objective: marker, problem_id: "p1" }),
    event("assistant_text", "run-1", { text: `the draft ${marker}` }),
    event("run.finished", "run-1", { status: "succeeded", terminal: "done" }),
  ]);
  const ready = advanceDraft(running, answers);
  assert.equal(ready.state, "ready");
  // The marker is taken back out, or it would be written into the spec and submitted again.
  assert.equal(ready.text, "the draft");

  // A draft somebody has decided about is finished; a later event must not resurrect it.
  const decided = { ...ready, state: "accepted" };
  assert.equal(advanceDraft(decided, answers).state, "accepted");
});

test("a run that finished saying nothing is a failure, not an empty draft", () => {
  const marker = "[ask:abc123]";
  const draft = newDraft("objective", "req", marker, AT);
  const answers = correlate([
    event("problem.submitted", "run-1", { objective: marker, problem_id: "p1" }),
    event("run.finished", "run-1", { status: "failed", terminal: "error" }),
  ]);
  const after = advanceDraft(draft, answers);
  assert.equal(after.state, "failed");
  assert.match(after.failure, /ended in error/);

  // Where the runtime says why, that sentence is what reaches the card — it is the actionable half.
  const explained = advanceDraft(draft, correlate([
    event("problem.submitted", "run-2", { objective: marker, problem_id: "p2" }),
    event("run.finished", "run-2", { status: "failed", terminal: "error", message: "EXTERNAL_API_KEY is unset or empty." }),
  ]));
  assert.equal(explained.failure, "EXTERNAL_API_KEY is unset or empty.");
});

test("a submission stays uncorrelated rather than reading as failed", () => {
  // The receipt carries no problem id, so a submission is uncorrelated until an event names one. That
  // is not a submission that failed and must not render as one.
  const submission = { problemID: null, runID: null, submittedAt: AT, marker: "[ask:aa9911]", objective: "o" };
  assert.equal(advanceSubmission(submission, new Map()).problemID, null);
  const answers = correlate([
    event("problem.submitted", "run-3", { objective: "o [ask:aa9911]", problem_id: "problem-3" }),
  ]);
  const after = advanceSubmission(submission, answers);
  assert.equal(after.problemID, "problem-3");
  assert.equal(after.runID, "run-3");
});

test("how long a draft has waited is said, because a run takes as long as a run", () => {
  // A spinner with no elapsed time beside it is indistinguishable from a request that was dropped.
  const draft = newDraft("objective", "req", "[ask:abc123]", "2026-09-07T10:00:00.000Z");
  assert.equal(waitedFor(draft, "2026-09-07T10:00:42.000Z"), "42s");
  assert.equal(waitedFor(draft, "2026-09-07T10:04:05.000Z"), "4m 5s");
  assert.equal(stripMarker("text [ask:abc123]", "[ask:abc123]"), "text");
});

/* ------------------------------------------------------------------------------------- the sketch */

test("the sketch space is square, so a drawing means the same in any shaped pane", () => {
  /*
   * Letterboxed rather than stretched. "1000 on the long edge" would make the coordinate system
   * depend on the pane's aspect, so a sketch drawn in a wide panel would describe a different layout
   * when the panel is narrow.
   */
  const wide = viewportFor(800, 400);
  assert.equal(wide.size, 400);
  assert.equal(wide.x, 200);
  const tall = viewportFor(400, 800);
  assert.equal(tall.size, 400);
  assert.equal(tall.y, 200);
  const at = toSpace(wide, 200, 0);
  assert.equal(Math.round(at.x), 0);
});

test("a box is snapped, kept above the minimum and kept inside the space", () => {
  const box = normaliseBox({ boxID: "b", x: -50, y: 3, w: 4, h: 2000, label: "", kind: "none", note: null });
  assert.equal(box.x, 0);
  assert.ok(box.w >= 40 && box.h <= 1000);
  assert.equal(box.y % 10, 0, "snapped to the grid");
  assert.equal(box.y + box.h <= 1000, true);
});

test("a short drag is a click that missed, not a region nobody can grab", () => {
  assert.equal(isDrawn({ x: 0, y: 0 }, { x: 4, y: 4 }), false);
  assert.equal(isDrawn({ x: 0, y: 0 }, { x: 200, y: 120 }), true);
  const drawn = boxFromDrag({ x: 300, y: 200 }, { x: 100, y: 50 }, "b");
  assert.equal(drawn.x, 100, "a rectangle from two corners, however they were dragged");
  assert.equal(drawn.y, 50);
});

test("the last box drawn is the one under the cursor, and its corner resizes", () => {
  const boxes = [
    normaliseBox({ boxID: "under", x: 0, y: 0, w: 400, h: 400, label: "", kind: "none", note: null }),
    normaliseBox({ boxID: "over", x: 100, y: 100, w: 200, h: 200, label: "", kind: "none", note: null }),
  ];
  assert.equal(grabAt(boxes, { x: 150, y: 150 }).box.boxID, "over");
  assert.equal(grabAt(boxes, { x: 150, y: 150 }).grab, "move");
  assert.equal(grabAt(boxes, { x: 295, y: 295 }).grab, "resize");
  assert.equal(grabAt(boxes, { x: 900, y: 900 }), null);
});

test("the keyboard does what the pointer does", () => {
  // A canvas that can only be used with a pointer is a section of the specification some people
  // cannot write.
  const box = normaliseBox({ boxID: "b", x: 100, y: 100, w: 200, h: 200, label: "", kind: "none", note: null });
  assert.equal(nudge(box, "ArrowRight", false).x, 110);
  assert.equal(nudge(box, "ArrowDown", true).h, 210);
  assert.equal(nudge(box, "Enter", false), null);
  assert.equal(moveBox(box, 10, 0).x, 110);
  assert.equal(resizeBox(box, 0, 10).h, 210);
});


test("project inputs keep signature-only, legacy and missing dependency states apart", () => {
  const legacy = { ...modalities[0], formatSupport: undefined };
  assert.equal(matchInput(input({ format: ".segy" }), [legacy]).readiness, "unverified");
  const metadata = { ...modalities[0], formatSupport: [{ format: ".segy", variant: null, levels: ["recognized", "metadata_only"], available: true, limitation: "Headers only; no trace samples decoded" }] };
  const partial = matchInput(input({ format: ".segy" }), [metadata]);
  assert.equal(partial.readiness, "partial"); assert.match(partial.detail, /Headers only/);
  assert.equal(matchInput(input({ format: ".mp4" }), modalities).readiness, "unreadable");
  const summary = inputSummary([partial, matchInput(input({ format: ".segy" }), [legacy])]);
  assert.match(summary, /0 of 2 have advertised decoding support/);
  assert.match(summary, /1 have partial/); assert.match(summary, /1 have no stated format-level/);
});

test("one supported format variant never establishes decoding for its unsupported sibling", () => {
  const variants = { ...modalities[0], formats: [".las"], formatSupport: [
    { format: ".las", variant: "LAS 2 unwrapped", levels: ["decoded"], available: true, limitation: null },
    { format: ".las", variant: "LAS 3", levels: ["recognized"], available: false, limitation: "Not decoded" },
  ] };
  const match = matchInput(input({ format: ".las" }), [variants]);
  assert.equal(match.readiness, "partial"); assert.match(match.detail, /LAS 3.*Not decoded/);
  assert.match(match.detail, /Actual file decoding is not established/);
});


test("unknown availability for an otherwise described format stays unverified", () => {
  const row = { ...modalities[0], formatSupport: [{ format: ".segy", variant: null, levels: ["decoded"], available: null, limitation: null }] };
  const match = matchInput(input({ format: ".segy" }), [row]);
  assert.equal(match.readiness, "unverified"); assert.match(match.detail, /availability unstated/);
});
