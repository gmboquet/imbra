import assert from "node:assert/strict";
import test from "node:test";
import { migrateLocalPlan } from "../dist/src/plan-migration.js";
import { emptyProject } from "../dist/src/project-store.js";

function local() {
  const project = emptyProject("Research", "2026-09-08T00:00:00Z");
  project.spec.objective = { text: "Check the evidence", by: { kind: "model", name: "drafting-model" }, at: "2026-09-08T00:00:00Z", fromDraftID: "draft-1" };
  project.milestones = [{ milestoneID: "old / milestone", name: "Review", dueISO: "2026-10-01T12:00:00Z", state: "met", note: null }];
  project.tasks = [
    { taskID: "old ! first", title: "Inspect", dependsOn: [], assignedTo: [{ memberID: "model-a", nameAtAssignment: "Model A", at: "2026-09-08T00:00:00Z" }], estimate: { hours: 1, tokens: 14.2 }, milestoneID: "old / milestone", state: "done", carriedOutBy: ["unverified-run"], note: "Check the raw readings" },
    { taskID: "old ! second", title: "Review", dependsOn: ["old ! first"], assignedTo: [], estimate: { hours: null, tokens: null }, milestoneID: null, state: "running", carriedOutBy: [], note: null },
  ];
  project.inputs = [{ inputID: "source", name: "source", modality: "table", format: "csv", where: "/private/local-source.csv", approximateBytes: null, note: null }];
  project.intent.external = [{ resourceID: "compute", name: "Compute", kind: "gpu", units: "hours", allowance: 100, used: 50, usedFrom: "measured", note: null }];
  return project;
}

test("migration remaps dependency IDs and preserves editorial provenance without inventing execution", () => {
  const source = local(), before = structuredClone(source), plan = migrateLocalPlan(source);
  assert.deepEqual(source, before, "the local draft remains unchanged");
  assert.deepEqual(plan.tasks[1].dependencies, [plan.tasks[0].id]);
  assert.equal(plan.tasks[0].milestone, plan.milestones[0].id);
  assert.equal(plan.milestones[0].due, "2026-10-01");
  assert.deepEqual(plan.tasks[0].resources, { tokens: 15, wall_seconds: 3600000 });
  assert.deepEqual(plan.tasks[1].resources, {}, "unknown estimates stay unknown");
  assert.equal(plan.tasks[0].assignee, null, "legacy routing labels are not authority grants");
  assert.equal(plan.tasks[0].state, undefined, "local completion is not a runtime receipt");
  assert.deepEqual(plan.sources, [], "a local path is not an admitted artifact reference");
  assert.doesNotMatch(JSON.stringify(plan), /private\/local-source|unverified-run|"used":50/);
  assert.equal(plan.extensions["imbra.app:migration"].objective_authorship.by.name, "drafting-model");
});

test("ambiguous dependencies and invalid quantities block migration without partially replacing the plan", () => {
  const source = local(); source.tasks[1].taskID = source.tasks[0].taskID;
  assert.throws(() => migrateLocalPlan(source), /duplicate/);
  const missing = local(); missing.tasks[1].dependsOn = ["missing"];
  assert.throws(() => migrateLocalPlan(missing), /missing task/);
  const negative = local(); negative.tasks[0].estimate.hours = -0.1;
  assert.throws(() => migrateLocalPlan(negative), /invalid estimate/);
});
