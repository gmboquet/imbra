import assert from "node:assert/strict";
import test from "node:test";

import { PLAN_HELP, applyPlanEdit, parsePlanLine, readDate, startProject } from "../dist/src/plan-chat.js";

const AT = "2026-09-07T10:00:00.000Z";
const context = { now: AT, principalID: "you", team: [{ id: "base3", name: "base3" }] };

const apply = (project, line) => {
  const edit = parsePlanLine(line, true);
  assert.ok(edit, `"${line}" should parse`);
  const result = applyPlanEdit(project, edit, context);
  assert.ok(!("error" in result), `"${line}" should apply: ${result.error ?? ""}`);
  return result;
};

/* ------------------------------------------------------------------------- not hijacking a chat */

test("with no plan open, only `plan:` means anything", () => {
  /*
   * The conversation is not put into a mode. A person who types "task: ..." at a workspace with no
   * project gets their question asked, which is the honest reading of a verb with no object — and the
   * alternative, capturing every line once a plan exists, turns asking a question into a silent edit
   * somebody finds out about later.
   */
  assert.equal(parsePlanLine("task: fetch the DEM", false), null);
  assert.equal(parsePlanLine("what is the impoundment volume?", false), null);
  assert.deepEqual(parsePlanLine("plan: Cobalt impoundment", false), {
    kind: "start",
    name: "Cobalt impoundment",
  });
});

test("an ordinary question is never an edit, plan open or not", () => {
  for (const line of [
    "what is the impoundment volume?",
    "The objective: to be clear about what we mean",
    "summarise the task: it went badly",
    "done",
    "",
  ]) {
    assert.equal(parsePlanLine(line, true), null, line);
  }
});

test("a verb only counts at the start of the message", () => {
  // "The objective: …" is prose in the middle of a paragraph and stays prose.
  assert.equal(parsePlanLine("I think the objective: should change", true), null);
  assert.equal(parsePlanLine("objective: estimate the volume", true).kind, "objective");
  // A leading slash is offered because it is what people type, and means the same thing.
  assert.equal(parsePlanLine("/task: fetch the DEM", true).kind, "task");
});

/* --------------------------------------------------------------------- what people actually type */

test("the sentence a first-time reader types starts a project", () => {
  /*
   * The shorthand is only any use to somebody who already knows it, and its documentation appears
   * when a plan opens — after you have had to know `plan:` to get there. Found the only way this is
   * found: somebody typed the sentence below, it went to a model as an ordinary question, and a small
   * coder model answered by printing a made-up `create_project` tool call as text.
   */
  const said = parsePlanLine("Start a new project for downloading fossil data", false);
  assert.deepEqual(said, { kind: "start", name: "downloading fossil data" });

  for (const [line, name] of [
    ["start a project for the Cobalt survey", "the Cobalt survey"],
    ["Create a new project called Amber", "Amber"],
    ["let's start a project to map the debris flow", "map the debris flow"],
    ["new project: fossil data", "fossil data"],
    ["new plan for the 2026 field season", "the 2026 field season"],
    ["make a project about impoundment volume.", "impoundment volume"],
    ["let's plan the dam-break study", "the dam-break study"],
  ]) {
    assert.deepEqual(parsePlanLine(line, false), { kind: "start", name }, line);
  }
});

test("edits are recognised the way somebody would say them", () => {
  // Each names its noun, so the pattern cannot swallow a question about the same subject.
  assert.deepEqual(parsePlanLine("add a task to fetch the DEM", true), {
    kind: "task",
    title: "fetch the DEM",
    after: null,
  });
  assert.deepEqual(parsePlanLine("add a task to fuse after compute the volume", true), {
    kind: "task",
    title: "fuse",
    after: "compute the volume",
  });
  assert.equal(parsePlanLine("add a milestone for review by 2026-10-15", true).dueISO, "2026-10-15");
  assert.equal(parsePlanLine("add an input dem · GeoTIFF · /data", true).format, "GeoTIFF");
  assert.equal(parsePlanLine("the objective is to estimate the volume", true).kind, "objective");
  assert.equal(parsePlanLine("mark fetch the DEM as done", true).title, "fetch the DEM");
  assert.equal(parsePlanLine("remove the task fetch the DEM", true).title, "fetch the DEM");
  assert.equal(parsePlanLine("assign fetch the DEM to base3", true).member, "base3");
  assert.deepEqual(parsePlanLine("close the project", true), { kind: "close" });
});

test("a natural phrasing and its shorthand mean exactly the same thing", () => {
  // One reader per verb, so a phrasing cannot mean one thing and its shorthand another.
  for (const [natural, short] of [
    ["add a task to fuse after compute", "task: fuse after compute"],
    ["add a milestone for review by 2026-10-15", "milestone: review by 2026-10-15"],
    ["add an input dem · GeoTIFF · /data", "input: dem · GeoTIFF · /data"],
  ]) {
    assert.deepEqual(parsePlanLine(natural, true), parsePlanLine(short, true), natural);
  }
});

test("a question about the same subject is still a question", () => {
  /*
   * The whole safety of the natural forms is that they are imperative and name their noun. A question
   * about tasks, milestones or the objective must reach the model, or the person asking it gets a
   * silent edit instead of an answer.
   */
  for (const line of [
    "what task should we do first?",
    "which milestone is at risk?",
    "is the objective clear enough?",
    "how do I add a task?",
    "should we remove the task or keep it?",
    "did anyone mark the DEM as done?",
    "who should I assign this to?",
    "tell me about the project",
    "what is in the plan",
  ]) {
    assert.equal(parsePlanLine(line, true), null, line);
  }
});

test("with nothing open, only starting is understood", () => {
  assert.equal(parsePlanLine("add a task to fetch the DEM", false), null);
  assert.equal(parsePlanLine("mark fetch the DEM as done", false), null);
  assert.equal(parsePlanLine("start a project for fossils", false).kind, "start");
});

/* ------------------------------------------------------------------------------------ the verbs */

test("a task can be added, and made to wait on another", () => {
  let project = startProject("P", AT);
  project = apply(project, "task: fetch the DEM").project;
  const second = apply(project, "task: compute the volume after fetch the DEM");
  project = second.project;
  assert.deepEqual(project.tasks.map((t) => t.title), ["fetch the DEM", "compute the volume"]);
  assert.deepEqual(project.tasks[1].dependsOn, [project.tasks[0].taskID]);
  assert.match(second.said, /waiting on "fetch the DEM"/);
  assert.match(second.said, /2 tasks/);
  assert.match(apply(startProject("P", AT), "task: only one").said, /1 task\./, "one task is not \"1 tasks\"");
});

test("waiting on a task that is not here changes nothing, and says so", () => {
  const project = startProject("P", AT);
  const result = applyPlanEdit(project, parsePlanLine("task: b after a", true), context);
  assert.ok("error" in result);
  assert.match(result.error, /no task here is called "a"/);
});

test("a milestone takes a date, and refuses to guess at one it cannot read", () => {
  let project = startProject("P", AT);
  const dated = apply(project, "milestone: draft findings by 2026-10-15");
  project = dated.project;
  assert.equal(project.milestones[0].dueISO, "2026-10-15");
  assert.equal(project.milestones[0].name, "draft findings");

  // A date nobody could read is not silently dropped and not guessed at: a milestone dated wrongly is
  // worse than one undated, and the reply says which happened.
  const vague = apply(project, "milestone: peer review by whenever");
  assert.equal(vague.project.milestones[1].dueISO, null);
  // Naming what it could not read, rather than leaving somebody to work out which word was the date.
  assert.match(vague.said, /could not read "whenever" as a date/);
  assert.match(vague.said, /2 milestones/);
  assert.match(apply(startProject("P", AT), "milestone: alone").said, /1 milestone\./);
});

test("only dates that are dates are accepted", () => {
  assert.equal(readDate("2026-10-15"), "2026-10-15");
  assert.equal(readDate("15/10/2026"), "2026-10-15");
  // Parses as a string and is not a date.
  assert.equal(readDate("2026-13-40"), null);
  assert.equal(readDate("next tuesday"), null);
});

test("an input is added with what the data tab needs to check it", () => {
  const result = apply(startProject("P", AT), "input: dem · GeoTIFF · /data/dem.tif");
  const input = result.project.inputs[0];
  assert.equal(input.name, "dem");
  assert.equal(input.format, "GeoTIFF");
  assert.equal(input.where, "/data/dem.tif");
  assert.match(result.said, /whether this machine can read it/);
});

test("prose criteria and typed settings are kept apart, and the reply says which travels", () => {
  let project = startProject("P", AT);
  const criterion = apply(project, "criterion: every number names the call that produced it");
  project = criterion.project;
  assert.equal(project.spec.criteria.length, 1);
  assert.match(criterion.said, /do not travel/);

  const setting = apply(project, "accept: requires_evidence=true");
  assert.deepEqual(setting.project.spec.acceptance, [{ key: "requires_evidence", value: true }]);
  assert.match(setting.said, /travels with the submission/);
});

test("the objective written from chat is stamped with who wrote it", () => {
  // The provenance rule holds whichever surface the text came through: a field that cannot say who
  // wrote it is the failure the whole spec section exists to prevent.
  const result = apply(startProject("P", AT), "objective: estimate the impoundment volume");
  assert.equal(result.project.spec.objective.text, "estimate the impoundment volume");
  assert.deepEqual(result.project.spec.objective.by, { kind: "person", id: "you" });
  assert.equal(result.project.spec.objective.at, AT);
});

test("a task can be finished, and the reply counts what is left", () => {
  let project = apply(startProject("P", AT), "task: fetch the DEM").project;
  project = apply(project, "task: compute the volume").project;
  const done = apply(project, "done: fetch the DEM");
  assert.equal(done.project.tasks[0].state, "done");
  assert.match(done.said, /1 task still open/);
});

test("dropping a task takes the dependencies on it with it", () => {
  // A dependency on something that no longer exists is a task waiting forever.
  let project = apply(startProject("P", AT), "task: a").project;
  project = apply(project, "task: b after a").project;
  const dropped = apply(project, "drop: a");
  assert.deepEqual(dropped.project.tasks.map((t) => t.title), ["b"]);
  assert.deepEqual(dropped.project.tasks[0].dependsOn, []);
});

test("assigning to somebody unreachable is refused rather than recorded", () => {
  /*
   * An assignment to a name nothing can reach is a task nobody is doing, dressed as one somebody is.
   * The team roster is the same one the composer offers, so a name it does not hold is a name that
   * cannot be given work.
   */
  const project = apply(startProject("P", AT), "task: fetch the DEM").project;
  const bad = applyPlanEdit(project, parsePlanLine("assign: fetch the DEM to nobody", true), context);
  assert.ok("error" in bad);
  assert.match(bad.error, /nobody reachable here is called "nobody"/);

  const good = apply(project, "assign: fetch the DEM to base3");
  assert.equal(good.project.tasks[0].assignedTo[0].nameAtAssignment, "base3");
});

test("a name does not have to be retyped exactly", () => {
  const project = apply(startProject("P", AT), "task: fetch the elevation model").project;
  assert.equal(apply(project, "done: elevation").project.tasks[0].state, "done");
});

test("closing is only meaningful while something is open", () => {
  assert.deepEqual(parsePlanLine("close plan", true), { kind: "close" });
  assert.deepEqual(parsePlanLine("leave the plan", true), { kind: "close" });
  assert.equal(parsePlanLine("close plan", false), null);
});

test("the grammar documents itself where it is opened", () => {
  // A grammar nobody is told about is a grammar nobody uses, and this is the only place it is said.
  // Leading with what somebody would say, because the shorthand is only useful once it is known.
  for (const phrase of ["add a task to", "add a milestone for", "the objective is", "mark ", "close the plan"]) {
    assert.ok(PLAN_HELP.includes(phrase), phrase);
  }
  assert.match(PLAN_HELP, /short forms work too/);
  assert.match(PLAN_HELP, /Anything else is an ordinary question/);
});
