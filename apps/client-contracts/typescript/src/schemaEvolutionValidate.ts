// A focused port of imbra's src/imbra/language/evolution.py's SchemaVersion/SchemaEvolution
// registry and strict-field validation -- only the `validate()` path, since that is all the
// protocol-v1 conformance suite's case-family behaviors (versioned_document,
// extension_round_trip, unsupported_version) exercise. Migration (SchemaMigration, convert,
// upgrade, downgrade, path-finding) is deliberately not ported here: no conformance fixture
// exercises it, and porting untested code is worse than not porting it. Keep this in sync with
// evolution.py's SchemaVersion/SchemaEvolution classes if that changes.

import { canonicalJsonValue } from "./canonical.js";

export class SchemaEvolutionError extends Error {}
export class SchemaMigrationError extends SchemaEvolutionError {}

const MAX_VERSION_COMPONENT = 9_007_199_254_740_991; // Number.MAX_SAFE_INTEGER

export interface ProtocolVersion {
  major: number;
  minor: number;
  patch: number;
}

export function parseProtocolVersion(value: unknown): ProtocolVersion {
  if (typeof value !== "string") {
    throw new SchemaEvolutionError("schema version must be a string");
  }
  const parts = value.split(".");
  if (
    parts.length !== 3 ||
    parts.some((part) => !/^[0-9]+$/.test(part)) ||
    parts.some((part) => part.length > 1 && part.startsWith("0"))
  ) {
    throw new SchemaEvolutionError(`invalid schema version ${JSON.stringify(value)}; expected major.minor.patch`);
  }
  const components = parts.map((part) => Number.parseInt(part, 10));
  if (components.some((component) => component > MAX_VERSION_COMPONENT)) {
    throw new SchemaEvolutionError("schema version components must be cross-language safe integers");
  }
  return { major: components[0] as number, minor: components[1] as number, patch: components[2] as number };
}

function compareProtocolVersions(left: ProtocolVersion, right: ProtocolVersion): number {
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  return left.patch - right.patch;
}

function fieldNames(values: unknown, label: string): Set<string> {
  if (typeof values === "string" || !Array.isArray(values)) {
    throw new SchemaEvolutionError(`${label} must be a collection of field names`);
  }
  if (values.some((value) => typeof value !== "string" || value === "")) {
    throw new SchemaEvolutionError(`${label} contains an invalid field name`);
  }
  const result = new Set(values as string[]);
  if (result.has("schema_version")) {
    throw new SchemaEvolutionError(`${label} must not redeclare schema_version`);
  }
  return result;
}

export interface SchemaVersionSpec {
  schema_id: string;
  version: string;
  required_fields: readonly string[];
  optional_fields?: readonly string[];
  extension_field?: string | null;
  extension_required?: boolean;
}

export class SchemaVersion {
  readonly schemaId: string;
  readonly version: string;
  readonly parsedVersion: ProtocolVersion;
  readonly requiredFields: Set<string>;
  readonly optionalFields: Set<string>;
  readonly extensionField: string | null;
  readonly extensionRequired: boolean;

  constructor(spec: SchemaVersionSpec) {
    if (typeof spec.schema_id !== "string" || spec.schema_id === "" || spec.schema_id.trim() !== spec.schema_id) {
      throw new SchemaEvolutionError("schema_id must be a non-empty string");
    }
    this.schemaId = spec.schema_id;
    this.version = spec.version;
    this.parsedVersion = parseProtocolVersion(spec.version);
    const required = fieldNames(spec.required_fields, "required_fields");
    const optional = fieldNames(spec.optional_fields ?? [], "optional_fields");
    for (const field of required) {
      if (optional.has(field)) {
        throw new SchemaEvolutionError("required_fields and optional_fields must not overlap");
      }
    }
    this.requiredFields = required;
    this.optionalFields = optional;
    const extensionField = spec.extension_field === undefined ? "extensions" : spec.extension_field;
    if (extensionField !== null) {
      if (typeof extensionField !== "string" || extensionField === "") {
        throw new SchemaEvolutionError("extension_field must be a non-empty string or null");
      }
      if (extensionField === "schema_version") {
        throw new SchemaEvolutionError("extension_field must not be schema_version");
      }
      if (required.has(extensionField) || optional.has(extensionField)) {
        throw new SchemaEvolutionError("extension_field is declared separately from ordinary fields");
      }
    }
    this.extensionField = extensionField;
    const extensionRequired = spec.extension_required ?? false;
    if (typeof extensionRequired !== "boolean") {
      throw new SchemaEvolutionError("extension_required must be a boolean");
    }
    if (extensionRequired && extensionField === null) {
      throw new SchemaEvolutionError("extension_required cannot be true when extension_field is null");
    }
    this.extensionRequired = extensionRequired;
  }

  validate(document: unknown): Record<string, unknown> {
    if (document === null || typeof document !== "object" || Array.isArray(document)) {
      throw new SchemaMigrationError("versioned document must be an object");
    }
    // Mirrors evolution.py's SchemaVersion.validate() calling canonical.normalize(document)
    // first: this is where NFC-equivalent duplicate keys and cross-language-unsafe integers
    // are detected, propagating a CanonicalValueError (not wrapped) exactly like the Python
    // reference propagates a canonical.CanonicalizationError un-wrapped.
    const canonicalized = canonicalJsonValue(document, "versioned document");
    if (canonicalized === null || typeof canonicalized !== "object" || Array.isArray(canonicalized)) {
      throw new SchemaMigrationError("versioned document must be an object");
    }
    const normalized = canonicalized as Record<string, unknown>;
    if (normalized["schema_version"] !== this.version) {
      throw new SchemaMigrationError(
        `document schema_version must be ${JSON.stringify(this.version)}, got ${JSON.stringify(normalized["schema_version"] ?? null)}`,
      );
    }
    const allowed = new Set<string>([...this.requiredFields, ...this.optionalFields, "schema_version"]);
    if (this.extensionField !== null) {
      allowed.add(this.extensionField);
    }
    const requiredFields = new Set(this.requiredFields);
    if (this.extensionRequired && this.extensionField !== null) {
      requiredFields.add(this.extensionField);
    }
    const keys = new Set(Object.keys(normalized));
    const missing = [...requiredFields].filter((field) => !keys.has(field)).sort();
    const unknown = [...keys].filter((key) => !allowed.has(key)).sort();
    if (missing.length > 0) {
      throw new SchemaMigrationError(`document is missing required fields: ${JSON.stringify(missing)}`);
    }
    if (unknown.length > 0) {
      throw new SchemaMigrationError(`document has unknown non-namespaced fields: ${JSON.stringify(unknown)}`);
    }
    if (this.extensionField !== null) {
      collectExtensions(normalized, [], this.extensionField);
    }
    return normalized;
  }
}

function isNamespacedExtensionKey(value: string): boolean {
  const index = value.indexOf(":");
  if (index <= 0) return false;
  return value.slice(index + 1).length > 0;
}

function collectExtensions(value: unknown, path: (string | number)[], extensionField: string): void {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (extensionField in record) {
      const extensions = record[extensionField];
      if (extensions === null || typeof extensions !== "object" || Array.isArray(extensions)) {
        throw new SchemaMigrationError(`${extensionField} at ${path.length ? path.join(".") : "$"} must be an object`);
      }
      const invalid = Object.keys(extensions as Record<string, unknown>).filter((key) => !isNamespacedExtensionKey(key)).sort();
      if (invalid.length > 0) {
        throw new SchemaMigrationError(
          `${extensionField} at ${path.length ? path.join(".") : "$"} contain non-namespaced keys: ${JSON.stringify(invalid)}`,
        );
      }
    }
    for (const [key, item] of Object.entries(record)) {
      if (key !== extensionField) {
        collectExtensions(item, [...path, key], extensionField);
      }
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => collectExtensions(item, [...path, index], extensionField));
  }
}

export class SchemaEvolution {
  readonly schemaId: string;
  private readonly schemas: Map<string, SchemaVersion>;

  constructor(schemas: SchemaVersion[]) {
    if (schemas.length === 0) {
      throw new SchemaEvolutionError("at least one schema version is required");
    }
    const schemaIds = new Set(schemas.map((schema) => schema.schemaId));
    if (schemaIds.size !== 1) {
      throw new SchemaEvolutionError("all schema versions must use the same schema_id");
    }
    const versions = schemas.map((schema) => schema.version);
    if (new Set(versions).size !== versions.length) {
      throw new SchemaEvolutionError("schema versions must be unique");
    }
    validateCompatibleEvolution(schemas);
    this.schemaId = schemas[0]!.schemaId;
    this.schemas = new Map(schemas.map((schema) => [schema.version, schema]));
  }

  validate(document: unknown): Record<string, unknown> {
    if (document === null || typeof document !== "object" || Array.isArray(document)) {
      throw new SchemaMigrationError("versioned document must be an object");
    }
    const version = (document as Record<string, unknown>)["schema_version"];
    if (typeof version !== "string" || !this.schemas.has(version)) {
      throw new SchemaMigrationError(`unsupported source schema version ${JSON.stringify(version ?? null)}`);
    }
    return this.schemas.get(version)!.validate(document);
  }
}

function validateCompatibleEvolution(schemas: SchemaVersion[]): void {
  const ordered = [...schemas].sort((a, b) => compareProtocolVersions(a.parsedVersion, b.parsedVersion));
  for (let index = 0; index < ordered.length; index += 1) {
    const older = ordered[index]!;
    for (let j = index + 1; j < ordered.length; j += 1) {
      const newer = ordered[j]!;
      if (older.parsedVersion.major !== newer.parsedVersion.major) continue;
      if (older.extensionField !== newer.extensionField) {
        throw new SchemaEvolutionError("same-major schemas must retain the extension field");
      }
      if (older.extensionRequired !== newer.extensionRequired) {
        throw new SchemaEvolutionError("same-major schemas must retain extension requiredness");
      }
      if (older.parsedVersion.minor === newer.parsedVersion.minor) {
        if (
          !setsEqual(older.requiredFields, newer.requiredFields) ||
          !setsEqual(older.optionalFields, newer.optionalFields)
        ) {
          throw new SchemaEvolutionError("patch schema versions must accept the same fields");
        }
        continue;
      }
      if (!setsEqual(older.requiredFields, newer.requiredFields)) {
        throw new SchemaEvolutionError("minor schema versions cannot add, remove, or relax required fields");
      }
      if (![...older.optionalFields].every((field) => newer.optionalFields.has(field))) {
        throw new SchemaEvolutionError("minor schema versions cannot remove optional fields");
      }
    }
  }
}

function setsEqual(left: Set<string>, right: Set<string>): boolean {
  return left.size === right.size && [...left].every((item) => right.has(item));
}
