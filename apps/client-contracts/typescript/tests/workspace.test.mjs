import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeWorkspace } from "../dist/workspace.js";

const fixtures = JSON.parse(readFileSync(new URL("../../../../contracts/upstream/imbra/v1/fixtures/workspace/roundtrip.json", import.meta.url), "utf8"));

test("all durable workspace response families decode the released server fixtures", () => {
  for (const [name, value] of Object.entries(fixtures)) assert.deepEqual(decodeWorkspace(value, name), value, name);
  assert.equal(decodeWorkspace(fixtures.project_detail, "project_detail").extensions["lab:display"].name, "研究");
});

test("unknown required versions, authority fields, unsafe quantities and malformed pages fail closed", () => {
  const invalid = [
    ["project_create", value => { value.schema_version = "2.0.0"; }],
    ["project_create", value => { value.owner = "admin"; }],
    ["project_create", value => { value.max_active = true; }],
    ["project_create", value => { value.limits.tokens.ceiling = 2 ** 53; }],
    ["project_create", value => { value.extensions = { unscoped: true }; }],
    ["project_detail", value => { value.balance.resources.tokens.spent = -1; }],
    ["task_page", value => { value.items[0].state = "pretend-complete"; }],
    ["project_list", value => { delete value.next_cursor; }],
    ["program_request", value => { value.plan_revision = 0; }],
    ["program_request", value => { value.programs.double.content_sha256 = "forged"; }],
    ["program_result", value => { value.tasks.double = true; }],
    ["result_request", value => { value.artifact = "arbitrary-digest"; }],
    ["result_preview_request", value => { value.index = true; }],
    ["task_result", value => { value.status = "eval-approved"; }],
    ["result_preview", value => { value.format = "html"; }],
    ["human_completion_request", value => { value.actor = "forged-human"; }],
    ["human_completion_request", value => { value.plan_revision = 0; }],
    ["human_task_page", value => { value.items[0].can_complete = "yes"; }],
  ];
  for (const [name, mutate] of invalid) {
    const value = structuredClone(fixtures[name]); mutate(value);
    assert.throws(() => decodeWorkspace(value, name), undefined, name);
  }
});

test("browser validation entry has no Node or filesystem dependencies", () => {
  for (const filename of ["workspace.js", "schema-validation.js", "workspace-schema.js"]) {
    assert.doesNotMatch(readFileSync(new URL(`../dist/${filename}`, import.meta.url), "utf8"), /from ["']node:/);
  }
});
