import assert from "node:assert/strict";
import test from "node:test";

import { nothingHasRun } from "../dist/src/workbench-models.js";
import {
  approvalChoices,
  approvalReason,
  exportInteractions,
  projectInteraction,
  standingTool,
} from "../dist/src/interaction-model.js";

test("interaction projection is stable, bounded, and transcript-free", () => {
  const projected = projectInteraction({
    schema_version: "1.0.0",
    event_id: "event-1",
    stream_id: "run-1",
    sequence: 1,
    event_type: "answer.updated",
    subject_id: "problem-1",
    subject_revision: 1,
    occurred_at: "2030-01-01T08:00:00.000Z",
    payload: { summary: `answer\u0000${"x".repeat(5_000)}`, provider_transcript: "private" },
    artifacts: [],
    causation_id: null,
    correlation_id: null,
    extensions: {},
  });
  assert.equal(projected.summary.length, 4_000);
  assert.equal(projected.summary.includes("\u0000"), false);
  assert.equal(JSON.stringify(projected).includes("private"), false);
  const exported = exportInteractions([projected]);
  assert.match(exported, /"eventID":"event-1"/);
  assert.equal(exported.includes("provider_transcript"), false);
  assert.throws(() => exportInteractions([projected], { maxCharacters: 4 }), RangeError);
});

test("a verdict is worded as the person's only when the app says it was pressed in it", () => {
  const said = (payload) => projectInteraction({
    schema_version: "1.0.0", event_id: "event-verdict", stream_id: "daemon", sequence: 1,
    event_type: "feedback.verdict", subject_id: "run-1", subject_revision: 1, occurred_at: "2030-01-01T08:00:00.000Z",
    payload: { run_id: "run-1", ...payload }, artifacts: [], causation_id: null, correlation_id: null, extensions: {},
  }).summary;
  assert.equal(said({ delivered: true, origin: "reply_row" }), "You said this answered.");
  assert.equal(said({ delivered: false, origin: null, note: "wrong port" }),
    "A verdict recorded through the API, not in the app, said this did not answer. — wrong port");
  // An event from before the daemon recorded origins keeps the wording it always had.
  assert.equal(said({ delivered: false }), "You said this did not answer.");
});

test("a store that could not be read is said as what it meant for the answer", () => {
  const projected = projectInteraction({
    schema_version: "1.0.0", event_id: "event-recall", stream_id: "daemon", sequence: 1,
    event_type: "recall_failed", subject_id: "run-1", subject_revision: 1, occurred_at: "2030-01-01T08:00:00.000Z",
    payload: { summary: "the knowledge store's history could not be read" }, artifacts: [], causation_id: null, correlation_id: null, extensions: {},
  });
  assert.equal(projected.summary,
    "Your knowledge could not be read for this answer, so it was answered without it: the knowledge store's history could not be read");
});

test("a model reply becomes a message, not its own event type", () => {
  // assistant_text carries the answer in text, without a separate summary.
  const projected = projectInteraction({
    schema_version: "1.0.0",
    event_id: "event-2",
    stream_id: "run-1",
    sequence: 2,
    event_type: "assistant_text",
    subject_id: "problem-1",
    subject_revision: 1,
    occurred_at: "2030-01-01T08:00:00.000Z",
    payload: { text: "The synthetic gauge reads 12 mm.", type: "assistant_text" },
    artifacts: [],
    causation_id: null,
    correlation_id: null,
    extensions: {},
  });

  assert.equal(projected.summary, "The synthetic gauge reads 12 mm.");
  // The specific failure worth pinning: falling back to the type name is what made it invisible.
  assert.notEqual(projected.summary, "assistant_text");
});

test("an explicit summary still outranks the raw text", () => {
  const projected = projectInteraction({
    schema_version: "1.0.0",
    event_id: "event-3",
    stream_id: "run-1",
    sequence: 3,
    event_type: "assistant_text",
    subject_id: "problem-1",
    subject_revision: 1,
    occurred_at: "2030-01-01T08:00:00.000Z",
    payload: { summary: "short form", text: "the very long raw form" },
    artifacts: [],
    causation_id: null,
    correlation_id: null,
    extensions: {},
  });

  assert.equal(projected.summary, "short form");
});

test("approval reasons suppress identical commands even when wrapped", () => {
  const command = "find synthetic/survey -type f -name '*.csv' | sort | head -n 10";
  assert.equal(approvalReason(command, command), null);
  assert.equal(approvalReason(command, `  ${command}\n`), null, "wrapping is not a difference in meaning");
  assert.equal(approvalReason(command, "   "), null, "an empty reason is not a reason");
});

test("a reason that says something new is kept", () => {
  assert.equal(
    approvalReason("rm -rf build", "This clears the previous build so the next one is not incremental."),
    "This clears the previous build so the next one is not incremental.",
  );
});

// Found by clicking one: a card reading "already lapsed" still offered Deny, Narrow and Approve once.
// The daemon returns "denied" whichever is pressed and records that nothing was authorised — so the
// app's honest answer contradicted the button a second after it was pressed.
test("an approval whose window has closed offers only a way to get rid of it", () => {
  const now = Date.UTC(2030, 0, 1, 12, 0, 0);
  const lapsed = approvalChoices(new Date(now - 60_000).toISOString(), now);
  assert.deepEqual(lapsed.map((c) => c.label), ["Dismiss"]);
  assert.equal(lapsed[0].state, "denied", "nothing can be authorised, so the only outcome is a denial");

  const live = approvalChoices(new Date(now + 60_000).toISOString(), now);
  assert.deepEqual(live.map((c) => c.label), ["Deny", "Narrow", "Approve once"]);
  assert.equal(live.filter((c) => c.kind === "primary").length, 1);
});

test("an approval expiring this instant is not still offered as approvable", () => {
  const now = Date.UTC(2030, 0, 1, 12, 0, 0);
  assert.deepEqual(approvalChoices(new Date(now).toISOString(), now).map((c) => c.label), ["Dismiss"]);
});

// Refusing a live approval because of a malformed timestamp is the more expensive mistake: somebody
// waiting on a decision would have no way to give it.
test("an unreadable expiry leaves the approval answerable", () => {
  assert.deepEqual(approvalChoices("not a date", Date.now()).map((c) => c.label), ["Deny", "Narrow", "Approve once"]);
});

/*
 * A daemon that has done nothing still publishes a whole document — a placeholder Problem, a
 * one-node Program, an idle execution, and a Result whose status is `insufficient`. Rendered
 * literally that is a first-run experience opening on a failure verdict, above a plan describing the
 * shape of nothing and a node marked "Unchecked". Nothing has fallen short; nothing has been asked.
 */
test("a daemon that has done nothing is not reported as having fallen short", () => {
  assert.equal(
    nothingHasRun({ problem: { problem_id: "problem-none" }, execution: { run_id: "run-none" } }),
    true,
  );
  assert.equal(nothingHasRun({}), true, "an older document with neither field is also nothing");
});

// An idle execution on its own is also what a submitted problem looks like in the instant before it
// starts, so this is recognised by the ids the daemon uses to say so rather than guessed from
// emptiness.
test("a submitted problem or an assigned run ID counts as activity", () => {
  assert.equal(
    nothingHasRun({ problem: { problem_id: "problem-abc" }, execution: { run_id: "run-none" } }),
    false,
    "a problem submitted a moment ago has no run id yet",
  );
  assert.equal(
    nothingHasRun({ problem: { problem_id: "problem-abc" }, execution: { run_id: "run-xyz" } }),
    false,
  );
  assert.equal(
    nothingHasRun({ problem: { problem_id: "problem-none" }, execution: { run_id: "run-xyz" } }),
    false,
    "a run without a problem is odd, and still a run",
  );
});

/*
 * `approval_decided` carries the proposed action under `summary` and the answer under `granted`. The
 * generic path reads the first and drops the second, so a denied command appeared in the transcript as
 * a bare command with no verb — indistinguishable from one that ran. Which way it went is the entire
 * content of the event.
 */
test("a decision says which way it went, not just what was proposed", () => {
  const at = "2030-01-01T08:00:00.000Z";
  const envelope = (granted) => ({
    schema_version: "1.0.0",
    event_id: `e-${granted}`,
    stream_id: "daemon",
    sequence: 1,
    event_type: "approval_decided",
    subject_id: "run-1",
    subject_revision: 1,
    occurred_at: at,
    payload: { type: "approval_decided", tool: "bash", summary: "rm -rf build", granted },
    artifacts: [],
  });
  assert.equal(projectInteraction(envelope(false)).summary, "Denied: rm -rf build");
  assert.equal(projectInteraction(envelope(true)).summary, "Allowed: rm -rf build");
});

// Anything else keeps the summary it had; this is one event type, not a new rule for all of them.
test("other events are untouched by the decision wording", () => {
  const entry = projectInteraction({
    schema_version: "1.0.0",
    event_id: "e2", stream_id: "daemon", sequence: 2, event_type: "assistant_text",
    subject_id: "run-1", subject_revision: 1, occurred_at: "2030-01-01T08:00:00.000Z",
    payload: { type: "assistant_text", text: "the answer" }, artifacts: [],
  });
  assert.equal(entry.summary, "the answer");
});

// Routing events carry structured fields even when the daemon omits a summary.
const routed = (payload) =>
  projectInteraction({
    schema_version: "1.0.0",
    event_id: "e",
    stream_id: "run-1",
    sequence: 1,
    event_type: "model_selected",
    subject_id: "run-1",
    subject_revision: 1,
    occurred_at: "2030-01-01T08:00:00.000Z",
    payload,
    artifacts: [],
  }).summary;

test("the model that answered is named, with the reason it was chosen", () => {
  const line = routed({
    provider: "onsite",
    model: "sample-model:small",
    because: "runs here at no cost for this sample",
    estimated_cost: 0,
  });
  assert.match(line, /Using sample-model:small/);
  assert.match(line, /runs here at no cost/);
  assert.notEqual(line, "model_selected", "it must not fall through to its own event type");
});

test("a free model is free, not rounded down to nothing", () => {
  // "about $0.00" beside a model that runs on this machine reads as a rounded-down charge.
  assert.doesNotMatch(routed({ model: "sample-model:small", because: "runs here", estimated_cost: 0 }), /\$/);
});

test("a billed model says what it is expected to cost", () => {
  // A request costing a tenth of a cent is the ordinary case, and "$0.00" says nothing about whether
  // it was a tenth or a hundredth.
  const line = routed({ provider: "external", model: "standard-chat", because: "cheapest that qualifies", estimated_cost: 0.0042 });
  assert.match(line, /about \$0\.0042/);
  assert.match(line, /cheapest that qualifies/);
});

test("a decision with no reason still names the model", () => {
  // An older daemon may not say why. Naming what answered is the more important half.
  const line = routed({ model: "sample-model:large" });
  assert.match(line, /Using sample-model:large\./);
  assert.doesNotMatch(line, /—/);
});

/*
 * An approval request never reached the transcript.
 *
 * `approval.requested` carries the command under `action` and why it is wanted under `reason`, and
 * none of the four fields the generic path reads -- so it fell through to its own event type and was
 * dropped by worthShowing. The transcript showed a decision, "Denied: find ...", with no record of
 * anybody having been asked. The request is the half a person is answering.
 */
const asked = (payload) =>
  projectInteraction({
    schema_version: "1.0.0",
    event_id: "e",
    stream_id: "run-1",
    sequence: 1,
    event_type: "approval.requested",
    subject_id: "approval-1",
    subject_revision: 1,
    occurred_at: "2030-01-01T08:00:00.000Z",
    payload,
    artifacts: [],
  }).summary;

test("a request to run something says what it would run", () => {
  const line = asked({ action: "find . -name '*.ts' | wc -l", reason: "to count the files" });
  assert.match(line, /Asked to run: find \. -name '\*\.ts' \| wc -l/);
  assert.match(line, /to count the files/);
  assert.notEqual(line, "approval.requested", "it must not fall through to its own event type");
});

test("a request with no reason still says what it would run", () => {
  const line = asked({ action: "rm -rf build" });
  assert.equal(line, "Asked to run: rm -rf build");
  assert.doesNotMatch(line, /—/);
});

test("a decision still reads as a decision, not as a request", () => {
  // approval_decided carries `summary` and `granted`, and that branch comes first.
  const line = projectInteraction({
    schema_version: "1.0.0", event_id: "e", stream_id: "run-1", sequence: 2,
    event_type: "approval_decided", subject_id: "run-1", subject_revision: 1,
    occurred_at: "2030-01-01T08:00:00.000Z",
    payload: { summary: "rm -rf build", granted: false }, artifacts: [],
  }).summary;
  assert.match(line, /^Denied: rm -rf build/);
});

test("an expired approval leaves a single session notice", () => {
  const project = (event_type, payload, subject_id = "run-1") => projectInteraction({
    schema_version: "1.0.0", event_id: "e", stream_id: "run-1", sequence: 3, event_type, subject_id,
    subject_revision: 1, occurred_at: "2030-01-01T08:00:00.000Z", payload, artifacts: [],
  }).summary;
  // The gateway's record carries the action; it is nothing to report, because the session says it.
  assert.equal(project("approval_expired", { action: "Inspect sample table", approval_id: "approval-1", reason: "run_ended", summary: "The run ended before approval; nothing was authorised." }), "approval_expired");
  assert.equal(project("approval_unanswered", { summary: "Inspect sample table", reason: "run_ended", tool: "inspect_table" }), "Run ended before approval: Inspect sample table");
  // A card left from an earlier life of the daemon has no session behind it, and its record is the only line.
  assert.equal(project("approval_expired", { approval_id: "approval-1", summary: "The run it was asked for ended; nothing was authorised." }, "approval-1"), "The run it was asked for ended; nothing was authorised.");
  // A standing grant's gateway record is not a request either; the session's "Allowed" line says it.
  assert.doesNotMatch(project("approval.decided", { state: "approved", action: "Inspect sample table", reason: "code", under_standing_grant: "inspect_table" }, "run-1"), /Asked to run/);
});

test("a reason that only repeats the command is not printed twice", () => {
  const command = "find synthetic/records -type f -name '*.csv' | wc -l";
  assert.equal(asked({ action: command, reason: command }), `Asked to run: ${command}`);
  assert.equal(asked({ action: command, reason: command.slice(0, 20) }), `Asked to run: ${command}`);
  // A reason that says something else is still worth the room.
  assert.match(asked({ action: command, reason: "to answer the question" }), / — to answer the question$/);
});

/*
 * A decomposed run showed each delegate's answer with nothing saying who had been asked or what for.
 *
 * `delegation_start` is in the conversational allow-list and carries `task`, `persona`, `model` and
 * `modelClass` -- none of the four fields the generic path reads. So it fell through to its own event
 * type and was dropped. On the app's headline feature, the transcript omitted half of it.
 */
const started = (payload) =>
  projectInteraction({
    schema_version: "1.0.0", event_id: "e", stream_id: "run-1", sequence: 1,
    event_type: "delegation_start", subject_id: "run-1", subject_revision: 1,
    occurred_at: "2030-01-01T08:00:00.000Z", payload, artifacts: [],
  }).summary;

test("handing work to a delegate says who, on what, and to do what", () => {
  const line = started({ persona: "runner", model: "sample-model:small", task: "count the sample files", taskId: "a" });
  assert.match(line, /Handed to runner on sample-model:small: count the sample files/);
  assert.notEqual(line, "delegation_start");
});

test("a delegation with no model named still says who and what", () => {
  // An older daemon, or a dispatch that had not settled, still leaves the useful half.
  assert.equal(started({ persona: "runner", task: "count things" }), "Handed to runner: count things");
  assert.match(started({ task: "count things" }), /Handed to a delegate: count things/);
});

test("an event with no task is not turned into a handover", () => {
  // The end of a delegation carries `text`, not `task`, and must go on reading as the answer it is.
  const ended = projectInteraction({
    schema_version: "1.0.0", event_id: "e", stream_id: "run-1", sequence: 2,
    event_type: "delegation_end", subject_id: "run-1", subject_revision: 1,
    occurred_at: "2030-01-01T08:00:00.000Z",
    payload: { persona: "runner", text: "There are 15.", steps: 3 }, artifacts: [],
  }).summary;
  assert.equal(ended, "There are 15.");
});

/*
 * A piece that failed or never ran was missing from the conversation: a skipped piece's event was not
 * allowed in, and a failed one arrived as whatever text its delegate left, or as nothing. The daemon
 * writes each a line naming the piece and the reason, and that line is what is shown.
 */
const pieceEvent = (event_type, payload) =>
  projectInteraction({
    schema_version: "1.0.0", event_id: "e", stream_id: "run-1", sequence: 3,
    event_type, subject_id: "run-1", subject_revision: 1,
    occurred_at: "2030-01-01T08:00:00.000Z", payload, artifacts: [],
  });

test("a failed piece is the daemon's line with its reason, never its delegate's half answer", () => {
  const failed = pieceEvent("delegation_end", {
    taskId: "t1", persona: "modeling", isError: true, error: "Model returned an empty response.",
    summary: '"t1" (modeling) failed: Model returned an empty response.', text: "I started to fit",
  });
  assert.equal(failed.summary, '"t1" (modeling) failed: Model returned an empty response.');
  assert.equal(failed.status, "failed");
});

test("a skipped piece is the daemon's line saying what it needed", () => {
  const skipped = pieceEvent("delegation_skipped", {
    taskId: "use", persona: "runner", blockedBy: ["look"],
    summary: '"use" (runner) was not run: it needed "look", which did not succeed.',
  });
  assert.equal(skipped.summary, '"use" (runner) was not run: it needed "look", which did not succeed.');
  assert.equal(skipped.status, "skipped");
});

test("a reader whose numbers are not in what it read is the daemon's line, and one whose are is traffic", () => {
  const unfounded = pieceEvent("delegation_grounded", {
    taskId: "read", persona: "reader", ok: false, quotes: { found: 0, missing: [] }, numbers: { found: 1, missing: ["0.24"] },
    summary: '"read" (reader) said 0.24, which appear in nothing it read.',
  });
  assert.equal(unfounded.summary, '"read" (reader) said 0.24, which appear in nothing it read.');
  assert.equal(unfounded.status, "unfounded");
  const grounded = pieceEvent("delegation_grounded", {
    taskId: "read", persona: "reader", ok: true, quotes: { found: 1, missing: [] }, numbers: { found: 2, missing: [] },
    summary: '"read" (reader) what it quoted and every number it gave are in what it read.',
  });
  assert.equal(grounded.status, null, "nothing for the reader of the chat to weigh");
});

test("an older daemon's piece events, which carry no line, read as they always did", () => {
  const failed = pieceEvent("delegation_end", { taskId: "t1", persona: "modeling", isError: true, text: "partial" });
  assert.equal(failed.summary, "partial");
  assert.equal(failed.status, null);
  const skipped = pieceEvent("delegation_skipped", { taskId: "use", persona: "runner", blockedBy: ["look"] });
  assert.equal(skipped.summary, "delegation_skipped", "nothing to say, which the conversation drops");
  assert.equal(skipped.status, null);
});

test("a dependent piece's handover says its own task, not its predecessors' output", () => {
  /*
   * `delegation_start` carries the composed prompt, so a dependent piece's task was four thousand
   * characters of upstream output with the real instruction at the end -- which reads as the delegate
   * having been asked to do whatever the previous one produced. The composer writes "=== your task ==="
   * before a piece's own task, so this reads a boundary that was put there on purpose.
   */
  const composed = [
    "Results from the earlier subtasks this one depends on:",
    "",
    "--- count-agent (runner) ---",
    "There are 15 files.",
    "",
    "=== your task ===",
    "Report which directory has more files.",
  ].join("\n");
  const line = started({ persona: "runner", model: "m", task: composed });
  assert.match(line, /Handed to runner on m: Report which directory has more files\./);
  assert.doesNotMatch(line, /There are 15 files/);
  // Said, not silently trimmed: that a delegate was given its predecessors' results is the thing that
  // makes a decomposition a decomposition.
  assert.match(line, /\(with what it depends on\)$/);
});

test("an independent piece's handover is its task, with nothing appended", () => {
  const line = started({ persona: "runner", model: "m", task: "count the sample files" });
  assert.equal(line, "Handed to runner on m: count the sample files");
});

// Synthetic event envelopes exercise the same projection for both ending event types.
const ending = (payload, type = "run.finished") => ({
  schema_version: "1.0.0",
  event_id: `fixture-${type}-${payload.status ?? "route"}`,
  stream_id: "run-survey",
  sequence: 9,
  event_type: type,
  subject_id: "run-survey",
  subject_revision: 2,
  occurred_at: "2030-01-01T08:00:00.000Z",
  payload,
  artifacts: [],
  causation_id: null,
  correlation_id: null,
  extensions: {},
});

test("run outcomes preserve the reason given by the runtime", () => {
  const outcomes = [
    ["run.finished", "failed", "error", "The sample table lacks a depth column."],
    ["run.stopped", "cancelled", "aborted", "The operator stopped the sample import."],
    ["run.finished", "insufficient", "empty", "The sample did not contain any readings."],
  ];
  for (const [type, status, terminal, message] of outcomes) {
    assert.equal(projectInteraction(ending({ status, terminal, message }, type)).summary, message);
  }
});

test("failures without a message use the status-specific explanation", () => {
  assert.equal(
    projectInteraction(ending({ status: "failed", terminal: "error" })).summary,
    "The run stopped without finishing, and did not say why.",
  );
  assert.equal(
    projectInteraction(ending({ status: "unsupported", terminal: "done" })).summary,
    "Every piece of this failed.",
  );
});

test("successful and unknown statuses fall back to the event type", () => {
  const fine = projectInteraction(ending({ status: "satisfied", terminal: "done" }));
  assert.equal(fine.summary, "run.finished", "nothing to report must look like nothing to report");
  // A status nobody has taught this must not be announced under a word invented here.
  assert.equal(projectInteraction(ending({ status: "flimflam", terminal: "?" })).summary, "run.finished");
});

test("a declined route identifies the preference and explains the fallback", () => {
  const because = "The trial model has one timing sample. Three are required. Using the default route.";
  const declined = projectInteraction(ending({ route: "fast", because }, "routing.declined"));
  assert.match(declined.summary, /^Asked for "fast":/);
  assert.match(declined.summary, /Three are required/);
  assert.match(declined.summary, /Using the default route/);
});

test("a declined route with no explanation falls back to the event type", () => {
  assert.equal(projectInteraction(ending({ route: "fast" }, "routing.declined")).summary, "routing.declined");
});

/*
 * Which requests may be granted standing permission, and which never may.
 *
 * A run that decomposes into four pieces asks four times to write four files, each answered inside
 * three minutes or the piece fails. That is worth an "and the rest of this run" for writes. It is
 * never worth one for a subprocess: that effect's blast radius is the machine rather than the folder,
 * and it is the one to keep being asked about however tedious it gets.
 *
 * Read off the effects the request asks for, not off its wording -- the wording is a sentence for a
 * person and the effects are what would actually be allowed.
 */
test("a write may be granted for the rest of a run", () => {
  assert.equal(standingTool(["pure", "write"]), "write");
  assert.equal(standingTool(["write"]), "write");
});

test("anything that reaches outside the workspace never may, whatever else it asks for", () => {
  assert.equal(standingTool(["external"]), null);
  assert.equal(standingTool(["pure", "write", "external"]), null, "a write beside it does not rescue it");
});

test("a request asking for nothing grantable is offered nothing", () => {
  assert.equal(standingTool([]), null);
  assert.equal(standingTool(["pure"]), null);
  assert.equal(standingTool(["read"]), null);
});


test("model selection does not claim completion or turn historical routing checks into current-answer validation",()=>{
 const line=routed({model:"selected-local",because:"runs here at no cost; passed 75% of 20 checks",estimated_cost:0});
 assert.match(line,/^Using selected-local/);assert.doesNotMatch(line,/Answered by/);
 assert.match(line,/75% of 20 checks/);assert.match(line,/Historical routing checks/);
 assert.match(line,/dataset and evaluation split are not reported/);
 assert.match(line,/not a verification of the current answer/);
});

test("routing reasons keep existing terminal punctuation without a second period", () => {
  assert.equal(routed({ model: "fixture", because: "Selected connection revision 1." }), "Using fixture — Selected connection revision 1.");
  assert.equal(routed({ model: "fixture", because: "Selected connection revision 1" }), "Using fixture — Selected connection revision 1.");
});


test("a long submitted question preserves the final instruction and distinguishes unanswered approval", () => {
  const base = { event_id: "long", event_type: "problem.submitted", payload: {}, artifacts: [] };
  const question = "Research context. ".repeat(400) + "FINAL CONSTRAINT: compare only frozen evidence.";
  assert.equal(projectInteraction({ ...base, payload: { objective: question } }).summary, question);
  assert.match(projectInteraction({ ...base, event_type: "approval_unanswered", payload: { summary: "compute", reason: "expired" } }).summary, /^Expired without a decision: compute$/);
});

/*
 * The daemon asks again for two different reasons — a reply that declined the objective, and one that
 * was a tool call written as text — and the transcript's one-line explanation must say which. The kind
 * rides on the entry; the daemon's summary text is not parsed for it.
 */
test("a corrected reply's kind is carried on the entry, and only when the daemon says it was no answer", () => {
  const corrected = (payload) => projectInteraction({
    schema_version: "1.0.0", event_id: "event-9", stream_id: "run-1", sequence: 9, event_type: "reply.corrected",
    subject_id: "run-1", subject_revision: 1, occurred_at: "2030-01-01T08:00:00.000Z", payload, artifacts: [],
    causation_id: null, correlation_id: null, extensions: {},
  });
  assert.equal(corrected({ kind: "not_an_answer", summary: "The first reply was a tool call written as text." }).correctionKind, "not_an_answer");
  assert.equal(corrected({ kind: "incomplete_plan", summary: "The first plan skipped stages." }).correctionKind, "incomplete_plan");
  assert.equal(corrected({ kind: "echoed_note", summary: "The first reply was a note from a stored passage." }).correctionKind, "echoed_note");
  assert.equal(corrected({ kind: "declined", summary: "The first reply declined the objective." }).correctionKind, undefined);
  assert.equal(corrected({ summary: "An older daemon says nothing about why." }).correctionKind, undefined);
  const figures = corrected({ kind: "unfound_figures", figures: ["≈11,500 m/s", 7, "3.3 m/s"], summary: "Figures nothing held." });
  assert.equal(figures.correctionKind, "unfound_figures");
  assert.deepEqual(figures.correctionFigures, ["≈11,500 m/s", "3.3 m/s"], "only what is text");
});

test("a message keeps the files it carried, and a proposed reader keeps what it proposes", async () => {
  const { projectInteraction } = await import("../dist/src/interaction-model.js");
  const envelope = (event_type, payload) => ({ event_id: `e-${event_type}`, stream_id: "s", sequence: 1, subject_id: "run-1", subject_revision: 1,
    occurred_at: "2030-01-01T08:00:00.000Z", event_type, payload, artifacts: [], causation_id: null, correlation_id: null, extensions: {} });
  const sent = projectInteraction(envelope("problem.submitted", { objective: "What is this?", attachments: ["/data/line-01.sgy", "relative/not-kept", 7] }));
  assert.deepEqual(sent.files, ["/data/line-01.sgy"], "absolute paths only");
  const proposed = projectInteraction(envelope("format.proposed", { proposal_id: "format-1", extension: ".cscan", summary: "A reader is ready." }));
  assert.deepEqual(proposed.formatProposal, { id: "format-1", extension: ".cscan" });
  assert.equal(proposed.summary, "A reader is ready.");
});

test("a request carries the approval it asks for, apart from its own event id", () => {
  const entry = projectInteraction({
    schema_version: "1.0.0", event_id: "event-41", stream_id: "run-1", sequence: 7, event_type: "approval.requested",
    subject_id: "run-1", subject_revision: 1, occurred_at: "2030-01-01T08:00:00.000Z",
    payload: { action: "MCP station-lookup/station_lookup {\"station\":\"K-3\"}", approval_id: "approval-7" }, artifacts: [],
  });
  assert.equal(entry.eventID, "event-41");
  assert.equal(entry.approvalId, "approval-7");
});
