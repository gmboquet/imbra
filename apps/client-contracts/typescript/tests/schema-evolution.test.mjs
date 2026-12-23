// Cross-language schema-evolution conformance.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  ContractDecodeError,
  SchemaNegotiationError,
  decodeClientSession,
  decodeSchemaSupport,
  negotiateSchema,
  parseCanonicalJson,
  preserveUnknownExtensions,
} from "../dist/index.js";

const fixtures = new URL(
  "../../../../contracts/upstream/imbra/v1/fixtures/",
  import.meta.url,
);

async function fixture(name) {
  return JSON.parse(await readFile(new URL(name, fixtures), "utf8"));
}

test("negotiates the highest exact producer-write/consumer-read version", async () => {
  for (const name of [
    "schema-negotiation.valid.json",
    "schema-negotiation-internal-newline.valid.json",
  ]) {
    const value = await fixture(name);
    const receipt = negotiateSchema(
      decodeSchemaSupport(value.producer),
      decodeSchemaSupport(value.consumer),
      value.required_extension_namespaces,
    );
    assert.deepEqual(receipt, value.expected, name);
  }

  const schema = JSON.parse(
    await readFile(
      new URL("../../../../contracts/upstream/imbra/v1/schema-evolution.schema.json", import.meta.url),
      "utf8",
    ),
  );
  assert.match(
    "https://imbra.ai/protocols/\nexample",
    new RegExp(schema.$defs.schema_support.properties.schema_id.pattern),
  );
});

test("rejects every shared invalid negotiation case with its stable reason", async () => {
  for (const name of [
    "schema-negotiation.invalid.json",
    "schema-negotiation.consumer-namespace.invalid.json",
    "schema-negotiation.nfc-collision.invalid.json",
    "schema-negotiation.non-preserving.invalid.json",
    "schema-negotiation.unsupported-version.invalid.json",
  ]) {
    const value = await fixture(name);
    assert.throws(
      () =>
        negotiateSchema(
          decodeSchemaSupport(value.producer),
          decodeSchemaSupport(value.consumer),
          value.required_extension_namespaces,
        ),
      (error) =>
        error instanceof SchemaNegotiationError &&
        error.reason === value.expected.error,
      name,
    );
  }
});

test("preserves nested unknown namespaced extensions as opaque JSON", async () => {
  const value = await fixture("schema-extension-roundtrip.valid.json");
  const forwarded = preserveUnknownExtensions(value.document, value.extension_field);
  assert.deepEqual(forwarded, value.expected);
  assert.notEqual(forwarded, value.document);
});

test("canonicalizes extension strings and rejects malformed or unsafe values", async () => {
  const unicode = await fixture("schema-extension-unicode.valid.json");
  assert.deepEqual(
    preserveUnknownExtensions(unicode.document, unicode.extension_field),
    unicode.expected,
  );
  for (const name of [
    "schema-extension-malformed.invalid.json",
    "schema-extension-nfc-collision.invalid.json",
    "schema-extension-unsafe-integer.invalid.json",
  ]) {
    const value = await fixture(name);
    // Against the fixture's own stated reason, not a constant. Asserting `invalid_support` for all
    // three passed whatever they did: three distinct failures collapsed into one code, and the test
    // could not have told a namespace violation from a unicode collision.
    assert.throws(
      () => preserveUnknownExtensions(value.document, value.extension_field),
      (error) =>
        error instanceof SchemaNegotiationError && error.reason === value.expected.error,
      `${name} must fail with ${value.expected.error}`,
    );
  }
});

test("versioned client decoding rejects the shared unsupported version", async () => {
  const value = await fixture("schema-client-version.invalid.json");
  // By code rather than by prose. Matching the message made the assertion depend on wording that is
  // free to change, and left the caller no way to branch on why a document was refused.
  assert.throws(
    () => decodeClientSession(value.document),
    (error) =>
      error instanceof ContractDecodeError && error.reason === value.expected.error,
    `must fail with ${value.expected.error}`,
  );

  const supported = structuredClone(value.document);
  supported.schema_version = "1.0.0";
  supported.extensions = { "future:value": "e\u0301" };
  assert.equal(decodeClientSession(supported).extensions["future:value"], "é");

  supported.extensions = { not_namespaced: true };
  assert.throws(() => decodeClientSession(supported), ContractDecodeError);
  supported.extensions = { "future:unsafe": 9_007_199_254_740_992 };
  assert.throws(() => decodeClientSession(supported), ContractDecodeError);
});

test("support declarations reject duplicate namespaces and oversized versions", () => {
  const support = {
    schema_id: "schema:test",
    readable_versions: ["1.0.0"],
    writable_versions: ["1.0.0"],
    understood_extension_namespaces: ["acme", "acme"],
    preserves_unknown_extensions: true,
  };
  assert.throws(
    () => decodeSchemaSupport(support),
    (error) =>
      error instanceof SchemaNegotiationError && error.reason === "invalid_support",
  );
  assert.throws(
    () =>
      decodeSchemaSupport({
        ...support,
        readable_versions: ["1000000000000000.0.0"],
        understood_extension_namespaces: [],
      }),
    (error) =>
      error instanceof SchemaNegotiationError && error.reason === "invalid_support",
  );
  assert.throws(
    () =>
      decodeSchemaSupport({
        ...support,
        understood_extension_namespaces: ["café", "cafe\u0301"],
      }),
    (error) =>
      error instanceof SchemaNegotiationError && error.reason === "invalid_support",
  );

  const unicodeReceipt = negotiateSchema(
    decodeSchemaSupport({
      ...support,
      understood_extension_namespaces: ["cafe\u0301"],
    }),
    decodeSchemaSupport({
      ...support,
      understood_extension_namespaces: ["café"],
    }),
    ["café"],
  );
  assert.deepEqual(unicodeReceipt.required_extension_namespaces, ["café"]);
  for (const boundary of ["\u0085", "\uFEFF", "\u200B"]) {
    const admitted = decodeSchemaSupport({
      ...support,
      schema_id: `schema${boundary}`,
      understood_extension_namespaces: [`a${boundary}`],
    });
    assert.equal(admitted.schema_id, `schema${boundary}`);
    assert.deepEqual(admitted.understood_extension_namespaces, [`a${boundary}`]);
  }
});

test("raw canonical parsing rejects exact and NFC-equivalent duplicate wire keys", () => {
  assert.throws(
    () => parseCanonicalJson('{"extensions":{"a:b":1,"a:b":2}}'),
    /duplicate object keys/,
  );
  assert.throws(
    () => parseCanonicalJson('{"extensions":{"a:café":1,"a:café":2}}'),
    /duplicate object keys/,
  );
});
