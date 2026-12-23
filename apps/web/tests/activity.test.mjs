import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";
import { activityFrom, activitySummary, changeIn, detailOf, firstLine, hasToolActivity, sizeOf } from "../dist/src/activity.js";
import { renderActivity, renderMessengerView } from "../dist/src/messenger-view.js";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}
const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");

const at = "2030-01-01T08:00:00.000Z";
const call = (id, name, input) => ({ eventType: "tool_call", payload: { id, name, input }, occurredAt: at });
const result = (id, name, output, isError) => ({
  eventType: "tool_result",
  payload: { id, name, output, ...(isError ? { isError: true } : {}) },
  occurredAt: at,
});

/*
 * The daemon emits a call and its result as two events because they happen at two times. Pairing them
 * is what turns "tool_call grep" and, later, "tool_result grep" into "grep — 74 lines".
 */
test("a call and its result become one step", () => {
  const [step] = activityFrom([
    call("t1", "grep", { pattern: "\\.ts$", path: "synthetic/source" }),
    result("t1", "grep", "a.ts\nb.ts\nc.ts"),
  ]);
  assert.equal(step.tool, "grep");
  assert.equal(step.detail, "\\.ts$");
  assert.equal(step.outcome, "ok");
  assert.equal(step.output, "a.ts\nb.ts\nc.ts");
});

/*
 * Paired by id, not by position. Tools can be called in parallel, and attributing one tool's output to
 * another is the failure that makes a transcript worse than no transcript.
 */
test("results find their own call even when the calls interleave", () => {
  const steps = activityFrom([
    call("t1", "read", { path: "one.ts" }),
    call("t2", "read", { path: "two.ts" }),
    result("t2", "read", "contents of two"),
    result("t1", "read", "contents of one"),
  ]);
  assert.deepEqual(steps.map((s) => s.detail), ["one.ts", "two.ts"], "shown in the order they were made");
  assert.equal(steps.find((s) => s.detail === "one.ts").output, "contents of one");
  assert.equal(steps.find((s) => s.detail === "two.ts").output, "contents of two");
});

// The thing somebody watching a run actually wants to see: it is doing something, right now.
test("a call with no result yet is running, not finished and not failed", () => {
  const [step] = activityFrom([call("t1", "bash", { command: "npm test" })]);
  assert.equal(step.outcome, "running");
  assert.equal(step.output, "");
});

test("a failed step says so", () => {
  const [step] = activityFrom([call("t1", "bash", { command: "rm x" }), result("t1", "bash", "no such file", true)]);
  assert.equal(step.outcome, "failed");
});

// At a page boundary the call has scrolled out of the window. Dropping the result would leave a gap;
// it is kept as a row that says what came back without pretending to know what was asked.
test("a result whose call is not in the window is still shown", () => {
  const [step] = activityFrom([result("t9", "grep", "found it")]);
  assert.equal(step.tool, "grep");
  assert.equal(step.detail, "");
  assert.equal(step.output, "found it");
});

test("artifact sizes attach to the step that produced them", () => {
  const [step] = activityFrom([
    call("t1", "grep", { pattern: "x" }),
    result("t1", "grep", "lots"),
    { eventType: "tool_artifact", payload: { id: "t1", tool: "grep", bytes: 219368 }, occurredAt: at },
  ]);
  assert.equal(step.bytes, 219368);
});

/*
 * Which argument matters depends on the tool, and guessing wrong is worse than saying nothing: a row
 * reading just "bash" tells a reader less than no row, because it looks like information.
 */
test("the argument that identifies a call is the one shown", () => {
  assert.equal(detailOf("bash", { command: "ls -la", timeout: 30 }), "ls -la");
  assert.equal(detailOf("read", { file_path: "a.ts", offset: 1 }), "a.ts");
  assert.equal(detailOf("web", { url: "https://example.com" }), "https://example.com");
  assert.equal(detailOf("odd", { onlyOne: "the value" }), "the value", "a single short string is the identity");
  assert.equal(detailOf("odd", { alpha: 1, beta: 2 }), "alpha, beta", "named while they fit");
  assert.equal(detailOf("odd", {}), "");
});

test("a long or many-argument call is summarised rather than spilled", () => {
  const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`argument_number_${i}`, i]));
  assert.equal(detailOf("odd", many), "12 arguments");
  assert.equal(detailOf("bash", { command: "x".repeat(400) }).length, 400, "a long command is shown whole and wrapped in CSS");
});

test("the first line of a result is its answer, and the size is said", () => {
  assert.equal(firstLine("\n\n74\nrest of it"), "74");
  assert.equal(firstLine("x".repeat(300)).endsWith("…"), true);
  assert.equal(sizeOf("a\nb\nc"), "3 lines");
  assert.equal(sizeOf("74"), "2 characters");
  assert.equal(sizeOf(""), "0 characters");
});

/*
 * "One of these failed" and "one is still going" are the two things somebody scanning a folded run
 * actually needs, so both are counted.
 */
test("the one-line summary says how much happened and what went wrong", () => {
  const steps = activityFrom([
    call("t1", "read", { path: "a" }),
    result("t1", "read", "ok"),
    call("t2", "bash", { command: "x" }),
    result("t2", "bash", "boom", true),
    call("t3", "grep", { pattern: "y" }),
  ]);
  const said = activitySummary(steps);
  assert.match(said, /3 steps/);
  assert.match(said, /read, bash, grep/);
  assert.match(said, /1 failed/);
  assert.match(said, /1 still running/);
  assert.equal(activitySummary([]), "");
});

/* ------------------------------------------------------------------------------------- rendering */

function render(steps, live = false) {
  const { FakeElement } = installFakeDOM();
  return renderActivity(steps, live);
}

/*
 * Keyed on the step at first, and that folded the block the instant a step finished — so a question
 * that runs for half a minute showed one collapsed line for the other twenty-eight seconds.
 */
test("the working stays open while the run is going and folds once it is answered", () => {
  const done = activityFrom([call("t1", "read", { path: "a" }), result("t1", "read", "ok")]);
  assert.equal(collect(render(done, true), (n) => n.tagName === "details")[0].open, true);
  assert.equal(collect(render(done, false), (n) => n.tagName === "details")[0].open, false);
  const going = activityFrom([call("t1", "read", { path: "a" })]);
  assert.equal(collect(render(going, false), (n) => n.tagName === "details")[0].open, true,
    "a step still running keeps it open whatever the run says");
});

test("each step names its tool and what it was given", () => {
  const rendered = text(render(activityFrom([
    call("t1", "bash", { command: "npm test" }),
    result("t1", "bash", "3 passed"),
  ])));
  assert.match(rendered, /bash/);
  assert.match(rendered, /npm test/);
  assert.match(rendered, /3 passed/);
});

// Said, not spun. "Running" beside the command distinguishes a slow step from a stuck one, which a
// spinner over the whole window cannot.
test("a step still going says so beside its own command", () => {
  assert.match(text(render(activityFrom([call("t1", "bash", { command: "npm test" })]))), /running…/);
});

test("a failed step is marked on the step, not only in the summary", () => {
  const root = render(activityFrom([call("t1", "bash", { command: "rm x" }), result("t1", "bash", "no such file", true)]));
  const [step] = collect(root, (n) => n.dataset?.outcome !== undefined);
  assert.equal(step.dataset.outcome, "failed");
  assert.match(text(root), /failed — no such file/);
});

/*
 * A single `read` returns thousands of lines. The first line and the size are shown; the rest opens on
 * request, which is the same bargain the knowledge panel makes with a long claim.
 */
test("a long result is folded, with its first line and its size on the outside", () => {
  const long = Array.from({ length: 400 }, (_, i) => `line ${i}`).join("\n");
  const rendered = text(render(activityFrom([call("t1", "read", { path: "a" }), result("t1", "read", long)])));
  assert.match(rendered, /line 0/);
  assert.match(rendered, /400 lines/);
});

// This is a command line or a search pattern, which is to say somebody else's text arriving in a window
// with host bindings behind it.
test("nothing from a tool is ever treated as markup", () => {
  const root = render(activityFrom([
    call("t1", "bash", { command: "<img src=x onerror=alert(1)>" }),
    result("t1", "bash", "<script>alert(2)</script>"),
  ]));
  assert.equal(collect(root, (n) => n.tagName === "img" || n.tagName === "script").length, 0);
  assert.match(text(root), /<img src=x onerror=alert\(1\)>/, "shown as the text it is");
});

/* ------------------------------------------------------------------------------ changes to files */

/*
 * `edit` takes the exact text it is replacing and the exact text replacing it, so both sides of the
 * change are in the call — no before-state has to be fetched, and the diff is exactly as true as the
 * call was.
 */
test("an edit carries both sides of what it changed", () => {
  const [step] = activityFrom([
    call("t1", "edit", { path: "a.ts", old_string: "const x = 1;", new_string: "const x = 2;" }),
  ]);
  assert.deepEqual(step.change, {
    path: "a.ts",
    before: "const x = 1;",
    after: "const x = 2;",
    everywhere: false,
  });
});

/*
 * A write carries the new content and nothing about what was there. Showing the whole new file marked
 * as added would claim the file did not exist.
 */
test("only an edit describes a change; a write does not pretend to", () => {
  assert.equal(activityFrom([call("t1", "write", { path: "a.ts", content: "everything" })])[0].change, undefined);
  assert.equal(activityFrom([call("t1", "bash", { command: "ls" })])[0].change, undefined);
  assert.equal(changeIn("edit", { path: "a.ts", old_string: "same", new_string: "same" }), null,
    "a replacement that changes nothing is not a change");
  assert.equal(changeIn("edit", { path: "a.ts", old_string: "only one side" }), null);
});

test("replacing every occurrence is said, because it is a different act", () => {
  const [step] = activityFrom([
    call("t1", "edit", { path: "a.ts", old_string: "x", new_string: "y", replace_all: true }),
  ]);
  assert.equal(step.change.everywhere, true);
  assert.match(text(render([step])), /every occurrence/);
});

test("the change is rendered as a diff, with markers as well as colour", () => {
  const root = render(activityFrom([
    call("t1", "edit", { path: "a.ts", old_string: "one\ntwo\nthree", new_string: "one\ntwo point five\nthree" }),
  ]));
  const lines = collect(root, (n) => /^diff-/.test(n.className ?? ""));
  assert.ok(lines.length > 0, "the diff rendered");
  assert.ok(lines.some((l) => l.className === "diff-added" && l.textContent.startsWith("+")));
  assert.ok(lines.some((l) => l.className === "diff-removed" && l.textContent.startsWith("−")));
  assert.match(text(root), /a\.ts/);
});

/*
 * An edit already applied is a thing to review; an edit about to be applied is a thing to stop. The
 * second is worth more, so it is the one that opens.
 */
test("a change still being made is shown open, and a finished one folded", () => {
  const going = activityFrom([call("t1", "edit", { path: "a.ts", old_string: "a", new_string: "b" })]);
  const done = activityFrom([
    call("t1", "edit", { path: "a.ts", old_string: "a", new_string: "b" }),
    result("t1", "edit", "Replaced 1 occurrence(s) in a.ts"),
  ]);
  // The diff's own block, found by the diff it contains — a finished edit also has a *result* block
  // whose summary mentions the same path, and matching on the text would compare the wrong one.
  const diffOpen = (steps) => {
    const root = render(steps);
    const diffs = collect(root, (n) => (n.className ?? "") === "activity-diff");
    assert.equal(diffs.length, 1, "one diff rendered");
    return diffs[0].parentElement.open;
  };
  assert.equal(diffOpen(going), true);
  assert.equal(diffOpen(done), false);
});

/* ----------------------------------------------------------------- a decision about a change */

// Match the exact pending edit when the same path has appeared in previous requests.
test("an approval shows its own change, not another one to the same file", () => {
  const steps = activityFrom([
    // An earlier edit to this file, already decided.
    call("t1", "edit", { path: "demo.ts", old_string: "LIMIT = 10", new_string: "LIMIT = 25" }),
    result("t1", "edit", "Edit denied by user.", true),
    // The one actually waiting: proposed, no result yet.
    call("t2", "edit", { path: "demo.ts", old_string: "RETRIES = 3", new_string: "RETRIES = 7" }),
  ]);
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(
    root,
    [],
    [],
    {
      me: "you",
      showAgentTraffic: false,
      scoped: false,
      pendingApprovals: [],
      waitingOn: [{ id: "a1", action: "Edit demo.ts", reason: "1 replacement(s)", expires: null }],
      activity: new Map([["run-1", steps]]),
      artifactUrl: (id) => id,
    },
  );
  const shown = text(root);
  assert.match(shown, /RETRIES = 3/, "the change actually being decided on");
  assert.match(shown, /RETRIES = 7/);
  assert.doesNotMatch(shown, /LIMIT = 25/, "and not the one already decided");
});

// Tools run one at a time, so at most one call can ever be blocked on a decision — and a decided edit
// has a result. With nothing pending there is nothing to show, and nothing is shown.
test("a decision with no matching proposal shows the action alone rather than a guess", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderMessengerView(root, [], [], {
    me: "you",
    showAgentTraffic: false,
    scoped: false,
    pendingApprovals: [],
    waitingOn: [{ id: "a1", action: "Run npm test", reason: "in the workspace", expires: null }],
    activity: new Map([["run-1", activityFrom([call("t1", "edit", { path: "other.ts", old_string: "a", new_string: "b" })])]]),
    artifactUrl: (id) => id,
  });
  assert.equal(collect(root, (n) => (n.className ?? "") === "activity-diff").length, 0);
  assert.match(text(root), /Run npm test/);
});

// Synthetic delegated events nest tool calls and results under the same delegate ID.
const wrapped = (event, persona = "runner", id = "synthetic-runner") => ({
  eventType: "delegation_event",
  occurredAt: "2030-01-01T08:00:00.000Z",
  payload: { depth: 1, id, persona, type: "delegation_event", event },
});

test("a delegated glob pairs its request and result and names the delegate", () => {
  const rows = activityFrom([
    wrapped({ id: "fixture-call", name: "glob", type: "tool_call", input: { path: "synthetic/readings", pattern: "**/*.csv" } }),
    wrapped({ id: "fixture-call", name: "glob", type: "tool_result", output: "a.csv\nb.csv\nc.csv" }),
  ]);
  assert.equal(rows.length, 1, "the call and its result are one row");
  assert.equal(rows[0].tool, "glob");
  assert.equal(rows[0].by, "runner", "a delegate's call must say whose it was");
  assert.equal(rows[0].outcome, "ok");
  // `pattern` outranks `path` in detailOf, which is the more informative half of a glob.
  assert.equal(rows[0].detail, "**/*.csv");
  assert.equal(rows[0].output, "a.csv\nb.csv\nc.csv");
});

test("the lead's own calls carry no attribution, since nearly every row would", () => {
  const [row] = activityFrom([
    { eventType: "tool_call", occurredAt: "2030-01-01T08:00:00.000Z", payload: { id: "c1", name: "bash", input: { command: "ls" } } },
  ]);
  assert.equal(row.by, undefined);
});

/*
 * Call ids are unique within a session, not across them.
 *
 * Two delegates run at once and both number their calls from the start. Pairing on the bare id folds
 * one runner's result onto another runner's call -- the mis-attribution this file pairs by id
 * specifically to avoid, and parallel pieces are the normal case in a decomposition.
 */
test("two delegates using the same call id stay two rows", () => {
  const rows = activityFrom([
    wrapped({ id: "call_1", name: "glob", type: "tool_call", input: { pattern: "*.ts" } }, "runner", "synthetic-runner"),
    wrapped({ id: "call_1", name: "grep", type: "tool_call", input: { pattern: "TODO" } }, "data", "delegation-2-data"),
    wrapped({ id: "call_1", name: "grep", type: "tool_result", output: "two hits" }, "data", "delegation-2-data"),
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.tool), ["glob", "grep"]);
  assert.deepEqual(rows.map((r) => r.by), ["runner", "data"]);
  assert.equal(rows[0].outcome, "running", "the runner's call has no result yet");
  assert.equal(rows[1].outcome, "ok", "and the data agent's result went to the data agent's call");
});

test("a delegate's reasoning and replies are still not steps", () => {
  assert.deepEqual(
    activityFrom([wrapped({ type: "reasoning", text: "I" }), wrapped({ type: "assistant_text", text: "done" })]),
    [],
  );
});

/*
 * The gate in front of the projection, which had no tests while the projection had many.
 *
 * A run reaches `activityFrom` only if this says it did something. It looked for top-level tool
 * events alone, so a lead that decomposed cleanly and ran nothing itself -- what the fleet exists to
 * do -- was never passed in, and its Activity stayed empty however much its delegates did.
 */
test("a run whose only work was delegated still counts as having done something", () => {
  const inner = (type) => ({
    event_type: "delegation_event",
    payload: { depth: 1, id: "synthetic-runner", persona: "runner", event: { type, id: "c1", name: "glob" } },
  });
  assert.equal(hasToolActivity(inner("tool_call")), true);
  assert.equal(hasToolActivity(inner("tool_result")), true);
  assert.equal(hasToolActivity(inner("tool_artifact")), true);
});

test("talk is not work, wrapped or not", () => {
  const inner = (type) => ({
    event_type: "delegation_event",
    payload: { depth: 1, id: "d", persona: "runner", event: { type, text: "thinking" } },
  });
  assert.equal(hasToolActivity(inner("reasoning")), false);
  assert.equal(hasToolActivity(inner("assistant_text")), false);
  assert.equal(hasToolActivity({ event_type: "assistant_text", payload: { text: "hi" } }), false);
  assert.equal(hasToolActivity({ event_type: "reasoning", payload: {} }), false);
});

test("the lead's own calls still count, and a malformed wrapper is not a call", () => {
  assert.equal(hasToolActivity({ event_type: "tool_call", payload: { id: "c1" } }), true);
  assert.equal(hasToolActivity({ event_type: "delegation_event", payload: {} }), false);
  assert.equal(hasToolActivity({ event_type: "delegation_event", payload: { event: null } }), false);
  assert.equal(hasToolActivity({ event_type: "delegation_event" }), false);
});


test("delegated operations show the actual recorded model, with ids scoped to each delegate", () => {
  const at = "2030-01-01T08:00:00.000Z";
  const rows = activityFrom([
    { eventType: "delegation_start", payload: { id: "a", model: "model-one" }, occurredAt: at },
    { eventType: "delegation_start", payload: { id: "b", model: "model-two" }, occurredAt: at },
    ...["a", "b"].map(id => ({ eventType: "delegation_event", occurredAt: at,
      payload: { id, persona: "data", event: { type: "tool_call", id: "same", name: "read", input: { path: "quality.json" } } } })),
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].model, "model-one"); assert.equal(rows[1].model, "model-two");
});
