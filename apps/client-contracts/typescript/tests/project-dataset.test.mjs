import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeProjectDataset } from "../dist/project-dataset-decode.js";
import { parseCanonicalJson } from "../dist/canonical.js";

const { cases } = JSON.parse(readFileSync(new URL("../../../../contracts/upstream/imbra/v1/fixtures/project-dataset/roundtrip.json", import.meta.url), "utf8"));
const fixture = (definition, predicate = () => true) => structuredClone(cases.find(item => item.definition === definition && predicate(item.value)).value);

test("all canonical dataset producer values retain exact nested evidence, versions and receipts", () => {
  assert.ok(cases.length >= 100);
  for (const { name, definition, value } of cases) assert.deepEqual(decodeProjectDataset(value, definition), value, name);
});

test("dataset boundary rejects invented authority, versions, actions and uncertain rejection claims", () => {
  for (const [definition, change] of [
    ["dataset_create_request", value => { value.owner = "administrator"; }],
    ["dataset_create_request", value => { value.schema_version = "2.0.0"; }],
    ["dataset_create_request", value => { value.plan_revision = 2 ** 53; }],
    ["dataset_create_request", value => { value.extensions = { authority: "human" }; }],
    ["dataset_exchange_submission_request", value => { value.action = "cancel"; }],
    ["dataset_exchange_submission_request", value => { value.body.destination = "unconfigured"; value.action = "send"; }],
    ["dataset_submission_receipt", value => { value.outcome = "rejected"; value.rejection = { code: "transport_error", detail: "unknown", current_revision: null }; }],
  ]) {
    const value = fixture(definition); change(value);
    assert.throws(() => decodeProjectDataset(value, definition), undefined, definition);
  }
  assert.throws(() => decodeProjectDataset({}, "dataset_unknown"));
  assert.throws(() => parseCanonicalJson('{"action":"send","action":"prepare"}'));
});

const connectionCases = JSON.parse(readFileSync(new URL("../../../../contracts/upstream/imbra/v1/fixtures/project-dataset/connections.json", import.meta.url), "utf8")).cases;

test("managed connection producer envelopes preserve revisions and the originating dataset task", () => {
  assert.equal(connectionCases.length, 16);
  for (const { name, definition, value } of connectionCases) assert.deepEqual(decodeProjectDataset(value, definition), value, name);
  const item = structuredClone(connectionCases.find(item => item.definition === "dataset_connection_mutation_result").value);
  item.extensions = { "imbra.test:future": { retained: true } };
  assert.deepEqual(decodeProjectDataset(item, "dataset_connection_mutation_result").extensions, item.extensions);
});

test("managed connection contracts reject secret readback and invented readiness or authority", () => {
  const original = connectionCases.find(item => item.definition === "dataset_connection_mutation_result").value;
  for (const change of [
    value => { value.connection.credentials = { token: "synthetic-private" }; },
    value => { value.connection.local_principal = ""; },
    value => { value.connection.can_review = true; },
    value => { value.connection.revision = 0; },
    value => { value.connection.config.protocol = "mcp"; },
    value => { value.connection.last_test = { revision: 1, checked_at: 1, status: "connected", summary: "invented" }; },
    value => { value.schema_version = "2.0.0"; },
  ]) {
    const value = structuredClone(original); change(value);
    assert.throws(() => decodeProjectDataset(value, "dataset_connection_mutation_result"));
  }
});


test("connection recovery requires an exact saved receipt and never infers success from revision", () => {
  const original = connectionCases.find(item => item.definition === "dataset_connection_status_result" && item.value.state === "saved").value;
  assert.equal(original.receipt.connection.id, original.connection_id);
  for (const patch of [{ receipt: null }, { state: "missing" }, { state: "connected" }]) {
    assert.throws(() => decodeProjectDataset({ ...structuredClone(original), ...patch }, "dataset_connection_status_result"));
  }
});
