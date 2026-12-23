import assert from "node:assert/strict";
import test from "node:test";

import {
  renderApproval,
  renderArtifact,
  renderEventPage,
  renderJSON,
  renderResources,
  renderResult,
} from "../dist/src/render.js";

test("CLI output is typed, control-safe, and bounded", () => {
  assert.throws(
    () => renderEventPage({ events: [], next_cursor: "c", has_more: false }, { maxEvents: 0 }),
    RangeError,
  );
  assert.equal(renderJSON({ text: "unsafe\u0000text" }).includes("\u0000"), false);
  const output = renderResult({
    schema_version: "1.0.0",
    problem_id: "problem-1",
    status: "partial",
    output: null,
    evidence: [],
    limitations: ["bounded"],
    unresolved: ["missing evidence"],
    run_id: "run-1",
  }, { maxCharacters: 160 });
  assert.match(output, /status: partial/);
  assert.match(output, /unresolved/);
  assert.match(renderArtifact({
    artifact_id: "artifact-1",
    schema_id: "imbra://schema/test/1",
    schema_version: "1.0.0",
    content_sha256: "a".repeat(64),
    media_type: "application/json",
    revision: 1,
    size_bytes: 12,
  }), /sha256/);
  assert.match(renderApproval({
    schema_version: "1.0.0",
    approval_id: "approval-1",
    command_id: "command-1",
    requested_authority: {
      principals: ["person-1"],
      readable_scopes: [],
      writable_scopes: [],
      allowed_effects: ["external"],
      approvals: [],
    },
    action: "publish",
    reason: "external effect",
    expires_at: "2026-07-18T00:00:00Z",
    evidence: [],
    rollback: "unpublish",
  }), /effects: external/);
  assert.match(renderResources({
    wall_seconds: 1,
    cpu_seconds: 2,
    accelerator_seconds: 0,
    memory_bytes: 3,
    storage_bytes: 4,
    network_bytes: 5,
    tokens: 6,
    cost: 0.1,
    child_depth: 0,
  }), /tokens: 6/);
});

test("machine output preserves text with escaped controls and refuses partial JSON", () => {
  const original = { text: "a\u202eb\u0081" };
  const encoded = renderJSON(original);
  assert.doesNotMatch(encoded, /[\u202e\u0081]/);
  assert.deepEqual(JSON.parse(encoded), original);
  assert.throws(() => renderJSON(original, 20), /exceeds/);
});
