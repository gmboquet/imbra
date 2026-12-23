import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { WorkbenchApp } = await import("../dist/src/app.js");
const { EMPTY } = await import("../dist/src/completion-view.js");
const { applyPlanEdit, parsePlanLine, pick, startProject } = await import("../dist/src/plan-chat.js");

/*
 * Editing the plan from the composer happens when the line is sent, and to the thing it names.
 *
 * The edit ran inside the hint updater, which the textarea's `input` listener calls on every
 * keystroke. Typing "Plan a field survey" one key at a time opened a project called "a" when the space
 * after "a" went in, posted "you: Plan a / plan: a is open…" to the transcript, left " field survey"
 * in the box, and forgot the file attached to it. With tasks "fetch the DEM" and "fuse grids", typing
 * "remove the task fuse" removed "fetch the DEM" as the "f" was typed — the matcher took the first
 * title containing "f". Enter was never pressed in either.
 */

function composer({ attachments = [] } = {}) {
  const root = new FakeElement("main");
  const form = new FakeElement("form");
  form.id = "messenger-composer";
  const input = new FakeElement("textarea");
  input.id = "messenger-input";
  input.maxLength = 4000;
  const hint = new FakeElement("p");
  hint.id = "messenger-hint";
  const box = new FakeElement("div");
  box.id = "completion-box";
  box.hidden = true;
  const stream = new FakeElement("div");
  stream.id = "messenger-stream";
  form.append(input, hint, box);
  root.append(form, stream);

  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root,
    experienceMode: "simple",
    completion: EMPTY,
    addressable: [],
    planPosts: [],
    parameters: { wallSeconds: 60, confidenceTarget: 0.5, requiresEvidence: false, costLimit: 0 },
    attachments,
    pendingImports: 0,
    sending: false,
    gateway: { workspace: `plan-composer-${Math.random()}` },
    state: { session: { principal_id: "you", extensions: {} } },
    stored: { conversations: [], projects: [] },
    roster: () => [],
    showRoute() {},
    announce() {},
    renderAttachments() {},
    showPlan() {},
    renderPlanBanner() {},
    renderPlanPosts() {},
    submitProblem: () => { throw new Error("a plan line was submitted as a question"); },
  });
  app.bindComposer();

  const type = (text) => {
    for (const character of text) {
      input.value = input.value + character;
      input.setSelectionRange?.(input.value.length, input.value.length);
      input.dispatch("input");
    }
  };
  const send = () => form.dispatch("submit", { preventDefault() {} });
  return { app, input, hint, type, send };
}

const file = { path: "/Users/me/Downloads/transect-3.csv", name: "transect-3.csv", state: "ready" };

test("typing a plan line changes nothing until it is sent", () => {
  const { app, input, hint, type } = composer({ attachments: [file] });
  type("Plan a field survey");
  assert.equal(input.value, "Plan a field survey", "the box was emptied part-way through typing");
  assert.deepEqual(app.planPosts, [], "an edit was made while the line was still being typed");
  assert.equal(app.openProject(), null, "a project was opened by a keystroke");
  assert.deepEqual(app.attachments, [file], "the attached file was forgotten by a keystroke");
  // And the reader is told what Enter will do, since it will not ask anyone anything.
  assert.match(hint.textContent, /Enter changes the plan/);
});

test("sending a plan line makes the edit once, and keeps the files attached for the next question", () => {
  const { app, input, type, send } = composer({ attachments: [file] });
  type("Plan a field survey");
  send();
  assert.equal(app.openProject()?.name, "a field survey");
  assert.equal(app.planPosts.length, 1);
  assert.equal(input.value, "");
  assert.deepEqual(app.attachments, [file], "changing the plan threw away files attached for a question");
});

test("typing a removal key by key does not remove the first task whose title holds the letters so far", () => {
  const { app, type, send } = composer();
  type("plan: survey");
  send();
  for (const line of ["task: fetch the DEM", "task: fuse grids"]) {
    type(line);
    send();
  }
  assert.deepEqual(app.openProject().tasks.map((t) => t.title), ["fetch the DEM", "fuse grids"]);

  type("remove the task fuse");
  assert.deepEqual(app.openProject().tasks.map((t) => t.title), ["fetch the DEM", "fuse grids"],
    "a task was removed before Enter");
  send();
  assert.deepEqual(app.openProject().tasks.map((t) => t.title), ["fetch the DEM"],
    "the task named was not the one removed");
});

/* ------------------------------------------------------------------ the matcher, on its own terms */

const AT = "2026-09-13T10:00:00Z";
const context = { now: AT, principalID: "you", team: [{ id: "base3", name: "base3" }, { id: "base2.5", name: "base2.5" }] };
const apply = (project, line) => applyPlanEdit(project, parsePlanLine(line, true), context);
const withTasks = (...titles) => titles.reduce((project, title) => apply(project, `task: ${title}`).project, startProject("P", AT));

test("a name that picks out two tasks is asked about, not guessed", () => {
  const project = withTasks("fuse grids", "grid the survey");
  for (const line of ["drop: grid", "done: grid", "assign: grid to base3", "task: tidy after grid"]) {
    const result = apply(project, line);
    assert.ok("error" in result, `"${line}" acted on one of two matching tasks`);
    assert.match(result.error, /2 tasks match "grid" — "fuse grids", "grid the survey"/);
  }
});

test("a title typed exactly is that title, even when another contains it", () => {
  // The longer title first, so a matcher that takes the first title containing the name takes it.
  const project = withTasks("survey the east bank", "survey");
  const result = apply(project, "drop: survey");
  assert.deepEqual(result.project.tasks.map((t) => t.title), ["survey the east bank"]);
});

test("a one-letter title is not found inside a longer name", () => {
  // "a" is in "data". The matcher accepted a title contained in what was typed, so this finished "a".
  const project = withTasks("a", "fetch the data");
  const result = apply(project, "mark fetch the data as done");
  assert.deepEqual(result.project.tasks.map((t) => [t.title, t.state]), [["a", "planned"], ["fetch the data", "done"]]);
  assert.equal(pick(["a"], (x) => x, "fetch the data").none, true);
});

test("removing a milestone by name does not remove a task that mentions it", () => {
  let project = withTasks("write up the survey");
  project = apply(project, "add a milestone called survey by 2026-10-15").project;
  const result = apply(project, "remove the milestone survey");
  assert.deepEqual(result.project.tasks.map((t) => t.title), ["write up the survey"], "the task went instead");
  assert.deepEqual(result.project.milestones, []);

  // And the reverse, and the shorthand that names neither.
  const task = apply(project, "remove the task survey");
  assert.deepEqual(task.project.tasks, []);
  assert.equal(task.project.milestones.length, 1);
  const both = apply(project, "drop: survey");
  assert.ok("error" in both, "the shorthand chose between a task and a milestone on its own");
  assert.match(both.error, /both the task "write up the survey" and the milestone "survey"/);
});

test("an assignment to a name two people share is asked about", () => {
  const project = withTasks("fetch the DEM");
  const result = apply(project, "assign: fetch the DEM to base");
  assert.ok("error" in result);
  assert.match(result.error, /2 people match "base"/);
  assert.equal(apply(project, "assign: fetch the DEM to base3").project.tasks[0].assignedTo[0].memberID, "base3");
});
