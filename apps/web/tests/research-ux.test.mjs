import assert from "node:assert/strict";
import test from "node:test";
import { webcrypto } from "node:crypto";
import { installFakeDOM } from "./dom-fixture.mjs";
import { applyTaskStarter, localResearchStarter, renderTaskStarters, TASK_STARTERS } from "../dist/src/task-starters.js";
import { MESSAGES, setLocale, locale } from "./i18n-fixture.mjs";
import { dependencyStages, observedTaskState, mountResearchMap } from "../dist/src/research-plan-view.js";
import { researchTemplate, RESEARCH_TEMPLATES } from "../dist/src/research-templates.js";
import { renderScientificAnswer } from "../dist/src/scientific-answer-view.js";
import { renderInline, renderMessengerView } from "../dist/src/messenger-view.js";

globalThis.crypto ??= webcrypto;
const emptyPlan = () => ({ schema_version: "1.0.0", objective: "Test a new measurement method", strategy: "", criteria: [], milestones: [], tasks: [], sources: [], extensions: {} });
const task = (id, dependencies = []) => ({ id, title: id, instructions: "Check the evidence", dependencies, kind: "ai", assignee: null, milestone: null, due: null, resources: {} });
const textOf = node => String(node.textContent ?? "") + (node.children ?? []).map(textOf).join(" ");
const observation = () => ({ revision: 3, dirty: false, work: [], bindings: null, humans: null });

test("a task starter selects the editable subject and never overwrites an existing draft", () => {
  const events = [], input = { value: "", focus() {}, setSelectionRange(a,b) { this.selection = [a,b]; }, dispatchEvent(event) { events.push(event.type); } };
  for (const starter of TASK_STARTERS) {
    input.value = "";
    assert.equal(applyTaskStarter(input, starter), true);
    assert.equal(input.value.slice(...input.selection), starter.subject);
    const before = input.value;
    assert.equal(applyTaskStarter(input, TASK_STARTERS[0]), false);
    assert.equal(input.value, before);
  }
  assert.deepEqual(events, TASK_STARTERS.map(() => "input"));
});

test("task cards use the current locale for their labels, editable subjects and text-only drafts", () => {
  installFakeDOM();
  const previous = locale();
  const ids = ["write", "build", "question", "data", "plan", "review"];
  try {
    for (const language of ["en", "zh-Hans", "zh-Hant"]) {
      setLocale(language);
      const chosen = [];
      const view = renderTaskStarters(starter => chosen.push(starter));
      const cards = view.querySelector(".task-starter-grid").querySelectorAll("button");
      assert.equal(cards.length, ids.length);
      cards.forEach((card, index) => {
        const id = ids[index];
        const message = part => MESSAGES[`chat.starter.${id}.${part}`][language];
        assert.equal(card.querySelector("strong").textContent, message("title"));
        assert.equal(card.querySelector("span").textContent, message("description"));
        card.dispatch("click");
        const starter = chosen[index];
        assert.equal(starter.id, id);
        const input = document.createElement("textarea");
        input.value = "";
        const events = [];
        input.dispatchEvent = event => { events.push(event.type); return true; };
        assert.equal(applyTaskStarter(input, starter), true);
        assert.equal(input.value, message("prompt").replace("{subject}", message("subject")));
        assert.equal(input.value.slice(input.selectionStart, input.selectionEnd), message("subject"));
        assert.equal(input.value.split(message("subject")).length, 2);
        assert.doesNotMatch(input.value, /\b(?:attach(?:ed|ments?)?|tools?)\b/i);
        assert.equal(applyTaskStarter(input, starter), false);
        assert.deepEqual(events, ["input"]);
      });
      assert.equal(chosen.length, cards.length);
    }
  } finally {
    setLocale(previous);
  }
});

test("a local team starter requires a visible tool-capable lead and another installed text worker", () => {
  const addresses = [{ id: "lead:27b", displayName: "Lead", kind: "model", source: "local" }];
  const models = [{ name: "lead:27b", capabilities: ["tools", "completion"] }, { name: "small", capabilities: ["completion"] }];
  const ext = { "imbra.app:local_models": models, "imbra.app:credentials": [{ local: true, default_model: "lead:27b" }] };
  const team = localResearchStarter(ext, addresses);
  assert.ok(team.prompt.startsWith("@local:lead:27b "));
  assert.equal(localResearchStarter(ext, []), undefined);
  assert.equal(localResearchStarter({ ...ext, "imbra.app:local_models": [models[0], { name: "vector", capabilities: ["embedding"] }] }, addresses), undefined);
  assert.equal(localResearchStarter({ ...ext, "imbra.app:local_models": [{ ...models[0], capabilities: ["completion"] }, models[1]] }, addresses), undefined);
  installFakeDOM();
  const root = document.createElement("div");
  let clicked;
  renderMessengerView(root, [], [], { experience: "simple", localResearch: team, startTask: s => { clicked = s; } });
  const button = [...root.querySelectorAll("button")].find(el => textOf(el).includes(team.title));
  assert.ok(button); button.dispatch("click"); assert.equal(clicked, team);
});

test("starters only appear in a genuinely empty Simple conversation", () => {
  installFakeDOM();
  const root = document.createElement("div"), chosen = [];
  renderMessengerView(root, [], [], { experience: "simple", startTask: value => chosen.push(value.id) });
  /*
   * One button per starter, counted from the list rather than written out.
   *
   * This asserted four while `TASK_STARTERS` holds six, and picked the one to click by index — so
   * adding a starter broke it twice over, once on the count and once because index 0 stopped being
   * the one the assertion named. Counting the source of truth leaves the test asserting what it
   * cares about: every starter gets a button, and clicking one reports that starter.
   */
  const buttons = [...root.querySelector(".task-starter-grid").querySelectorAll("button")];
  assert.equal(buttons.length, TASK_STARTERS.length);
  assert.ok(root.querySelector(".start-research"));
  const wanted = TASK_STARTERS.findIndex(s => s.id === "question");
  buttons[wanted].dispatch("click"); assert.deepEqual(chosen, ["question"]);
  for (const options of [{ experience: "expert" }, { experience: "simple", scoped: true }, { experience: "simple", omittedBefore: 2 }]) {
    renderMessengerView(root, [], [], { ...options, startTask: () => {} });
    assert.equal(root.querySelectorAll(".task-starters").length, 0);
  }
});

test("dependency stages handle parallel branches, missing tasks, cycles and a thousand-task chain", () => {
  const graph = dependencyStages([task("a"), task("b"), task("c", ["a", "b"]), task("d", ["c"]), task("x", ["y"]), task("y", ["x"]), task("z", ["missing"])]);
  assert.deepEqual([...graph.stages], [["a",0],["b",0],["c",1],["d",2]]);
  assert.deepEqual(graph.unresolved, ["x", "y", "z"]);
  const chain = Array.from({length:1000}, (_,i) => task(String(i), i ? [String(i-1)] : []));
  assert.equal(dependencyStages(chain).stages.get("999"), 999);
});

test("work state uses only matching saved-plan observations and marks unloaded pages honestly", () => {
  const row = task("analysis"), observed = observation();
  assert.equal(observedTaskState(row, observed).label, "Planned");
  observed.bindings = { plan_revision: 3, tasks: { analysis: "work-1" } };
  assert.equal(observedTaskState(row, observed).label, "Status on another page");
  observed.work = [{ id: "work-1", state: "completed" }];
  assert.equal(observedTaskState(row, observed).tone, "done");
  observed.dirty = true; assert.equal(observedTaskState(row, observed).label, "Unsaved plan");
  observed.dirty = false; observed.bindings.plan_revision = 2;
  assert.equal(observedTaskState(row, observed).label, "Planned");
  row.kind = "human"; observed.humans = { plan_revision: 2, items: [{ task: row.id, completion: {}, can_complete: false, waiting_for: [] }] };
  assert.equal(observedTaskState(row, observed).label, "Status not loaded");
  observed.humans.plan_revision = 3; assert.equal(observedTaskState(row, observed).tone, "done");
});

test("research templates preserve the question and existing criteria, with explicit human review gates", () => {
  for (const template of RESEARCH_TEMPLATES) {
    const original = emptyPlan(); original.criteria = ["Error below the agreed threshold"]; original.strategy = "User's approach";
    const before = structuredClone(original), plan = researchTemplate(original, template.id, "reviewer");
    assert.deepEqual(original, before); assert.equal(plan.objective, before.objective);
    assert.deepEqual(plan.criteria, before.criteria); assert.equal(plan.strategy, before.strategy);
    assert.equal(dependencyStages(plan.tasks).unresolved.length, 0);
    assert.ok(plan.tasks.some(item => item.kind === "human" && item.assignee === "reviewer"));
    for (const item of plan.tasks) { assert.equal(item.due, null); assert.deepEqual(item.resources, {}); assert.equal(item.state, undefined); }
    assert.throws(() => researchTemplate(plan, template.id, "reviewer"), /unchanged/);
  }
});

test("work map bounds rendering, filters across all tasks, and opens actual dependency details", () => {
  installFakeDOM();
  const root = document.createElement("div"), plan = emptyPlan();
  plan.tasks = Array.from({length:1000}, (_,i) => task(`Task ${i}`, i ? [`Task ${i-1}`] : []));
  mountResearchMap(root, plan, observation());
  assert.equal(root.querySelectorAll(".research-task-card").length, 40);
  const search = root.querySelector("input"); search.value = "Task 999"; search.dispatch("input");
  assert.equal(root.querySelectorAll(".research-task-card").length, 1);
  root.querySelectorAll(".research-task-card")[0].dispatch("click");
  const inspector = root.querySelector(".research-task-inspector");
  assert.equal(inspector.hidden, false); assert.match(textOf(inspector), /Task 998/);
  assert.match(textOf(root), /1–1 of 1 tasks/);
});

test("scientific prose becomes semantic headings, lists and tables without executing markup", () => {
  installFakeDOM(); const root = document.createElement("div");
  renderScientificAnswer(root, "## Findings\n\n- Uncertain\n- Reproduce\n\n| Method | Value |\n|---|---|\n| A | 0.001 ± 0.002 |\n| B | <script>attack()</script> |", renderInline);
  assert.equal(root.querySelectorAll("h4").length, 1); assert.equal(root.querySelectorAll("li").length, 2);
  assert.equal(root.querySelectorAll("table").length, 1); assert.equal(root.querySelectorAll("script").length, 0);
  assert.match(textOf(root), /0\.001 ± 0\.002/); assert.match(textOf(root), /<script>attack\(\)<\/script>/);
});

test("long response tables paginate without dropping rows or silently truncating wide data", () => {
  installFakeDOM(); const root = document.createElement("div");
  renderScientificAnswer(root, "| Sample | Value |\n|---|---|\n" + Array.from({length:101},(_,i)=>`| S${i} | ${i / 1000} |`).join("\n"), renderInline);
  assert.equal(root.querySelectorAll("td").length, 100);
  root.querySelectorAll("button").find(button => button.textContent === "Next rows").dispatch("click");
  assert.match(textOf(root), /Rows 51–100 of 101/);
  root.querySelectorAll("button").find(button => button.textContent === "Next rows").dispatch("click");
  assert.equal(root.querySelectorAll("td").length, 2); assert.match(textOf(root), /S100/);
  renderScientificAnswer(root, "| A | B |\n|---|---|\n| 1 | 2 | 999 |", renderInline);
  assert.equal(root.querySelectorAll("table").length, 0); assert.match(textOf(root), /999/);
});

test("numbered research steps retain their original starting number", () => {
  installFakeDOM(); const root = document.createElement("div");
  renderScientificAnswer(root, "## Reproduction\n\n5. Calibrate\n6. Measure", renderInline);
  assert.equal(root.querySelector("ol").getAttribute("start"), "5");
});

// Found on 2026-10-01: an answer's "Open items" task list came out as "[ ] Culvert jetting completed and signed off".
test("a task list's items are drawn with their boxes, their state said, and no bullets beside them", () => {
  installFakeDOM();
  const root = document.createElement("div");
  renderScientificAnswer(root, "## Open items\n\n- [ ] West-pump demand at 12 mm\n- [x] Culvert jetting booked\n- [ ] Contingency plan", renderInline);
  const list = root.querySelector("ul");
  assert.ok(list.classList.contains("task-list"));
  const rows = list.children;
  assert.equal(rows.length, 3);
  assert.equal(rows[0].dataset.done, "false");
  assert.equal(rows[1].dataset.done, "true");
  assert.equal(rows[0].querySelector(".task-box").textContent, "☐");
  assert.equal(rows[1].querySelector(".task-box").textContent, "☑");
  assert.match(textOf(rows[1]), /Done:\s+Culvert jetting booked/);
  assert.doesNotMatch(textOf(list), /\[ \]|\[x\]/, "no brackets left");
  // A list that only mentions brackets is left alone.
  const plain = document.createElement("div");
  renderScientificAnswer(plain, "- Use [x] to mark a box\n- Nothing else", renderInline);
  assert.equal(plain.querySelector("ul").classList.contains("task-list"), false);
});
