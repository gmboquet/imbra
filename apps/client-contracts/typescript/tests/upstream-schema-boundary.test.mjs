import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { validate } from "../dist/schema-validation.js";

const root = new URL("../../../../contracts/upstream/imbra/v1/", import.meta.url);
const store = { load: name => JSON.parse(readFileSync(new URL(name, root), "utf8")) };

test("current Language boundaries reject empty execution references and result caveats", () => {
  for (const pointer of ["program_node/properties/dependencies/items", "program_node/properties/input_refs/items", "result/properties/limitations/items", "result/properties/unresolved/items"]) {
    const schema = { schemaFile: "language.schema.json", pointer: `#/$defs/${pointer}`, store };
    assert.equal(validate("", schema).length, 1);
    assert.deepEqual(validate("bound-reference-or-caveat", schema), []);
  }
});

test("additive version descriptors are validated without changing runtime message shapes", () => {
  const schema = { schemaFile: "schema-evolution.schema.json", pointer: "#/$defs/schema_version_field_descriptor", store };
  const descriptor = { version: "1.0.0", required_fields: ["schema_version", "task"], optional_fields: [], extension_field: "extensions", extension_required: false };
  assert.deepEqual(validate(descriptor, schema), []);
  assert.ok(validate({ ...descriptor, required_fields: [""] }, schema).length);
  assert.ok(validate({ ...descriptor, extension_required: "false" }, schema).length);
});
