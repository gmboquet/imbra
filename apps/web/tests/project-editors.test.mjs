import { answerProjectQuestion } from "./project-question-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

// Both editors run in one page and share its window, so they share a real event target.
const bus = new EventTarget();
globalThis.window = globalThis.window ?? {};
window.addEventListener = bus.addEventListener.bind(bus);
window.removeEventListener = bus.removeEventListener.bind(bus);
window.dispatchEvent = bus.dispatchEvent.bind(bus);

const { projectPanel } = await import("../dist/src/panel-project.js");
const { conversationScope, indexKey, projectKey, readIndex } = await import("../dist/src/project-store.js");

const CONVERSATION = "conv-test";
const SCOPE = conversationScope("ws", CONVERSATION);

/*
 * Two editors on one portfolio.
 *
 * The Projects view mounts a project editor, and the dock can hold a second — the Project preset, or
 * any layout that includes it. Each read the project list and the open project once, at mount, and
 * each `save` wrote its own copy back. So a project made in one was dropped from the list by the next
 * save in the other, its record still in storage and reachable from nowhere; and a rename in one was
 * undone by an unrelated edit in the other. Nothing mounted two editors before this file.
 */
const editor = () => {
  const body = document.createElement("div");
  let params = { conversationId: CONVERSATION, project: { view: { tasks: [], budget: [], principals: [], team: [] }, workspace: "ws", principalID: "me", modalities: [] } };
  const context = {
    instanceID: "p",
    get params() { return params; },
    run: null,
    bus: { publish() {}, subscribe() { return () => {}; }, selection: null },
    setParams(next) { params = next; },
    reveal() {},
  };
  return { body, handle: projectPanel.mount(body, context) };
};

const everything = (node) => [node, ...(node.children ?? []).flatMap(everything)];
const projectAnswers = [];
const press = (on, text) => {
  const button = everything(on.body).find((n) => n.tagName === "button" && n.textContent.trim() === text);
  assert.ok(button, `no "${text}" button`);
  for (const handler of button.listeners.get("click") ?? []) handler({ preventDefault() {} });
  if (["new", "rename"].includes(text)) answerProjectQuestion(on.body, projectAnswers.shift());
};

test("a project made in one editor is not dropped by a save in the other", () => {
  localStorage.clear();
  const dock = editor();
  const projects = editor();
  projectAnswers.push("Seismic reprocessing");
  press(dock, "new");
  projectAnswers.push("Well-tie report");
  press(projects, "new");
  const listed = readIndex(localStorage.getItem(indexKey(SCOPE))).map((item) => item.name).sort();
  assert.deepEqual(listed, ["Seismic reprocessing", "Well-tie report"],
    "the second editor's save wrote a list read before the first project existed");
});

test("a rename in one editor survives an unrelated save in the other", () => {
  localStorage.clear();
  const dock = editor();
  projectAnswers.push("Original");
  press(dock, "new");
  const projects = editor();
  projectAnswers.push("Renamed in the dock");
  press(dock, "rename");
  const id = readIndex(localStorage.getItem(indexKey(SCOPE)))[0].projectID;

  // Any save from the other editor writes its whole copy; archiving does not touch the name.
  press(projects, "archive");

  const stored = JSON.parse(localStorage.getItem(projectKey(SCOPE, id)));
  assert.equal(stored.name, "Renamed in the dock", "the other editor wrote its stale copy over the rename");
  assert.notEqual(stored.archivedAt, null, "and its own edit still landed");
});

test("a project another tab added is kept when this tab saves", () => {
  /*
   * Why the save merges as well as the editors listening. `PROJECT_SAVED` is a same-page event, and a
   * second browser tab writes the same storage without sending it — so an editor's list can be stale
   * with nothing to tell it, and writing that list back would drop what the other tab made.
   */
  localStorage.clear();
  const here = editor();
  projectAnswers.push("Made here");
  press(here, "new");

  // Another tab adds a project straight to storage, as the other tab's own save would.
  const list = readIndex(localStorage.getItem(indexKey(SCOPE)));
  localStorage.setItem(indexKey(SCOPE), JSON.stringify([...list,
    { projectID: "project-elsewhere", name: "Made in another tab", createdAt: "2026-09-13T00:00:00Z", archivedAt: null }]));

  projectAnswers.push("Renamed here");
  press(here, "rename");

  const names = readIndex(localStorage.getItem(indexKey(SCOPE))).map((item) => item.name).sort();
  assert.deepEqual(names, ["Made in another tab", "Renamed here"],
    "this tab's save wrote back a list that did not have the other tab's project in it");
});

/* ------------------------------------------------------------------ changes start from what is stored */

const tab = (on, name) => {
  const node = everything(on.body).find((n) => n.getAttribute?.("role") === "tab" && n.textContent === name);
  assert.ok(node, `no ${name} tab`);
  for (const handler of node.listeners.get("click") ?? []) handler({});
};
const add = (on, placeholder, text) => {
  const field = everything(on.body).find((n) => n.tagName === "input" && n.placeholder === placeholder);
  assert.ok(field, `no "${placeholder}" field`);
  field.value = text;
  const form = field.parentElement;
  for (const handler of form.listeners.get("submit") ?? []) handler({ preventDefault() {} });
};
const storedProject = () => {
  const id = readIndex(localStorage.getItem(indexKey(SCOPE)))[0].projectID;
  return JSON.parse(localStorage.getItem(projectKey(SCOPE, id)));
};

test("undoing a removal puts back what was removed, not the whole project as it was", () => {
  /*
   * Undo restored a copy of the entire project taken before the removal. Editor A removes a task,
   * editor B renames the project, A presses undo — and the rename was reverted along with the removal.
   */
  localStorage.clear();
  const a = editor();
  projectAnswers.push("P");
  press(a, "new");
  tab(a, "plan");
  add(a, "task title", "fetch the DEM");
  add(a, "task title", "fuse grids");
  press(a, "Board"); // Gantt is the Plan tab's default now; removing a task is a Board-view action.
  const b = editor();

  const removeFirst = () => {
    const row = everything(a.body).find((n) => n.tagName === "button" && n.textContent === "remove");
    for (const handler of row.listeners.get("click") ?? []) handler({});
  };
  removeFirst();
  assert.deepEqual(storedProject().tasks.map((t) => t.title), ["fuse grids"]);

  projectAnswers.push("Renamed in B");
  press(b, "rename");
  press(a, "undo");
  const after = storedProject();
  assert.equal(after.name, "Renamed in B", "undo wrote back the name from before the other editor's rename");
  assert.deepEqual(after.tasks.map((t) => t.title), ["fetch the DEM", "fuse grids"], "the task did not come back in its place");
});

test("restoring an archived project keeps what was edited elsewhere after it", () => {
  /*
   * Archiving now goes through the revision log (`commit`), not the panel's one transient `undo`
   * closure — so the way back is the sidebar's Archived list, not an "undo" button that no longer
   * appears once the editor has closed the project. The property under test is unchanged: restoring
   * reads what is stored *now*, not a snapshot from before the archive, so a second editor's edit made
   * after the archive survives.
   */
  localStorage.clear();
  const a = editor();
  projectAnswers.push("P");
  press(a, "new");
  const b = editor();
  press(a, "archive");
  // The other editor still has the project open, and edits it.
  tab(b, "plan");
  add(b, "task title", "added after the archive");
  press(a, "restore");
  const after = storedProject();
  assert.equal(after.archivedAt, null);
  assert.deepEqual(after.tasks.map((t) => t.title), ["added after the archive"], "restoring the archive threw away a later edit");
});

test("a change in a tab that heard nothing about another tab's save still keeps it", () => {
  /*
   * A second browser tab writes the same storage and sends no same-page event. Tab 1 renames, tab 2
   * adds a task, and the record reverted to the old name — tab 2 wrote its in-memory copy whole.
   */
  localStorage.clear();
  const here = editor();
  projectAnswers.push("P");
  press(here, "new");
  // The other tab's rename, written straight to storage as that tab's own save would write it.
  const record = storedProject();
  localStorage.setItem(projectKey(SCOPE, record.projectID), JSON.stringify({ ...record, name: "Renamed in the other tab" }));

  tab(here, "plan");
  add(here, "task title", "added in this tab");
  const after = storedProject();
  assert.equal(after.name, "Renamed in the other tab", "this tab wrote back a copy from before the other tab's rename");
  assert.deepEqual(after.tasks.map((t) => t.title), ["added in this tab"]);
});

test("every removal's undo puts back only its own item, beside another editor's rename", () => {
  const cases = [
    { tab: "spec", field: "add a criterion", text: "porosity above 12%", list: (p) => p.spec.criteria.map((c) => c.text.text ?? c.text) },
    { tab: "data", field: "name · format · where", text: "density log · las · /data/logs", list: (p) => p.inputs.map((i) => i.name) },
    { tab: "timeline", field: "milestone · YYYY-MM-DD", text: "tie wells · 2026-10-15", list: (p) => p.milestones.map((m) => m.name) },
  ];
  for (const one of cases) {
    localStorage.clear();
    const a = editor();
    projectAnswers.push("P");
    press(a, "new");
    tab(a, one.tab);
    add(a, one.field, one.text);
    const before = one.list(storedProject());
    assert.equal(before.length, 1, `${one.tab}: nothing was added, so nothing is tested`);
    const b = editor();
    const remove = everything(a.body).find((n) => n.tagName === "button" && n.textContent === "remove");
    assert.ok(remove, `${one.tab}: no remove button`);
    for (const handler of remove.listeners.get("click") ?? []) handler({});
    assert.equal(one.list(storedProject()).length, 0, `${one.tab}: the removal did not land`);
    projectAnswers.push("Renamed in B");
    press(b, "rename");
    press(a, "undo");
    const after = storedProject();
    assert.equal(after.name, "Renamed in B", `${one.tab}: undo reverted the other editor's rename`);
    assert.deepEqual(one.list(after), before, `${one.tab}: undo did not put the item back`);
  }
});
