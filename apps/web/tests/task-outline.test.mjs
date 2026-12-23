import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const {
  BRANCH_STATUS_MEANING,
  branchDefects,
  mountTaskOutline,
  readBranches,
  refusedBranches,
  tally,
} = await import("../dist/src/task-outline.js");
const { SelectionBus } = await import("../dist/src/selection.js");

/*
 * The task outline, checked on the two things it can get wrong.
 *
 * The first is the pair `gap` and `unexamined`, which a display is forever tempted to merge because
 * both of them mean "no evidence here". They are opposite findings — one is finished work with a
 * negative result, the other is work nobody has started — and a reader who cannot tell them apart
 * either re-derives a known negative or signs off on a branch nobody has looked at.
 *
 * The second is the wizard. Every assertion below about a button being enabled is really an assertion
 * that the view is not claiming to know what order the work happens in.
 */

function textOf(node) {
  if (!node || typeof node !== "object") return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  return [own, ...(node.children ?? []).map(textOf)].join(" ");
}

function classesUnder(node, wanted) {
  const found = [];
  const visit = (item) => {
    if (String(item?.className ?? "").split(/\s+/).includes(wanted)) found.push(item);
    for (const child of item?.children ?? []) visit(child);
  };
  visit(node);
  return found;
}

function mount(branches, options = {}) {
  const host = document.createElement("div");
  const bus = options.bus ?? new SelectionBus();
  const published = [];
  bus.subscribe((selection, origin) => published.push({ selection, origin }));
  const handle = mountTaskOutline(
    host,
    branches,
    {
      instanceID: "task-outline-under-test",
      params: {},
      // `??` would turn a deliberate `run: null` back into a run, which is exactly the distinction
      // two of these tests are about.
      run: "run" in options ? options.run : { runID: "run-1" },
      bus,
      setParams() {},
      reveal() {},
    },
    options.options ?? {},
  );
  return { host, handle, bus, published, text: () => textOf(host) };
}

const branch = (over = {}) => ({
  branchID: "b-1",
  label: "Is the seal continuous over the crest?",
  status: "evidence",
  evidenceIDs: ["call-7"],
  claimID: "claim-2",
  note: "two wells and a seismic amplitude conformance",
  ...over,
});

/* ---------------------------------------------------------------------------------- the reading */

test("an outline is read from its wrapper or from the array alone", () => {
  assert.equal(readBranches({ branches: [branch()] }).length, 1);
  assert.equal(readBranches([branch()]).length, 1);
  assert.deepEqual(readBranches("branches"), []);
  assert.deepEqual(readBranches({}), []);
});

test("a branch with no status is refused rather than called unexamined", () => {
  /*
   * The most dangerous default available here. `unexamined` is a finding — it says somebody checked
   * and nobody had looked — so giving it to a record that merely forgot to say puts a manufactured
   * negative in front of a reader. The branch is refused, and the refusal is counted and shown.
   */
  const raw = { branches: [branch(), branch({ branchID: "b-2", status: undefined })] };
  const branches = readBranches(raw);
  assert.equal(branches.length, 1);
  assert.equal(refusedBranches(raw, branches), 1);

  const outline = mount(branches, { options: { refused: 1 } });
  assert.match(outline.text(), /1 REFUSED/);
  assert.match(outline.text(), /no status the outline recognises/);
});

test("a status word the outline does not know is not talked into one it does", () => {
  assert.deepEqual(readBranches([branch({ status: "in-progress" })]), []);
  assert.deepEqual(readBranches([branch({ status: "EVIDENCE" })]), [], "and it is not case-folded into one");
});

test("a branch with no label is refused, because a blank row is not navigable", () => {
  assert.deepEqual(readBranches([branch({ label: "", name: undefined })]), []);
});

/* ------------------------------------------------------------------ gap is not unexamined */

test("a gap and an unexamined branch never read the same", () => {
  const outline = mount(
    readBranches([
      branch({ branchID: "gap", label: "Charge timing", status: "gap", evidenceIDs: [], note: "no basin model exists for this kitchen" }),
      branch({ branchID: "unexamined", label: "Fault seal", status: "unexamined", evidenceIDs: undefined, note: undefined }),
    ]),
  );
  const rows = outline.host.querySelectorAll(".task-outline-branch");
  const gap = textOf(rows.find((row) => row.dataset.branchId === "gap"));
  const unexamined = textOf(rows.find((row) => row.dataset.branchId === "unexamined"));

  assert.match(gap, /GAP/);
  assert.match(unexamined, /UNEXAMINED/);
  assert.match(gap, /somebody looked and there is a hole here/);
  assert.match(unexamined, /nobody has looked here yet/);
  assert.notEqual(BRANCH_STATUS_MEANING.gap, BRANCH_STATUS_MEANING.unexamined);
  assert.equal(classesUnder(outline.host, "task-outline-status-gap").length, 1);
  assert.equal(classesUnder(outline.host, "task-outline-status-unexamined").length, 1);
});

test("the four meanings are four sentences, so none of them can stand for another", () => {
  assert.equal(new Set(Object.values(BRANCH_STATUS_MEANING)).size, 4);
});

/* --------------------------------------------------------------------------- evidence, or not */

test("no evidence field and an empty evidence list are different answers", () => {
  /*
   * `null` is a record that never said whether there is evidence. `[]` is a record that has the field
   * and nothing in it, which is somebody having looked. Rendering both as "no evidence" throws away
   * the only thing that says whether looking again is worth an hour.
   */
  const unrecorded = readBranches([branch({ branchID: "a", status: "unexamined", evidenceIDs: undefined, note: "x" })])[0];
  const searched = readBranches([branch({ branchID: "b", status: "gap", evidenceIDs: [], note: "the log stops above the interval" })])[0];
  assert.equal(unrecorded.evidenceIDs, null);
  assert.deepEqual(searched.evidenceIDs, []);

  const outline = mount([unrecorded, searched]);
  const text = outline.text();
  assert.match(text, /NOT RECORDED/);
  assert.match(text, /nobody said whether there is any/);
  assert.match(text, /NONE ATTACHED/);
  assert.match(text, /has an evidence list and nothing is in it/);
});

test("evidence ids are shown as ids, not as links to a chain they were never said to be in", () => {
  const outline = mount(readBranches([branch({ evidenceIDs: ["artifact-99"] })]));
  assert.match(outline.text(), /artifact-99/);
  const line = outline.host.querySelector(".task-outline-evidence");
  assert.equal(line.querySelectorAll("button").length, 0);
});

/* ------------------------------------------------------------------------- self-contradiction */

test("a branch that says evidence and names none is marked, not ticked", () => {
  /*
   * A green mark over an unbacked claim is the one collapse this outline cannot afford: it renders as
   * a settled branch, and nothing else on the screen would say the settlement rests on nothing.
   */
  const empty = readBranches([branch({ evidenceIDs: [] })])[0];
  const absent = readBranches([branch({ evidenceIDs: undefined })])[0];
  assert.match(branchDefects(empty).join(" "), /evidence list is empty/);
  assert.match(branchDefects(absent).join(" "), /no evidence field at all/);

  const outline = mount([empty]);
  assert.equal(classesUnder(outline.host, "wb-chip-good").length, 0, "no green over a contradiction");
  assert.match(outline.text(), /CONTRADICTS ITSELF/);
});

test("a branch with real evidence keeps its mark", () => {
  const outline = mount(readBranches([branch()]));
  assert.deepEqual(branchDefects(readBranches([branch()])[0]), []);
  assert.equal(classesUnder(outline.host, "wb-chip-good").length, 1);
  assert.equal(classesUnder(outline.host, "task-outline-defect").length, 0);
});

test("an unexamined branch that names evidence is contradicting itself", () => {
  const item = readBranches([branch({ status: "unexamined", evidenceIDs: ["call-7"] })])[0];
  assert.match(branchDefects(item).join(" "), /says unexamined, and names 1 piece of evidence/);
});

test("a gap that does not say what is missing cannot be acted on, and says so", () => {
  const item = readBranches([branch({ status: "gap", evidenceIDs: [], note: undefined })])[0];
  assert.match(branchDefects(item).join(" "), /does not say what is missing/);
});

test("a modelled branch that does not name its model is marked", () => {
  const item = readBranches([branch({ status: "modelled", note: undefined })])[0];
  assert.match(branchDefects(item).join(" "), /does not name the model/);
});

/* ------------------------------------------------------------------------------ not a wizard */

test("every branch is reachable, at every depth, whatever state anything else is in", () => {
  /*
   * The requirement, asserted rather than asserted-in-prose. An assessment is re-entered dozens of
   * times out of order as evidence arrives; a view that locks a branch behind the one above it is
   * claiming an order that this work does not have.
   */
  const branches = readBranches([
    branch({
      branchID: "top",
      status: "unexamined",
      evidenceIDs: undefined,
      children: [
        branch({
          branchID: "middle",
          status: "gap",
          note: "no core over the interval",
          evidenceIDs: [],
          children: [branch({ branchID: "deep", status: "modelled", note: "1D compaction", claimID: "claim-9" })],
        }),
      ],
    }),
  ]);
  const outline = mount(branches);
  const rows = outline.host.querySelectorAll(".task-outline-row");
  assert.equal(rows.length, 3, "every level is drawn");
  for (const row of rows) {
    assert.notEqual(row.disabled, true, `${textOf(row)} is not reachable`);
    assert.equal(row.hasAttribute("disabled"), false);
  }
  assert.match(outline.text(), /Any branch can be opened at any time/);

  // and the deepest one, reached first, still moves the workspace
  rows.find((row) => row.dataset.branchId === "deep").dispatch("click");
  assert.deepEqual(outline.published[0].selection, { kind: "claim", claimID: "claim-9" });
});

test("clicking a branch publishes what it names, from this outline", () => {
  const outline = mount(readBranches([branch({ claimID: undefined, callID: "call-12" })]));
  outline.host.querySelector(".task-outline-row").dispatch("click");
  assert.deepEqual(outline.published[0].selection, { kind: "call", callID: "call-12" });
  assert.equal(outline.published[0].origin, "task-outline-under-test");
});

test("a branch that names nothing moves nothing, and says that before it is clicked", () => {
  /*
   * Publishing null would clear the workspace selection, which asserts that nothing is selected
   * anywhere — a claim a click on an unlinked branch is in no position to make. So it publishes
   * nothing, and the row carries the reason the rest of the screen did not move.
   */
  const outline = mount(readBranches([branch({ claimID: undefined })]));
  assert.match(outline.text(), /NOTHING TO OPEN/);
  assert.match(outline.text(), /names no call, claim, store item, region or time range/);
  outline.host.querySelector(".task-outline-row").dispatch("click");
  assert.equal(outline.published.length, 0);
  assert.equal(classesUnder(outline.host, "task-outline-row")[0].classList.contains("is-selected"), true);
});

test("an extent with no CRS does not become a place a branch can point at", () => {
  // Same rule the map holds to: four numbers without a CRS would be drawn somewhere, and somewhere is
  // not where it is.
  const placeable = readBranches([branch({ claimID: undefined, region: { bbox: [1, 2, 3, 4], crs: "EPSG:4326" } })])[0];
  const unplaceable = readBranches([branch({ claimID: undefined, region: { bbox: [1, 2, 3, 4] } })])[0];
  assert.deepEqual(placeable.selects, { kind: "region", bbox: [1, 2, 3, 4], crs: "EPSG:4326" });
  assert.equal(unplaceable.selects, null);
});

test("a half-written time range is not a time range", () => {
  const half = readBranches([branch({ claimID: undefined, timeRange: { startISO: "2026-01-01" } })])[0];
  assert.equal(half.selects, null);
  const whole = readBranches([
    branch({ claimID: undefined, timeRange: { startISO: "2026-01-01", endISO: "2026-02-01" } }),
  ])[0];
  assert.deepEqual(whole.selects, { kind: "timeRange", startISO: "2026-01-01", endISO: "2026-02-01" });
});

/* ----------------------------------------------------------------------------------- the shape */

test("children are read, and refused children are counted on their parent", () => {
  const branches = readBranches([
    branch({
      branchID: "top",
      children: [branch({ branchID: "ok" }), { label: "no status", evidenceIDs: [] }],
    }),
  ]);
  assert.equal(branches[0].children.length, 1);
  assert.equal(branches[0].refusedChildren, 1);
  assert.match(mount(branches).text(), /1 REFUSED/);
});

test("the tally counts every level, so a summary is not only the top of the tree", () => {
  const branches = readBranches([
    branch({
      branchID: "top",
      status: "gap",
      note: "x",
      evidenceIDs: [],
      children: [branch({ branchID: "kid", status: "unexamined", evidenceIDs: undefined })],
    }),
  ]);
  assert.deepEqual(tally(branches), { evidence: 0, gap: 1, modelled: 0, unexamined: 1 });
  assert.match(mount(branches).text(), /2 branches: 0 with evidence, 1 gap, 0 modelled, 1 unexamined/);
});

test("an outline that is too deep stops, and the branch says it stopped", () => {
  // A record deep enough to be a cycle would otherwise recurse until the stack goes, which reads to a
  // user as the application hanging rather than as a bad record.
  let nested = branch({ branchID: "leaf" });
  for (let depth = 0; depth < 12; depth += 1) nested = branch({ branchID: `d-${depth}`, children: [nested] });
  const [top] = readBranches([nested]);
  let node = top;
  let levels = 1;
  while (node.children.length > 0) { node = node.children[0]; levels += 1; }
  assert.equal(levels, 9, "eight levels of nesting, and the ninth refused");
  assert.equal(node.refusedChildren, 1, "and the branch that stopped says one child was not read");
});

/* -------------------------------------------------------------------------------- the mounting */

test("an empty outline says whether there is no run or no branches", () => {
  assert.match(mount([], { run: null }).text(), /No run is loaded/);
  assert.match(mount([]).text(), /This run declared no decision branches/);
});

test("the outline follows the workspace selection without rebuilding", () => {
  const branches = readBranches([
    branch({ branchID: "a", claimID: "claim-1" }),
    branch({ branchID: "b", claimID: "claim-2" }),
  ]);
  const outline = mount(branches);
  outline.handle.react({ kind: "claim", claimID: "claim-2" });
  const rows = outline.host.querySelectorAll(".task-outline-row");
  assert.equal(rows.find((r) => r.dataset.branchId === "a").classList.contains("is-linked"), false);
  assert.equal(rows.find((r) => r.dataset.branchId === "b").classList.contains("is-linked"), true);
  // the same element objects, so nothing the reader had open was thrown away
  assert.equal(outline.host.querySelectorAll(".task-outline-row")[0], rows[0]);
});

test("update swaps the outline and destroy takes it off the page", () => {
  const outline = mount(readBranches([branch({ label: "Seal" })]));
  assert.match(outline.text(), /Seal/);
  outline.handle.update(readBranches([branch({ branchID: "b-2", label: "Charge", status: "gap", note: "no kitchen model" })]));
  assert.doesNotMatch(outline.text(), /Seal/);
  assert.match(outline.text(), /Charge/);
  outline.handle.destroy();
  assert.equal(outline.host.children.length, 0);
});
