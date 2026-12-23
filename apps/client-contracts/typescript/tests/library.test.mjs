import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeWorkspace } from "../dist/workspace.js";

const fixtures = JSON.parse(readFileSync(new URL("../../../../contracts/upstream/imbra/v1/fixtures/workspace/library.json", import.meta.url), "utf8"));

test("all Library contracts decode actual synthetic-document pipeline receipts", () => {
  for (const [name, value] of Object.entries(fixtures)) assert.deepEqual(decodeWorkspace(value, name), value, name);
  assert.equal(decodeWorkspace(fixtures.library_item, "library_item").kinds.image, 1);
  const value = structuredClone(fixtures.library_policy);
  value.extensions["lab:display"] = { name: "研究", visible: true };
  assert.deepEqual(decodeWorkspace(value, "library_policy"), value);
});

test("Library boundaries reject forged authority, versions, native identities, active previews and oversized chunks", () => {
  for (const [name, patch] of [
    ["library_file_request", value => { value.owner = "admin"; }],
    ["library_file_request", value => { value.size_bytes = 2 ** 40 + 1; }],
    ["library_queue_request", value => { value.schema_version = "2.0.0"; }],
    ["library_chunk_request", value => { value.offset = true; }],
    ["library_chunk_request", value => { value.content = "x".repeat(1398105); }],
    ["library_native_request", value => { value.artifact = "arbitrary-digest"; }],
    ["library_native_chunk", value => { value.sha256 = "unverified"; }],
    ["library_preview", value => { value.format = "html"; }],
    ["library_job_result", value => { value.job.state = "training-approved"; }],
    ["library_item", value => { value.source.content_sha256 = "forged"; }],
    ["library_item", value => { value.usage.storage_bytes = 2 ** 53; }],
    ["library_policy", value => { value.extensions = { unscoped: true }; }],
    ["library_candidate_page", value => { value.preparation.training_status = "approved"; }],
    ["library_candidate_page", value => { value.items[0].status = "scientifically_valid"; }],
    ["library_candidate_page", value => { value.items[0].artifact.content_sha256 = "forged"; }],
  ]) {
    const value = structuredClone(fixtures[name]); patch(value);
    assert.throws(() => decodeWorkspace(value, name), undefined, name);
  }
});
