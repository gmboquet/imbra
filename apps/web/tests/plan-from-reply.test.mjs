import assert from "node:assert/strict";
import test from "node:test";

import { hoursIn, planFromReply } from "../dist/src/plan-from-reply.js";

const PLAN = [
  "## Objective and acceptance",
  "A proof accepted by the community, or a zero off the critical line.",
  "",
  "## What is established",
  "1. Over 10 trillion zeros lie on the line (Platt & Trudgian 2021).",
  "",
  "## Gaps",
  "1. No operator whose spectrum is the zeros (Hilbert–Pólya).",
  "2. No bound below 2/5 of zeros on the line.",
  "",
  "## Plan per gap",
  "1. **Survey the operator candidates**; estimate: two weeks of reading on this machine.",
  "2. Reproduce Conrey's 2/5 argument numerically. Estimate: ~3 days.",
  "- Check the Odlyzko tables against the local zeros (about 4 hours).",
  "",
  "## First step",
  "Index the papers in the store and list the candidates.",
].join("\n");

test("an estimate in words or figures comes to hours, and a range takes its low end", () => {
  assert.equal(hoursIn("two weeks of reading"), 80);
  assert.equal(hoursIn("Estimate: ~3 days"), 24);
  assert.equal(hoursIn("about 4 hours"), 4);
  assert.equal(hoursIn("1.5 hours"), 1.5);
  assert.equal(hoursIn("2-3 weeks"), 80);
  assert.equal(hoursIn("a month"), 160);
  assert.equal(hoursIn("30 minutes"), 0.5);
  assert.equal(hoursIn("no time given"), null);
});

test("the steps under the plan headings become tasks, named without their estimates; the established facts do not", () => {
  const plan = planFromReply(PLAN);
  assert.ok(plan, "a plan was read");
  assert.deepEqual(plan.steps, [
    { title: "No operator whose spectrum is the zeros (Hilbert–Pólya)", hours: null },
    { title: "No bound below 2/5 of zeros on the line", hours: null },
    { title: "Survey the operator candidates", hours: 80 },
    { title: "Reproduce Conrey's 2/5 argument numerically", hours: 24 },
    { title: "Check the Odlyzko tables against the local zeros", hours: 4 },
  ]);
});

test("a reply with numbered steps and no headings is a plan; a bulleted answer is not; a refusal is not", () => {
  assert.deepEqual(planFromReply("Here is how:\n1. Fetch the DEM.\n2. Fuse it with the survey, roughly a day.\n3. Report.")?.steps.map((s) => s.title), [
    "Fetch the DEM",
    "Fuse it with the survey, roughly a day",
    "Report",
  ]);
  assert.equal(planFromReply("What's known:\n- ten trillion zeros\n- partial results\n- still open"), null);
  assert.equal(planFromReply("I can't prove or disprove the Riemann Hypothesis."), null);
  assert.equal(planFromReply("Plan:\n1. only one step"), null, "one step is not a plan");
  // Found on 2026-09-30: a task named "*(Optional)* Digitise/decode flow-chart.pdf", asterisks and all.
  assert.deepEqual(planFromReply("Next steps:\n1. *(Optional)* Digitise the chart, about an hour.\n2. Check _weekly_flows.csv_ against flow_lps, a day.")?.steps.map((s) => s.title), [
    "(Optional) Digitise the chart, about an hour",
    "Check weekly_flows.csv against flow_lps, a day",
  ]);
});

/*
 * Found live on 2026-09-25: "Track this plan" under the failure modes of a Vp/Vs indicator. Every
 * heading-less list the event log offered to track was an enumeration — limitations, missing data,
 * coordinate systems, assessment units — and none carried an estimate.
 */
test("a numbered list with no plan heading and no sized step is an enumeration, not a plan", () => {
  const reply = [
    "**Why low Vp/Vs flags gas:** gas in the pores drops Vp and barely moves Vs.",
    "",
    "**When the indicator fails:**",
    "1. **Unconsolidated shallow sands** — low Vp/Vs from loose packing, not hydrocarbons.",
    "2. **Vuggy or fractured carbonates** — fractures depress Vp/Vs independently of fluids.",
    "3. **Low-porosity, tight sands** — little pore space, so gas barely moves the ratio.",
  ].join("\n");
  assert.equal(planFromReply(reply), null);
  // The same steps under a plan heading are a plan whether or not they are sized.
  assert.equal(planFromReply("## Next steps\n1. Fetch the check shots.\n2. Re-tie the well.")?.steps.length, 2);
});

/*
 * The six-stage programme the daemon asks for since 2026-09-23: the steps under Discovery, Gaps and
 * Next steps are the work, and become tasks; Status, What can be done here and Iteration describe the
 * work and do not.
 */
test("a six-stage programme's discovery, gap and next steps become tasks; its status, capabilities and loop do not", () => {
  const reply =
    "## Status\nNo answer exists today.\n\n" +
    "## Discovery\n1. Read the three surveys; estimate: two days.\n2. Index the zero tables; estimate: three hours.\n\n" +
    "## What can be done here\n- A 27B local model\n- The knowledge store\n\n" +
    "## Gaps and how to fill them\n1. No operator: survey candidates; estimate: two weeks.\n\n" +
    "## Iteration\n- One candidate per cycle\n- Stop after four cycles\n\n" +
    "## Next steps\n1. Index the papers (workbench, an hour).\n2. List the candidates (person, two days).";
  const plan = planFromReply(reply);
  assert.ok(plan);
  assert.deepEqual(plan.steps.map((s) => s.title), [
    "Read the three surveys",
    "Index the zero tables",
    "No operator: survey candidates",
    "Index the papers",
    "List the candidates",
  ], "who does a step and how long it takes are read off the step, not left in its name");
  assert.deepEqual(plan.steps.map((s) => s.hours), [16, 3, 80, 1, 16]);
});

/*
 * The live programme of 2026-09-23 11:17 numbered its headings ("## 2. Discovery", "## 6. Next Steps").
 * The guard against reading a numbered item as a heading read those as items, no section ever opened,
 * and the steps were found only by the fallback that takes every numbered line — which would also have
 * taken numbered lines under Status or Iteration had the model written any.
 */
test("a numbered '#' heading opens its section, so only the steps under plan headings are read", () => {
  const reply =
    "## 1. Status\n\nNo answer exists today.\n\n1. Verified to 10^13 zeros (a fact, not a step).\n\n" +
    "## 2. Discovery\n\n1. **The statement** — read Riemann 1859.\n2. **Prior attempts** — list them; estimate: two days.\n\n" +
    "## 5. Iteration\n\n1. Attempt: one candidate per cycle.\n\n" +
    "## 6. Next Steps\n\n1. **Search for the latest developments** (~10 minutes. This workbench: yes.)\n2. **Numerical verification run** (~1 hour.)";
  const plan = planFromReply(reply);
  assert.ok(plan);
  assert.deepEqual(plan.steps.map((s) => s.title), [
    "The statement — read Riemann 1859",
    "Prior attempts — list them",
    "Search for the latest developments",
    "Numerical verification run",
  ], "a parenthesised estimate is the step's estimate, not part of its name");
  assert.deepEqual(plan.steps.map((s) => s.hours), [null, 16, 0.17, 1]);
});

/*
 * The daemon no longer prescribes headings, so the reader knows the words a heading uses when what
 * follows is work to do, and leaves alone the sections that describe the work.
 */
test("a programme in the model's own shape: steps under a path-forward or actions heading become tasks", () => {
  const reply =
    "**Where this stands.** Nobody has a proof.\n\n" +
    "### Background\n- Riemann 1859\n- 10^13 zeros verified\n\n" +
    "### Path forward\n1. Read the two surveys — two days, me.\n2. Reproduce the 2/5 bound numerically — a week, the workbench.\n\n" +
    "### How I would iterate\n- one candidate per cycle\n\n" +
    "### Actions this week\n- Index the surveys (an hour)\n- Ask Morgan for the operator notes (10 minutes)";
  const plan = planFromReply(reply);
  assert.ok(plan);
  assert.deepEqual(plan.steps.map((s) => s.title), [
    "Read the two surveys — two days, me",
    "Reproduce the 2/5 bound numerically — a week, the workbench",
    "Index the surveys",
    "Ask Morgan for the operator notes",
  ]);
  assert.deepEqual(plan.steps.map((s) => s.hours), [16, 40, 1, 0.17]);
});
