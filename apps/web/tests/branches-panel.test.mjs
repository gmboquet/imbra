import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { branchesPanel } = await import("../dist/src/panel-branches.js");
const { readBranches, compareBranches } = await import("../dist/src/branch-store.js");
const { SelectionBus } = await import("../dist/src/selection.js");

function textOf(node) {
  if (node === undefined || node === null) return "";
  const own = node.textContent ?? "";
  return [own, ...(node.children ?? []).map(textOf)].join(" ");
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function mount({ selection = null, routes = {}, problemID = "case-penobscot" } = {}) {
  const body = document.createElement("div");
  const bus = new SelectionBus();
  if (selection !== null) bus.publish(selection, "test");
  const handle = branchesPanel.mount(body, {
    instanceID: "branches-under-test",
    params: { branches: routes, problemID },
    run: null,
    bus,
    setParams() {},
    reveal() {},
  });
  return { body, handle, bus };
}

const button = (body) => (body.querySelectorAll?.("button") ?? []).find((b) => b.className?.includes("wb-button"));
const region = (revision) => ({
  kind: "region", bbox: [1, 2, 3, 4], crs: "EPSG:4326",
  source: { artifactID: "case-penobscot", revision, through: [] },
});
const record = (over = {}) => ({
  branchId: "b1", label: "channel, not a fault", parentId: null, problemId: "case-penobscot",
  snapshot: { snapshotId: "knowledge-1", at: "2026-09-14T00:00:00Z" }, changes: [], createdAt: "",
  standing: { standing: "current", now: { snapshotId: "knowledge-1", at: null }, because: "still on it" },
  ...over,
});

test("a gateway with no branch route says so, rather than showing an empty list", async () => {
  /*
   * "This workspace cannot record alternatives" and "no alternatives have been taken" are different
   * statements. Showing the second for the first is how a missing capability reads as a finding.
   */
  const { body } = mount({ routes: {} });
  await settle();
  assert.match(textOf(body), /cannot record alternatives/);
  assert.doesNotMatch(textOf(body), /No alternatives recorded/);
});

test("standing is shown as the daemon reported it, not recomputed here", async () => {
  const { body } = mount({
    routes: { list: async () => ({ branches: [record({ standing: { standing: "behind", now: { snapshotId: "knowledge-9", at: null }, because: "moved to knowledge-9" } })] }) },
  });
  await settle();
  assert.match(textOf(body), /evidence moved on/);
});

test("a branch the daemon sent no standing for does not get one invented", async () => {
  const { body } = mount({ routes: { list: async () => ({ branches: [record({ standing: undefined })] }) } });
  await settle();
  const text = textOf(body);
  assert.doesNotMatch(text, /current|evidence moved on|standing unknown/);
});

test("taking an alternative sends no snapshot: the daemon pins it", async () => {
  /*
   * The whole reason the route is a POST to the daemon rather than a local write. A client holding a
   * stale case record would pin a revision the workspace had already moved past.
   */
  const sent = [];
  const { body } = mount({
    selection: region("D0"),
    routes: { list: async () => ({ branches: [] }), take: async (input) => { sent.push(input); return { branch: record() }; } },
  });
  await settle();
  body.querySelectorAll("input")[0].value = "channel, not a fault";
  button(body).dispatch("click");
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].label, "channel, not a fault");
  assert.equal("snapshot" in sent[0], false, "no snapshot may travel from the client");
  assert.equal(sent[0].problemId, "case-penobscot");
});

test("with nothing selected, taking is refused and the reason says so", async () => {
  const { body } = mount({ routes: { list: async () => ({ branches: [] }), take: async () => ({ branch: record() }) } });
  await settle();
  assert.equal(button(body).disabled, true);
  assert.match(textOf(body), /Select something first/);
});

test("a selection that does not state its source is refused for a different reason", async () => {
  const { body } = mount({
    selection: { kind: "region", bbox: [1, 2, 3, 4], crs: "EPSG:4326" },
    routes: { list: async () => ({ branches: [] }), take: async () => ({ branch: record() }) },
  });
  await settle();
  assert.match(textOf(body), /does not say which revision/);
  assert.doesNotMatch(textOf(body), /Select something first/);
});

test("a read that fails says why, rather than reading as an empty workspace", async () => {
  const { body, handle } = mount({ routes: { list: async () => { throw new Error("connection refused"); } } });
  await settle();
  assert.match(textOf(body), /could not be read/);
  assert.match(textOf(body), /connection refused/);
  assert.match(handle.subtitle(), /connection refused/);
});

test("a failed branch write cannot retain a successful count in the panel title", async () => {
  const {body,handle}=mount({selection:region("D0"),routes:{list:async()=>({branches:[record()]}),take:async()=>{throw new Error("write refused");}}});
  await settle();assert.match(handle.subtitle(),/1/);
  body.querySelectorAll("input")[0].value="second interpretation";button(body).dispatch("click");
  await settle();assert.match(handle.subtitle(),/write refused/);
});

/* ---------------------------------------------------------------------------- reading and comparing */

test("an unreadable record is dropped, never repaired", () => {
  const branches = readBranches({ branches: [record(), { label: "no id" }, { branchId: "x" }, "not an object"] });
  assert.deepEqual(branches.map((b) => b.branchID), ["b1"]);
});

test("two branches pinned to different snapshots are not a controlled comparison", () => {
  const left = readBranches({ branches: [record({ branchId: "a" })] })[0];
  const right = readBranches({ branches: [record({ branchId: "b", snapshot: { snapshotId: "knowledge-9", at: null } })] })[0];
  const comparison = compareBranches(left, right);
  assert.equal(comparison.matched, false);
  assert.equal(comparison.sameSnapshot, false);
});

test("an unpinned branch never counts as agreeing with a pinned one", () => {
  const left = readBranches({ branches: [record({ branchId: "a" })] })[0];
  const right = readBranches({ branches: [record({ branchId: "b", snapshot: {} })] })[0];
  assert.equal(compareBranches(left, right).matched, false);
});

test("branches of different cases are never matched", () => {
  const left = readBranches({ branches: [record({ branchId: "a" })] })[0];
  const right = readBranches({ branches: [record({ branchId: "b", problemId: "case-other" })] })[0];
  const comparison = compareBranches(left, right);
  assert.equal(comparison.sameProblem, false);
  assert.equal(comparison.matched, false);
});

test("the panel definition is what the dock expects", () => {
  assert.equal(branchesPanel.type, "branches");
  assert.deepEqual(branchesPanel.expresses, ["call", "claim", "kbItem", "region", "timeRange"]);
});
