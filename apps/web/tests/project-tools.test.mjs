import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const {
  applyToolCall,
  composeCorrection,
  composePlanProposalRequest,
  composeToolRequest,
  parseToolCall,
  requestedMessage,
  resolveReadyDrafts,
} = await import("../dist/src/project-tools.js");
const { emptyProject } = await import("../dist/src/project-store.js");

const view = (team = []) => ({
  problemID: "problem-1",
  objective: "",
  outputSchema: "",
  acceptance: [],
  requiresEvidence: false,
  evidence: [],
  team,
  budget: [],
  planRows: [],
});
const member = (id, kind = "model") => ({ id, name: id, kind, where: "this machine", cost: null, available: true, reason: null });
const ctx = (model = "test-model") => ({ now: "2026-09-17T00:00:00Z", principalID: "me", model, requestedAs: "do the thing" });
const withTask = (project, title, over = {}) => ({
  ...project,
  tasks: [
    ...project.tasks,
    {
      taskID: over.taskID ?? `t-${project.tasks.length}`,
      title,
      dependsOn: [],
      assignedTo: [],
      estimate: { hours: null, tokens: null },
      milestoneID: null,
      state: "planned",
      carriedOutBy: [],
      note: null,
      ...over,
    },
  ],
});

/* ---------------------------------------------------------------------------------- parseToolCall */

test("parseToolCall reads the first { to the last }, tolerating a preamble", () => {
  const call = parseToolCall('The right tool here is set_task_state. {"tool": "set_task_state", "arguments": {"task": "a", "state": "done"}}');
  assert.deepEqual(call, { tool: "set_task_state", arguments: { task: "a", state: "done" } });
});

test("parseToolCall returns null for a plain answer — the third, ordinary outcome", () => {
  assert.equal(parseToolCall("This project has three open milestones."), null);
});

test("parseToolCall returns null when the braces do not contain valid JSON", () => {
  assert.equal(parseToolCall('{"tool": "set_task_state", "arguments": {broken'), null);
});

test("parseToolCall defaults arguments to {} when the reply omits them", () => {
  assert.deepEqual(parseToolCall('{"tool": "archive_project"}'), { tool: "archive_project", arguments: {} });
});

/* -------------------------------------------------------------------------------- request composers */

test("the person's own message is always recoverable as the first line of a composed request", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const request = composeToolRequest(project, view(), "mark the draft objective task done", "[ask:abc123]");
  assert.equal(requestedMessage(request), "mark the draft objective task done");
  assert.match(request, /\[ask:abc123\]/);
});

test("composeCorrection swaps in a fresh marker rather than reusing the superseded one", () => {
  const original = "draft the objective\n[ask:aaaaaa]\n\n---\nsome schema text";
  const corrected = composeCorrection(original, "no such tool", "[ask:bbbbbb]");
  assert.doesNotMatch(corrected, /\[ask:aaaaaa\]/, "the old marker must not survive — reusing it would corrupt correlation");
  assert.match(corrected, /\[ask:bbbbbb\]/);
  assert.equal(requestedMessage(corrected), "draft the objective", "the person's original words are preserved");
  assert.match(corrected, /no such tool/);
});

test("composePlanProposalRequest names catalog models as candidates, separately from the current team", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const catalog = {
    schema_version: "1.0.0",
    models: [
      {
        catalog_id: "cat-1",
        label: "A Local Model",
        model: "a-local-model",
        origin: "local_runtime",
        source: { kind: "local_runtime", id: "a-local-model", revision: null, path: null },
        protocol: null,
        local: true,
        roles: [],
        capabilities: { input_modalities: [], output_modalities: [], tools: true, embeddings: null, context_window: null, basis: "declared" },
        readiness: { state: "available", basis: "reported", summary: "ready" },
        available_actions: [],
        editable_connection: null,
        related_catalog_ids: [],
      },
    ],
    sources: [],
  };
  const request = composePlanProposalRequest(project, view([member("existing-model")]), catalog, "propose a plan", "[ask:cccccc]");
  assert.match(request, /existing-model/);
  assert.match(request, /cat-1/);
  assert.match(request, /propose_plan/);
});

/* ------------------------------------------------------------------------------------ applyToolCall */

test("an unknown tool name is invalid, never silently ignored or guessed at", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const outcome = applyToolCall({ tool: "delete_everything", arguments: {} }, project, view(), null, ctx());
  assert.equal(outcome.kind, "invalid");
});

test("set_task_state finds a task by title and applies, or reports why it could not", () => {
  const project = withTask(emptyProject("P", "2026-01-01T00:00:00Z"), "Draft objective");
  const ok = applyToolCall({ tool: "set_task_state", arguments: { task: "Draft objective", state: "done" } }, project, view(), null, ctx());
  assert.equal(ok.kind, "applied");
  assert.equal(ok.application.next.tasks[0].state, "done");
  assert.equal(ok.application.actor.kind, "chat-command");

  const missing = applyToolCall({ tool: "set_task_state", arguments: { task: "no such task", state: "done" } }, project, view(), null, ctx());
  assert.equal(missing.kind, "invalid");
  assert.match(missing.error, /No task matches/);
});

test("set_task_state refuses to guess among more than one matching task", () => {
  let project = emptyProject("P", "2026-01-01T00:00:00Z");
  project = withTask(project, "Survey");
  project = withTask(project, "Survey");
  const outcome = applyToolCall({ tool: "set_task_state", arguments: { task: "Survey", state: "done" } }, project, view(), null, ctx());
  assert.equal(outcome.kind, "invalid");
  assert.match(outcome.error, /more than one/);
});

test("draft_field writes an Authored field with model provenance, never as though a person wrote it", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const outcome = applyToolCall(
    { tool: "draft_field", arguments: { field: "objective", text: "Map the reservoir extent." } },
    project,
    view(),
    null,
    ctx("base3"),
  );
  assert.equal(outcome.kind, "applied");
  assert.equal(outcome.application.next.spec.objective.text, "Map the reservoir extent.");
  assert.deepEqual(outcome.application.next.spec.objective.by, { kind: "model", name: "base3" });
  assert.equal(outcome.application.actor.kind, "chat-draft");
});

test("draft_tasks appends planned tasks from a titles array, no numbered-list parsing needed", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const outcome = applyToolCall({ tool: "draft_tasks", arguments: { titles: ["gather logs", "fuse grids"] } }, project, view(), null, ctx());
  assert.equal(outcome.kind, "applied");
  assert.deepEqual(outcome.application.next.tasks.map((t) => [t.title, t.state]), [
    ["gather logs", "planned"],
    ["fuse grids", "planned"],
  ]);
});

test("assign_task requires the member to actually be on the team", () => {
  const project = withTask(emptyProject("P", "2026-01-01T00:00:00Z"), "Survey");
  const notOnTeam = applyToolCall({ tool: "assign_task", arguments: { task: "Survey", member: "ghost" } }, project, view(), null, ctx());
  assert.equal(notOnTeam.kind, "invalid");

  const onTeam = applyToolCall(
    { tool: "assign_task", arguments: { task: "Survey", member: "base3" } },
    project,
    view([member("base3")]),
    null,
    ctx(),
  );
  assert.equal(onTeam.kind, "applied");
  assert.equal(onTeam.application.next.tasks[0].assignedTo[0].memberID, "base3");
});

test("add_milestone refuses a date it cannot read, rather than storing an unusable one", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const bad = applyToolCall({ tool: "add_milestone", arguments: { name: "Kickoff", due: "next tuesday" } }, project, view(), null, ctx());
  assert.equal(bad.kind, "invalid");
  const good = applyToolCall({ tool: "add_milestone", arguments: { name: "Kickoff", due: "2026-10-01" } }, project, view(), null, ctx());
  assert.equal(good.kind, "applied");
  assert.equal(good.application.next.milestones[0].dueISO, "2026-10-01");
});

test("rename_project and archive_project apply as plain state changes", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const renamed = applyToolCall({ tool: "rename_project", arguments: { name: "New name" } }, project, view(), null, ctx());
  assert.equal(renamed.application.next.name, "New name");
  const archived = applyToolCall({ tool: "archive_project", arguments: {} }, project, view(), null, ctx());
  assert.equal(archived.application.next.archivedAt, "2026-09-17T00:00:00Z");
});

/* --------------------------------------------------------------------------------------- propose_plan */

test("propose_plan resolves sibling refs for dependsOn and milestoneRef, and applies atomically", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const args = {
    tasks: [
      { ref: "t1", title: "gather logs", dependsOn: [], estimateHours: 2, estimateTokens: null, assignTo: null, milestoneRef: "m1" },
      { ref: "t2", title: "fuse grids", dependsOn: ["t1"], estimateHours: null, estimateTokens: 500, assignTo: null, milestoneRef: null },
    ],
    milestones: [{ ref: "m1", name: "Data ready", due: "2026-10-01" }],
    team: [],
    intent: { tokens: 1000, wallSeconds: 600, acceleratorSeconds: null },
    gaps: ["No budget was stated, so 1000 tokens is a guess."],
  };
  const outcome = applyToolCall({ tool: "propose_plan", arguments: args }, project, view(), null, ctx("planner-model"));
  assert.equal(outcome.kind, "applied");
  const { next, gaps } = outcome.application;
  assert.equal(next.tasks.length, 2);
  assert.equal(next.milestones.length, 1);
  const [t1, t2] = next.tasks;
  assert.equal(t1.milestoneID, next.milestones[0].milestoneID);
  assert.deepEqual(t2.dependsOn, [t1.taskID]);
  assert.equal(next.intent.tokens, 1000);
  assert.deepEqual(gaps, ["No budget was stated, so 1000 tokens is a guess."]);
});

test("propose_plan rejects a dependsOn that matches nothing in the proposal or the project", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const args = {
    tasks: [{ ref: "t1", title: "fuse grids", dependsOn: ["no-such-ref"], estimateHours: null, estimateTokens: null, assignTo: null, milestoneRef: null }],
    milestones: [],
    team: [],
    intent: {},
    gaps: [],
  };
  const outcome = applyToolCall({ tool: "propose_plan", arguments: args }, project, view(), null, ctx());
  assert.equal(outcome.kind, "invalid");
});

test("propose_plan can assign to an existing team member, and names a catalog model as a gap-adjacent candidate rather than adding it outright", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const catalog = { schema_version: "1.0.0", models: [{ catalog_id: "cat-1", label: "Candidate", model: null, origin: "local_runtime", source: { kind: "local_runtime", id: "cat-1", revision: null, path: null }, protocol: null, local: true, roles: [], capabilities: { input_modalities: [], output_modalities: [], tools: true, embeddings: null, context_window: null, basis: "declared" }, readiness: { state: "available", basis: "x", summary: "x" }, available_actions: [], editable_connection: null, related_catalog_ids: [] }], sources: [] };
  const args = {
    tasks: [{ ref: "t1", title: "gather logs", dependsOn: [], estimateHours: null, estimateTokens: null, assignTo: "base3", milestoneRef: null }],
    milestones: [],
    team: [{ existingMember: null, catalogModel: "cat-1", role: "researcher" }],
    intent: {},
    gaps: [],
  };
  const outcome = applyToolCall({ tool: "propose_plan", arguments: args }, project, view([member("base3")]), catalog, ctx());
  assert.equal(outcome.kind, "applied");
  assert.equal(outcome.application.next.tasks[0].assignedTo[0].memberID, "base3");
  // The catalog candidate is not added to the team outright — assigning work is a decision for a person.
  assert.ok(outcome.application.gaps.some((g) => g.includes("Candidate") || g.includes("cat-1")));
});

/* ------------------------------------------------------------------------------ resolveReadyDrafts */

const draft = (over = {}) => ({
  draftID: "d1",
  field: "chat",
  requestedAt: "2026-09-17T00:00:00Z",
  marker: "[ask:aaaaaa]",
  problemID: null,
  runID: "run-1",
  state: "ready",
  text: null,
  failure: null,
  model: "test-model",
  request: "do the thing\n[ask:aaaaaa]",
  ...over,
});

test("resolveReadyDrafts applies a valid tool call and marks its draft accepted", () => {
  const project = withTask(emptyProject("P", "2026-01-01T00:00:00Z"), "Survey");
  const d = draft({ text: '{"tool": "set_task_state", "arguments": {"task": "Survey", "state": "done"}}' });
  const resolved = resolveReadyDrafts([d], project, view(), null, { now: "2026-09-17T00:00:00Z", principalID: "me" });
  assert.equal(resolved.drafts[0].state, "accepted");
  assert.equal(resolved.project.tasks[0].state, "done");
  assert.equal(resolved.applied.length, 1);
  assert.equal(resolved.applied[0].draftID, "d1");
  assert.deepEqual(resolved.corrections, []);
});

test("resolveReadyDrafts leaves a plain-text reply alone — nothing to apply, nothing to retry", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const d = draft({ text: "This project has no open milestones." });
  const resolved = resolveReadyDrafts([d], project, view(), null, { now: "2026-09-17T00:00:00Z", principalID: "me" });
  assert.equal(resolved.drafts[0].state, "ready", "a plain answer stays ready — re-checking it later is harmless");
  assert.equal(resolved.applied.length, 0);
  assert.equal(resolved.corrections.length, 0);
});

test("resolveReadyDrafts asks for exactly one correction on an invalid tool call, with a fresh marker", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const d = draft({ text: '{"tool": "set_task_state", "arguments": {"task": "no such task", "state": "done"}}' });
  const resolved = resolveReadyDrafts([d], project, view(), null, { now: "2026-09-17T00:00:00Z", principalID: "me" });
  assert.equal(resolved.drafts[0].state, "discarded", "superseded by its one retry, not shown as its own turn");
  assert.equal(resolved.corrections.length, 1);
  assert.equal(resolved.corrections[0].supersedes, "d1");
  assert.equal(resolved.corrections[0].field, "chat-retry");
  assert.notEqual(resolved.corrections[0].marker, d.marker, "the retry must not reuse the original marker");
});

test("resolveReadyDrafts gives up honestly when even the retry does not validate", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const d = draft({ field: "chat-retry", text: '{"tool": "set_task_state", "arguments": {"task": "still missing", "state": "done"}}' });
  const resolved = resolveReadyDrafts([d], project, view(), null, { now: "2026-09-17T00:00:00Z", principalID: "me" });
  assert.equal(resolved.drafts[0].state, "failed");
  assert.match(resolved.drafts[0].failure, /couldn.t turn this into a change/i);
  assert.equal(resolved.corrections.length, 0, "no second retry — one correction round only");
});

test("resolveReadyDrafts threads the project through in order, so two requests resolving together do not clobber each other", () => {
  let project = emptyProject("P", "2026-01-01T00:00:00Z");
  project = withTask(project, "gather logs");
  project = withTask(project, "fuse grids");
  const drafts = [
    draft({ draftID: "d1", marker: "[ask:111111]", text: '{"tool": "set_task_state", "arguments": {"task": "gather logs", "state": "done"}}' }),
    draft({ draftID: "d2", marker: "[ask:222222]", text: '{"tool": "add_task", "arguments": {"title": "write report"}}' }),
  ];
  const resolved = resolveReadyDrafts(drafts, project, view(), null, { now: "2026-09-17T00:00:00Z", principalID: "me" });
  assert.equal(resolved.applied.length, 2);
  assert.equal(resolved.project.tasks.find((t) => t.title === "gather logs").state, "done");
  assert.equal(resolved.project.tasks.find((t) => t.title === "write report") !== undefined, true, "the second draft's effect must not be lost");
  assert.equal(resolved.project.tasks.length, 3);
});
