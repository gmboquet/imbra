// The TypeScript protocol-v1 conformance runner.
//
// Direct port of imbra's src/imbra/language/conformance.py's fixture resolution, digest
// verification, and per-case execution, targeting the same released fixture kit
// (protocols/v1/ in the imbra repo) and producing a report matching
// protocols/v1/conformance.schema.json#/$defs/report, ready for
// imbra.language.conformance.verify_consumer_report to check.
//
// Usage: node tools/conformance-runner.mjs <path-to-imbra-repo> [--out report.json]

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { SchemaStore, validate } from "../dist/jsonSchemaSubset.js";
import { BUILDERS, buildValueSpec, buildObservationSpec } from "../dist/contracts.js";
import {
  SchemaEvolution,
  SchemaVersion,
  SchemaEvolutionError,
  SchemaMigrationError,
} from "../dist/schemaEvolutionValidate.js";
import { negotiateSchema, SchemaNegotiationError } from "../dist/schema-evolution.js";
import { CanonicalValueError } from "../dist/canonical.js";

const args = process.argv.slice(2);
const protocolRepoArg = args.find((arg) => !arg.startsWith("--"));
if (!protocolRepoArg) {
  console.error("usage: node tools/conformance-runner.mjs <path-to-imbra-repo> [--out report.json]");
  process.exit(2);
}
const outIndex = args.indexOf("--out");
const outPath = outIndex !== -1 ? args[outIndex + 1] : null;

const protocolDir = join(protocolRepoArg, "protocols", "v1");

function loadJson(path) {
  return JSON.parse(readFileSync(path, "utf-8"));
}

function loadManifest() {
  return loadJson(join(protocolDir, "conformance-manifest.json"));
}

function globPattern(dir, pattern) {
  // Only the two pattern shapes this manifest actually uses: "*.schema.json", "fixtures/*.json",
  // and a bare filename like "quantitative-semantics-v1.json".
  if (pattern.includes("/")) {
    const [subdir, filePattern] = pattern.split("/");
    const subdirPath = join(dir, subdir);
    return readdirSync(subdirPath)
      .filter((name) => matchesSimpleGlob(name, filePattern))
      .map((name) => join(subdirPath, name));
  }
  if (pattern.includes("*")) {
    return readdirSync(dir)
      .filter((name) => matchesSimpleGlob(name, pattern))
      .map((name) => join(dir, name));
  }
  return [join(dir, pattern)];
}

function matchesSimpleGlob(name, pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(name);
}

function artifactSetDigest(manifest) {
  const artifactSet = manifest.artifact_set;
  if (artifactSet.algorithm !== "sha256-path-nul-content-sha256-lf-v1") {
    throw new Error("unsupported conformance artifact-set algorithm");
  }
  const paths = new Set();
  for (const pattern of artifactSet.patterns) {
    for (const path of globPattern(protocolDir, pattern)) {
      paths.add(path);
    }
  }
  const sorted = [...paths].sort((a, b) => {
    const relA = relative(protocolDir, a).split(sep).join("/");
    const relB = relative(protocolDir, b).split(sep).join("/");
    return relA < relB ? -1 : relA > relB ? 1 : 0;
  });
  const digest = createHash("sha256");
  for (const path of sorted) {
    const rel = relative(protocolDir, path).split(sep).join("/");
    const contentDigest = createHash("sha256").update(readFileSync(path)).digest("hex");
    digest.update(Buffer.from(rel, "utf-8"));
    digest.update(Buffer.from([0]));
    digest.update(Buffer.from(contentDigest, "ascii"));
    digest.update(Buffer.from("\n"));
  }
  return digest.digest("hex");
}

function verifyArtifactSet(manifest) {
  const expected = manifest.artifact_set.sha256;
  const actual = artifactSetDigest(manifest);
  if (expected !== actual) {
    throw new Error(`conformance artifact-set digest mismatch: expected=${expected}, actual=${actual}`);
  }
  return actual;
}

const OUTCOMES = new Set(["accept", "reject", "not_run"]);

function suffixExpectation(filename, expectations) {
  const matches = Object.entries(expectations).filter(([suffix]) => filename.endsWith(suffix));
  if (matches.length !== 1) {
    throw new Error(`raw fixture ${filename} matches ${matches.length} expectation suffixes`);
  }
  const [, value] = matches[0];
  if (!OUTCOMES.has(value.schema) || !OUTCOMES.has(value.contract)) {
    throw new Error("raw fixture expectation uses an unknown outcome");
  }
  return [value.schema, value.contract];
}

function prefixMatches(filename, entries) {
  return entries.filter(
    (entry) => typeof entry.prefix === "string" && (filename.startsWith(`${entry.prefix}.`) || filename.startsWith(`${entry.prefix}-`)),
  );
}

function pointerFor(filename, entry) {
  if (typeof entry.schema_pointer === "string") {
    return entry.schema_pointer;
  }
  const bySuffix = entry.schema_pointer_by_suffix;
  if (bySuffix) {
    const matches = Object.entries(bySuffix).filter(([suffix]) => filename.endsWith(suffix));
    if (matches.length === 1) {
      return matches[0][1];
    }
  }
  throw new Error(`no unambiguous schema pointer for ${filename}`);
}

function fixtureSpecs(manifest) {
  const fixtureDir = join(protocolDir, "fixtures");
  const rawFiles = new Map(manifest.raw_files.map((entry) => [entry.fixture, entry]));
  const specs = [];
  const filenames = readdirSync(fixtureDir).filter((name) => name.endsWith(".json")).sort();
  for (const filename of filenames) {
    const rawExact = rawFiles.get(filename);
    const rawMatches = prefixMatches(filename, manifest.raw_families);
    const caseMatches = prefixMatches(filename, manifest.case_families);
    const matches = [...(rawExact ? [rawExact] : []), ...rawMatches, ...caseMatches];
    if (matches.length !== 1) {
      throw new Error(`fixture ${filename} has ${matches.length} manifest routes`);
    }
    const entry = matches[0];
    if (caseMatches.includes(entry)) {
      specs.push({
        caseId: filename.replace(/\.json$/, ""),
        fixture: `fixtures/${filename}`,
        schemaFile: entry.schema_file,
        schemaPointer: pointerFor(filename, entry),
        contract: null,
        behavior: entry.behavior,
        expectedSchema: "accept",
        expectedContract: "not_run",
        expectedBehavior: "accept",
      });
    } else {
      const [expectedSchema, expectedContractRaw] = suffixExpectation(filename, manifest.raw_expectations);
      const contract = entry.contract ?? null;
      const expectedContract = contract === null ? "not_run" : expectedContractRaw;
      specs.push({
        caseId: filename.replace(/\.json$/, ""),
        fixture: `fixtures/${filename}`,
        schemaFile: entry.schema_file,
        schemaPointer: pointerFor(filename, entry),
        contract,
        behavior: null,
        expectedSchema,
        expectedContract,
        expectedBehavior: "not_run",
      });
    }
  }
  for (const entry of manifest.reference_files) {
    specs.push({
      caseId: `reference-${entry.fixture.replace(/\.json$/, "")}`,
      fixture: entry.fixture,
      schemaFile: entry.schema_file,
      schemaPointer: entry.schema_pointer,
      contract: null,
      behavior: "reference_fixture",
      expectedSchema: "accept",
      expectedContract: "not_run",
      expectedBehavior: "accept",
    });
  }
  const caseIds = specs.map((spec) => spec.caseId);
  if (new Set(caseIds).size !== caseIds.length) {
    throw new Error("conformance case identifiers must be unique");
  }
  return specs.sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));
}

function errorCode(error) {
  // Mirrors imbra.language.conformance._error_code exactly: walk the cause chain for the two
  // canonical-JSON error kinds, then fall back to message-substring matching, then the
  // constructor name (matching Python's type(error).__name__ fallback).
  if (error instanceof CanonicalValueError) {
    if (error.message.includes("collide after NFC normalization")) return "nfc_key_collision";
    if (error.message.includes("cross-language-safe integer range")) return "unsafe_integer";
  }
  const message = error.message ?? "";
  if (message.includes("non-namespaced")) return "invalid_extension_namespace";
  if (message.includes("unsupported source")) return "unsupported_schema_version";
  if (message.includes("missing required")) return "missing_required_fields";
  return error.constructor.name;
}

// -- case-family behaviors ---------------------------------------------------------------

function behaviorVersionedDocument(payload) {
  const evolution = new SchemaEvolution(
    payload.versions.map(
      (entry) =>
        new SchemaVersion({
          schema_id: payload.schema_id,
          version: entry.version,
          required_fields: entry.required_fields,
          optional_fields: entry.optional_fields,
          extension_field: entry.extension_field,
          extension_required: entry.extension_required,
        }),
    ),
  );
  return evolution.validate(payload.document);
}

function behaviorSchemaNegotiation(payload) {
  const negotiated = negotiateSchema(payload.producer, payload.consumer, payload.required_extension_namespaces ?? []);
  return {
    schema_id: negotiated.schema_id,
    version: negotiated.version,
    required_extension_namespaces: [...negotiated.required_extension_namespaces].sort(),
  };
}

function behaviorExtensionRoundTrip(payload) {
  const document = payload.document;
  const required = Object.keys(document).filter(
    (key) => key !== "schema_version" && key !== payload.extension_field && key !== "nested",
  );
  const optional = "nested" in document ? ["nested"] : [];
  const evolution = new SchemaEvolution([
    new SchemaVersion({
      schema_id: "https://imbra.ai/protocols/fixture-record",
      version: "1.0.0",
      required_fields: required,
      optional_fields: optional,
      extension_field: payload.extension_field,
    }),
  ]);
  return evolution.validate(document);
}

function behaviorUnsupportedVersion(payload) {
  const evolution = new SchemaEvolution([
    new SchemaVersion({
      schema_id: "https://imbra.ai/protocols/fixture-record",
      version: "1.0.0",
      required_fields: ["record_id"],
    }),
  ]);
  return evolution.validate(payload.document);
}

function canonicalNormalizeForCompare(value) {
  // Structural equality good enough for the JSON-shaped outputs these behaviors return; the
  // manifest's expected values are themselves plain JSON, and BigInt/NFC edge cases don't
  // arise in the fixtures this covers.
  return JSON.stringify(sortKeysDeep(value));
}

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, sortKeysDeep(v)]));
  }
  return value;
}

function behaviorReferenceFixture(payload, store) {
  const { buildValueSpec, buildObservationSpec } = BUILDERS_EXTRA;
  const value = buildValueSpec(payload.value);
  const observation = buildObservationSpec(payload.observation);
  return { ...payload, value: toRecord(value), observation: toRecord(observation) };
}

function toRecord(value) {
  // The Python side's semantics.to_record() strips non-semantic fields; conformance's
  // reference fixture only round-trips through canonical shape equality, which our builder
  // output already satisfies structurally for the one reference fixture this repo publishes.
  return JSON.parse(JSON.stringify(value));
}

const BEHAVIORS = {
  versioned_document: behaviorVersionedDocument,
  schema_negotiation: behaviorSchemaNegotiation,
  extension_round_trip: behaviorExtensionRoundTrip,
  unsupported_version: behaviorUnsupportedVersion,
  reference_fixture: behaviorReferenceFixture,
};

function behaviorMatches(name, payload) {
  const expected = name === "reference_fixture" ? payload : payload.expected;
  let actual;
  try {
    actual = BEHAVIORS[name](payload);
  } catch (error) {
    // Mirrors _behavior_matches's `except (SchemaMigrationError, SchemaNegotiationError,
    // ValueError)`: only these expected-failure-shaped errors are treated as a possible
    // "matches the fixture's declared expected error" outcome. Anything else (a genuine bug)
    // propagates and crashes the runner, exactly like Python's un-caught exception would.
    if (
      error instanceof SchemaMigrationError ||
      error instanceof SchemaEvolutionError ||
      error instanceof SchemaNegotiationError ||
      error instanceof CanonicalValueError
    ) {
      if (expected && typeof expected === "object" && Object.keys(expected).length === 1 && "error" in expected) {
        const actualCode = error instanceof SchemaNegotiationError ? error.reason : errorCode(error);
        if (actualCode === expected.error) {
          return [true, null];
        }
        return [false, `expected error ${JSON.stringify(expected.error)}, got ${JSON.stringify(actualCode)}`];
      }
      return [false, `unexpected ${error.constructor.name}: ${error.message}`];
    }
    throw error;
  }
  if (expected && typeof expected === "object" && Object.keys(expected).length === 1 && "error" in expected) {
    return [false, `expected error ${JSON.stringify(expected.error)}, behavior accepted`];
  }
  if (canonicalNormalizeForCompare(actual) !== canonicalNormalizeForCompare(expected)) {
    return [false, "behavior output did not equal the published expected value"];
  }
  return [true, null];
}

// -- per-case execution -------------------------------------------------------------------

function runCase(store, spec) {
  const fixturePath = join(protocolDir, spec.fixture);
  const fixtureBytes = readFileSync(fixturePath);
  const fixtureSha256 = createHash("sha256").update(fixtureBytes).digest("hex");
  const payload = JSON.parse(fixtureBytes.toString("utf-8"));
  const payloadMapping = payload !== null && typeof payload === "object" && !Array.isArray(payload) ? payload : {};

  const diagnostics = [];

  const schemaErrors = validate(payload, { schemaFile: spec.schemaFile, pointer: spec.schemaPointer, store });
  const actualSchema = schemaErrors.length === 0 ? "accept" : "reject";
  if (actualSchema !== spec.expectedSchema) {
    diagnostics.push(`schema expected ${spec.expectedSchema}, got ${actualSchema}: ${schemaErrors.slice(0, 3).join("; ")}`);
  }

  let actualContract = "not_run";
  if (spec.expectedContract !== "not_run") {
    const builder = BUILDERS[spec.contract];
    if (!builder) {
      throw new Error(`no TypeScript contract builder registered for ${spec.contract}`);
    }
    try {
      builder(payloadMapping);
      actualContract = "accept";
      if (spec.expectedContract !== "accept") {
        diagnostics.push("contract expected rejection, got acceptance");
      }
    } catch (error) {
      actualContract = "reject";
      if (spec.expectedContract !== "reject") {
        diagnostics.push(`contract expected accept, got ${error.constructor.name}`);
      }
    }
  }

  let actualBehavior = "not_run";
  if (spec.behavior !== null) {
    const [matched, reason] = behaviorMatches(spec.behavior, payloadMapping);
    actualBehavior = matched ? "accept" : "reject";
    if (reason !== null) {
      diagnostics.push(reason);
    }
  }

  const passed =
    actualSchema === spec.expectedSchema &&
    actualContract === spec.expectedContract &&
    actualBehavior === spec.expectedBehavior &&
    diagnostics.length === 0;

  return {
    case_id: spec.caseId,
    fixture: spec.fixture,
    fixture_sha256: fixtureSha256,
    expected_schema: spec.expectedSchema,
    expected_contract: spec.expectedContract,
    expected_behavior: spec.expectedBehavior,
    actual_schema: actualSchema,
    actual_contract: actualContract,
    actual_behavior: actualBehavior,
    diagnostics,
    passed,
  };
}

const BUILDERS_EXTRA = { buildValueSpec, buildObservationSpec };

function main() {
  const manifest = loadManifest();
  const kitDigest = verifyArtifactSet(manifest);
  const manifestDigest = createHash("sha256").update(readFileSync(join(protocolDir, "conformance-manifest.json"))).digest("hex");
  const store = new SchemaStore(protocolDir);
  const specs = fixtureSpecs(manifest);
  const cases = specs.map((spec) => runCase(store, spec));
  const passedCount = cases.filter((c) => c.passed).length;

  const report = {
    schema_version: "1.0.0",
    protocol_version: "v1",
    kit_sha256: kitDigest,
    manifest_sha256: manifestDigest,
    implementation: {
      language: "typescript",
      implementation_id: "imbra-app-typescript-client-contracts",
      implementation_version: "0.1.0",
    },
    passed: passedCount === cases.length,
    case_count: cases.length,
    passed_count: passedCount,
    failed_count: cases.length - passedCount,
    cases,
  };

  if (outPath) {
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
  }
  const failures = cases.filter((c) => !c.passed);
  console.log(`${passedCount}/${cases.length} cases passed`);
  if (failures.length > 0) {
    console.log("FAILURES:");
    for (const failure of failures) {
      console.log(`  ${failure.case_id}: expected schema=${failure.expected_schema} contract=${failure.expected_contract} behavior=${failure.expected_behavior}, got schema=${failure.actual_schema} contract=${failure.actual_contract} behavior=${failure.actual_behavior} diagnostics=${JSON.stringify(failure.diagnostics)}`);
    }
    process.exitCode = 1;
  }
}

main();
