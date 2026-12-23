import assert from "node:assert/strict";
import test from "node:test";

import { projectExecutionEvent } from "../dist/src/execution-timeline.js";
import { presentArtifact } from "../dist/src/artifact-view.js";

test("execution timeline discloses bounded typed fields, not raw tool payloads", () => {
  const projected = projectExecutionEvent({
    schema_version: "1.0.0",
    event_id: "event-1",
    stream_id: "run-1",
    sequence: 1,
    event_type: "work.updated",
    subject_id: "work-1",
    subject_revision: 2,
    occurred_at: "2026-07-17T00:00:00Z",
    payload: { status: "running", progress: 7, secret: "not disclosed", diagnostic: "ok" },
    artifacts: [],
    causation_id: null,
    correlation_id: null,
    extensions: {},
  });
  assert.equal(projected.progress, 1);
  assert.equal(projected.diagnostic, "ok");
  assert.equal("payload" in projected, false);
  assert.equal(JSON.stringify(projected).includes("not disclosed"), false);
  assert.deepEqual(presentArtifact({
    artifact_id: "artifact-1",
    schema_id: "imbra://schema/test/1",
    schema_version: "1.0.0",
    content_sha256: "a".repeat(64),
    media_type: "application/json",
    revision: 2,
    size_bytes: 1024,
  }), {
    id: "artifact-1",
    mediaType: "application/json",
    size: "1.0 KiB",
    revision: "r2",
    digest: "sha256:aaaaaaaa…aaaaaaaa",
    schema: "imbra://schema/test/1@1.0.0",
  });
});
