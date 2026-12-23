import assert from "node:assert/strict";
import test from "node:test";
import { readRecordScope, scopeSummary, readCalibrationProvenance } from "../dist/src/record-scope.js";

test("absent or invalid scope stays unknown instead of inheriting the current question", () => {
  for (const raw of [undefined, null, [], "workspace", {}, { kind: "session" }, { kind: ["workspace"] }, { kind: true }]) {
    assert.equal(readRecordScope(raw).kind, "unknown");
    assert.match(scopeSummary(raw), /Scope not reported.*Do not assume.*current question/);
  }
});

test("workspace evidence explicitly does not claim current-question provenance", () => {
  const raw = { kind: "workspace", workspace_id: "workspace-a", run_id: null,
    field_scopes: { area: "workspace", calibration: "workspace", unknown: "everything", malformed: ["run"] } };
  const scope = readRecordScope(raw);
  assert.equal(scope.workspaceID, "workspace-a");
  assert.equal(scope.runID, null);
  assert.deepEqual(scope.fields, { area: "workspace", calibration: "workspace", unknown: "unknown", malformed: "unknown" });
  assert.match(scopeSummary(raw), /Workspace evidence.*workspace-a/);
  assert.match(scopeSummary(raw), /not automatically inputs or results of the current question/);
});

test("run and mixed scope preserve supplied identity and say when it was not reported", () => {
  assert.match(scopeSummary({ kind: "run", run_id: "run-a", workspace_id: "workspace-a" }), /Run evidence.*run-a.*workspace-a/);
  assert.match(scopeSummary({ kind: "run" }), /run identity not reported/);
  const mixed = scopeSummary({ kind: "mixed", run_id: "run-a", workspace_id: "workspace-a" });
  assert.match(mixed, /Run: run-a/);
  assert.match(mixed, /evidence inventory: workspace workspace-a/);
  assert.match(mixed, /requires a run-specific source record/);
  assert.match(scopeSummary({ kind: "mixed" }), /none reported.*identity not reported/);
});

test("unknown calibration model, dataset and split remain unknown with no inferred defaults", () => {
  for (const raw of [undefined, null, {}, { target: "", model_id: 3, dataset_id: ["training"], split: " ", method: false }]) {
    const provenance = readCalibrationProvenance(raw);
    assert.equal(provenance.target, null);
    assert.equal(provenance.model, null);
    assert.equal(provenance.dataset, null);
    assert.equal(provenance.split, null);
    assert.equal(provenance.method, null);
    assert.equal(provenance.generatedAt, null);
    assert.deepEqual(provenance.receipts, []);
  }
});

test("calibration labels and receipt availability come only from recorded fields", () => {
  const raw = { scope: { kind: "workspace", workspace_id: "workspace-a" }, target: "arrival confidence", model_id: "model-a", dataset_id: "dataset-a",
    split: "held-out", method: "reliability bins", generated_at: "2026-09-13T00:00:00Z", source_receipts: [
      { path: "artifact/receipt-a", sha256: "a".repeat(64), available: true },
      { path: "artifact/receipt-b", available: "true" }, { path: "artifact/receipt-c" }, null, { path: "" },
    ] };
  const provenance = readCalibrationProvenance(raw);
  assert.equal(provenance.model, "model-a");
  assert.equal(provenance.dataset, "dataset-a");
  assert.equal(provenance.split, "held-out");
  assert.equal(provenance.method, "reliability bins");
  assert.deepEqual(provenance.scope, raw.scope);
  assert.deepEqual(provenance.receipts.map((r) => r.available), [true, false, false]);
  assert.equal(provenance.receipts[1].sha256, null);
});
