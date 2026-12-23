import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { mountKnowledgeExplorer } = await import("../dist/src/panel-explorer.js");
const { claimsToItems, tasksToItems } = await import("../dist/src/knowledge-explorer.js");

/*
 * Found on 2026-09-29 walking Info › Files: "Timeline" was a task schedule, not a chronology, sitting beside
 * "Over time" in every workspace and always empty here (tasks come only from projects, withheld from this
 * release); under its "Nothing is scheduled yet" the bar said "518 shown · Select all shown" about a list
 * that was not on screen, and it said the same under By topic and By link, which list other things.
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const text = (node) => every(node).map((n) => n.textContent ?? "").join(" ");
const tabs = (root) => every(root).filter((n) => n.className === "kx-view").map((n) => n.textContent);
const tab = (root, label) => every(root).find((n) => n.className === "kx-view" && n.textContent === label);
const bar = (root) => every(root).find((n) => n.className === "kx-selection");

const claims = claimsToItems([
  { claim_id: "c1", statement: "K-12 was dry on 28 September.", state: "asserted", confidence: 0.9, evidence_ids: [], source_path: "/data/notes/k12.md" },
  { claim_id: "c2", statement: "K-7 flowed at 2.4 L/s.", state: "asserted", confidence: 0.9, evidence_ids: [], source_path: "/data/notes/k7.md" },
]);
const tasks = tasksToItems([{ taskId: "t1", title: "Re-survey K-12", confidence: "estimated", estimate: { hours: 2 } }]);

function mount(items, extra = {}) {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const handle = mountKnowledgeExplorer(root, { items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {}, ...extra });
  return { root, handle };
}

test("the task schedule is offered only where there are tasks, and is not called a timeline", () => {
  const without = mount(claims);
  assert.ok(tabs(without.root).includes("Over time"));
  assert.ok(!tabs(without.root).includes("Schedule"), "no tasks, no schedule to open");
  assert.ok(!tabs(without.root).includes("Timeline"));
  without.handle.destroy();

  const withTasks = mount([...claims, ...tasks]);
  assert.deepEqual(tabs(withTasks.root).slice(0, 4), ["By source", "By content", "Over time", "Schedule"]);
  withTasks.handle.destroy();
});

test("the bar counts what the open view lists, and offers nothing to select where nothing is listed", () => {
  const { root, handle } = mount([...claims, ...tasks], {
    topicsOf: async () => ({ topics: [], exemplars: {}, clustered: 0, available: 0, because: "Nothing to group." }),
    graphOf: async () => ({ nodes: [], edges: [], counts: { nodes: 0, edges: 0, files: 0, parts: 0, unread: 0, issues: 0 }, complete: true }),
  });
  assert.equal(bar(root).hidden, false);
  assert.match(text(bar(root)), /3 shown/);
  assert.match(text(bar(root)), /Select all shown/);

  tab(root, "Schedule").dispatch("click");
  assert.match(text(bar(root)), /1 shown/, "the schedule counts its tasks, not the whole index");

  for (const label of ["By topic", "By link"]) {
    tab(root, label).dispatch("click");
    assert.equal(bar(root).hidden, true, `${label} lists groups and links, not the index`);
  }
  tab(root, "By person").dispatch("click");
  assert.equal(bar(root).hidden, true, "nobody listed, nothing to select");
  assert.doesNotMatch(text(root), /0 shown/);
  handle.destroy();
});

test("the drop hint is what an empty pane says, not a line under a full one", () => {
  const full = mount(claims);
  assert.doesNotMatch(text(full.root), /Drop files or a folder anywhere on this pane/);
  full.handle.destroy();

  const empty = mount([]);
  assert.match(text(empty.root), /Drop files or a folder anywhere on this pane/);
  assert.doesNotMatch(text(empty.root), /Clear the search/, "nothing was searched or filtered");
  empty.handle.destroy();
});

/*
 * Found on 2026-09-29 at 1024px: until a row was chosen, the detail pane held one sentence and 40% of the
 * width, and every row beside it wrapped onto two lines.
 */
test("the detail pane is drawn once a row is chosen, and the list has the width until then", () => {
  const { root, handle } = mount(claims);
  const body = every(root).find((n) => n.className === "kx-body");
  assert.equal(body.dataset.detail, "none");
  assert.doesNotMatch(text(root), /Choose something to see where it came from/);
  tab(root, "By content").dispatch("click");
  const row = every(root).find((n) => n.className === "kx-open" && /K-7 flowed/.test(text(n)));
  row.dispatch("click");
  assert.equal(body.dataset.detail, undefined, "a chosen row opens the pane");
  assert.match(text(every(root).find((n) => n.className === "kx-detail")), /K-7 flowed at 2\.4 L\/s\./);
  handle.destroy();
});

/*
 * Found on 2026-09-30: By link printed the graph's own values under each claim -- "text · read as unread",
 * "read as native_only" -- where the rest of the pane says a claim's basis in words.
 */
test("By link says how each claim came to be known in words, not the graph's values", async () => {
  const node = (id, reading) => ({ id, kind: "knowledge", label: `Claim ${id}`, modality: "text", availability: "held", reading, detail: "" });
  const { root, handle } = mount(claims, {
    graphOf: async () => ({ nodes: [node("a", "unread"), node("b", "native_only"), node("c", "indexed")], edges: [],
      counts: { nodes: 3, edges: 0, files: 0, parts: 0, unread: 1, issues: 0 }, complete: true }),
  });
  tab(root, "By link").dispatch("click");
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  const shown = text(root);
  assert.doesNotMatch(shown, /read as (?:unread|native_only|indexed)/);
  assert.match(shown, /text · Said in an earlier reply and kept without being checked/);
  assert.match(shown, /text · A model's description of a picture, a recording or a video/);
  assert.match(shown, /text · Read from the file's own bytes/);
  handle.destroy();
});
