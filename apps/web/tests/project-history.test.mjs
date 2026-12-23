import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const {
  appendRevision,
  burndownSeries,
  gapsKey,
  newRevisionID,
  previousRevision,
  readHistory,
  readPendingGaps,
  readProjectHistory,
  writePendingGaps,
  writeProjectHistory,
} = await import("../dist/src/project-history.js");
const { emptyProject } = await import("../dist/src/project-store.js");

const withTask = (project, title, state = "planned") => ({
  ...project,
  tasks: [
    ...project.tasks,
    {
      taskID: `t-${project.tasks.length}`,
      title,
      dependsOn: [],
      assignedTo: [],
      estimate: { hours: null, tokens: null },
      milestoneID: null,
      state,
      carriedOutBy: [],
      note: null,
    },
  ],
});

test("appendRevision keeps the log growing, oldest dropped once it is full", () => {
  let history = [];
  let project = emptyProject("P", "2026-01-01T00:00:00Z");
  for (let i = 0; i < 205; i++) {
    project = { ...project, name: `P${i}` };
    history = appendRevision(history, project, { kind: "person", id: "me" }, `edit ${i}`, "2026-01-01T00:00:00Z");
  }
  assert.equal(history.length, 200, "the log should be capped at 200 entries");
  assert.equal(history[0].summary, "edit 5", "the oldest 5 entries should have been dropped");
  assert.equal(history[history.length - 1].summary, "edit 204");
});

test("readHistory drops malformed entries instead of throwing", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const good = { revisionID: "r1", at: "2026-01-01T00:00:00Z", actor: { kind: "person", id: "me" }, summary: "ok", project };
  const entries = [
    null,
    "not an object",
    { revisionID: "r2" }, // missing at/actor/project
    { revisionID: "r3", at: "2026-01-01T00:00:00Z", actor: { kind: "person", id: "me" }, summary: "no project" }, // project missing
    { revisionID: "r4", at: "2026-01-01T00:00:00Z", actor: { kind: "no-such-kind" }, summary: "bad actor", project },
    good,
  ];
  const history = readHistory(entries);
  assert.equal(history.length, 1);
  assert.equal(history[0].revisionID, "r1");
});

test("readHistory reads a JSON string the same way it reads an already-parsed value", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const entry = {
    revisionID: "r1",
    at: "2026-01-01T00:00:00Z",
    actor: { kind: "chat-command", text: "mark it done" },
    summary: "did a thing",
    project,
  };
  const history = readHistory(JSON.stringify([entry]));
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].actor, { kind: "chat-command", text: "mark it done" });
  assert.deepEqual(readHistory("{not json"), [], "malformed JSON reads as an empty log, not a throw");
  assert.deepEqual(readHistory("not an array"), []);
});

test("previousRevision is what Undo restores — the entry before the current one", () => {
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const rev = (id) => ({ revisionID: id, at: "2026-01-01T00:00:00Z", actor: { kind: "person", id: "me" }, summary: id, project });
  assert.equal(previousRevision([]), null);
  assert.equal(previousRevision([rev("only")]), null, "one entry is nothing to undo to");
  assert.equal(previousRevision([rev("a"), rev("b")]).revisionID, "a");
  assert.equal(previousRevision([rev("a"), rev("b"), rev("c")]).revisionID, "b", "always the one just before the tip");
});

test("burndownSeries replays remaining-vs-total at each revision — no field tracked anywhere else for it", () => {
  let project = emptyProject("P", "2026-01-01T00:00:00Z");
  let history = [];
  const commit = (next, summary) => {
    project = next;
    history = appendRevision(history, project, { kind: "person", id: "me" }, summary, "2026-01-01T00:00:00Z");
  };
  commit(withTask(project, "a"), "added a");
  commit(withTask(project, "b"), "added b");
  commit({ ...project, tasks: project.tasks.map((t) => (t.title === "a" ? { ...t, state: "done" } : t)) }, "finished a");

  const series = burndownSeries(history);
  assert.deepEqual(
    series.map((p) => [p.total, p.remaining]),
    [
      [1, 1],
      [2, 2],
      [2, 1],
    ],
  );
});

test("pending gaps round-trip through storage, and clearing them removes the key entirely", () => {
  localStorage.clear();
  writePendingGaps("ws", "proj-1", ["no deadline given", "team not specified"]);
  assert.deepEqual(readPendingGaps("ws", "proj-1"), ["no deadline given", "team not specified"]);
  writePendingGaps("ws", "proj-1", []);
  assert.deepEqual(readPendingGaps("ws", "proj-1"), []);
  assert.equal(localStorage.getItem(gapsKey("ws", "proj-1")), null, "an empty gap list should not linger in storage");
});

test("writeProjectHistory / readProjectHistory round-trip through real storage", () => {
  localStorage.clear();
  const project = emptyProject("P", "2026-01-01T00:00:00Z");
  const history = appendRevision([], project, { kind: "person", id: "me" }, "created", "2026-01-01T00:00:00Z");
  assert.ok(writeProjectHistory("ws", project.projectID, history));
  const read = readProjectHistory("ws", project.projectID);
  assert.equal(read.length, 1);
  assert.equal(read[0].summary, "created");
});

test("newRevisionID produces distinct ids", () => {
  const ids = new Set(Array.from({ length: 50 }, () => newRevisionID()));
  assert.equal(ids.size, 50);
});
