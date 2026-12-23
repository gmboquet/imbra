// Producer/consumer schema negotiation and preservation.
import type { JsonObject, JsonValue } from "./models.js";
import {
  CanonicalValueError,
  canonicalJsonObject,
} from "./canonical.js";

const MAX_VERSION_COMPONENT = 999_999_999_999_999;
const SUPPORT_KEYS = new Set([
  "schema_id",
  "readable_versions",
  "writable_versions",
  "understood_extension_namespaces",
  "preserves_unknown_extensions",
]);

export const schemaNegotiationReasons = [
  "invalid_support",
  // Extension refusals used to collapse into `invalid_support`, so three fixtures naming three
  // distinct failures all passed the same assertion and none of them proved what it claimed.
  "invalid_extension_namespace",
  "nfc_key_collision",
  "unsafe_integer",
  "schema_mismatch",
  "producer_namespace_undeclared",
  "consumer_namespace_unsupported",
  "consumer_does_not_preserve_extensions",
  "no_exact_common_version",
] as const;

export type SchemaNegotiationReason = (typeof schemaNegotiationReasons)[number];

export interface SchemaSupport {
  schema_id: string;
  readable_versions: string[];
  writable_versions: string[];
  understood_extension_namespaces: string[];
  preserves_unknown_extensions: boolean;
}

export interface NegotiatedSchema {
  schema_id: string;
  version: string;
  required_extension_namespaces: string[];
}

export class SchemaNegotiationError extends Error {
  readonly reason: SchemaNegotiationReason;

  constructor(reason: SchemaNegotiationReason, message: string) {
    super(message);
    this.name = "SchemaNegotiationError";
    this.reason = reason;
  }
}

/**
 * The negotiation reason matching a canonicalisation failure.
 *
 * Only the codes both vocabularies share carry across. Anything else stays `invalid_support`, because
 * inventing a negotiation reason for a parser complaint would name a failure mode that does not exist.
 */
function canonicalReason(error: CanonicalValueError): SchemaNegotiationReason {
  return error.reason === "nfc_key_collision" || error.reason === "unsafe_integer"
    ? error.reason
    : "invalid_support";
}

function fail(message: string, reason: SchemaNegotiationReason = "invalid_support"): never {
  throw new SchemaNegotiationError(reason, message);
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return fail(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function validateVersion(value: unknown, label: string): string {
  if (typeof value !== "string") {
    return fail(`${label} must be a string`);
  }
  const match = /^(0|[1-9][0-9]{0,14})\.(0|[1-9][0-9]{0,14})\.(0|[1-9][0-9]{0,14})$/.exec(
    value,
  );
  if (
    match === null ||
    match.slice(1).some((component) => Number(component) > MAX_VERSION_COMPONENT)
  ) {
    return fail(`${label} must be a cross-language-safe major.minor.patch version`);
  }
  return value;
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split(".").map(Number);
  const rightParts = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = leftParts[index]! - rightParts[index]!;
    if (difference !== 0) return difference;
  }
  return 0;
}

function uniqueStrings(
  value: unknown,
  label: string,
  itemValidator: (item: unknown, itemLabel: string) => string,
  allowEmpty: boolean,
): string[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
    return fail(`${label} must be ${allowEmpty ? "an" : "a non-empty"} array`);
  }
  const result = value.map((item, index) => itemValidator(item, `${label}[${index}]`));
  if (new Set(result).size !== result.length) {
    return fail(`${label} must contain unique values`);
  }
  return result;
}

function validateNamespace(value: unknown, label: string): string {
  const boundaryWhitespace = new Set([" ", "\t", "\n", "\r"]);
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    boundaryWhitespace.has(value[0] ?? "") ||
    boundaryWhitespace.has(value[value.length - 1] ?? "") ||
    value.includes(":")
  ) {
    return fail(`${label} is not a valid extension namespace`);
  }
  return value.normalize("NFC");
}

function validateSchemaID(value: unknown): string {
  const boundaryWhitespace = new Set([" ", "\t", "\n", "\r"]);
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    boundaryWhitespace.has(value[0] ?? "") ||
    boundaryWhitespace.has(value[value.length - 1] ?? "")
  ) {
    return fail("schema_id must be a non-empty, trimmed string");
  }
  return value;
}

/** Decode and validate a schema-support advertisement fail-closed. */
export function decodeSchemaSupport(value: unknown): SchemaSupport {
  const object = asObject(value, "schema support");
  const extra = Object.keys(object).filter((key) => !SUPPORT_KEYS.has(key));
  const missing = [...SUPPORT_KEYS].filter((key) => !(key in object));
  if (missing.length > 0 || extra.length > 0) {
    return fail(`schema support has missing [${missing}] or unknown [${extra}] fields`);
  }
  if (typeof object.preserves_unknown_extensions !== "boolean") {
    return fail("preserves_unknown_extensions must be a boolean");
  }
  return {
    schema_id: validateSchemaID(object.schema_id),
    readable_versions: uniqueStrings(
      object.readable_versions,
      "readable_versions",
      validateVersion,
      false,
    ),
    writable_versions: uniqueStrings(
      object.writable_versions,
      "writable_versions",
      validateVersion,
      false,
    ),
    understood_extension_namespaces: uniqueStrings(
      object.understood_extension_namespaces,
      "understood_extension_namespaces",
      validateNamespace,
      true,
    ),
    preserves_unknown_extensions: object.preserves_unknown_extensions,
  };
}

/** Select the highest exact producer-write/consumer-read contract. */
export function negotiateSchema(
  producer: SchemaSupport,
  consumer: SchemaSupport,
  requiredExtensionNamespaces: readonly string[] = [],
): NegotiatedSchema {
  const checkedProducer = decodeSchemaSupport(producer);
  const checkedConsumer = decodeSchemaSupport(consumer);
  if (checkedProducer.schema_id !== checkedConsumer.schema_id) {
    throw new SchemaNegotiationError("schema_mismatch", "producer and consumer schema IDs differ");
  }
  const required = uniqueStrings(
    [...requiredExtensionNamespaces],
    "required_extension_namespaces",
    validateNamespace,
    true,
  );
  const producerNamespaces = new Set(checkedProducer.understood_extension_namespaces);
  if (required.some((namespace) => !producerNamespaces.has(namespace))) {
    throw new SchemaNegotiationError(
      "producer_namespace_undeclared",
      "producer did not declare every required extension namespace",
    );
  }
  const consumerNamespaces = new Set(checkedConsumer.understood_extension_namespaces);
  if (required.some((namespace) => !consumerNamespaces.has(namespace))) {
    throw new SchemaNegotiationError(
      "consumer_namespace_unsupported",
      "consumer does not understand every required extension namespace",
    );
  }
  if (!checkedConsumer.preserves_unknown_extensions) {
    throw new SchemaNegotiationError(
      "consumer_does_not_preserve_extensions",
      "consumer does not preserve unknown namespaced extensions",
    );
  }
  const readable = new Set(checkedConsumer.readable_versions);
  const common = checkedProducer.writable_versions.filter((version) => readable.has(version));
  if (common.length === 0) {
    throw new SchemaNegotiationError(
      "no_exact_common_version",
      "no exact common producer-write/consumer-read version",
    );
  }
  common.sort(compareVersions);
  return {
    schema_id: checkedProducer.schema_id,
    version: common.at(-1)!,
    required_extension_namespaces: required,
  };
}

function validateExtensionContainers(value: JsonValue, extensionField: string): void {
  if (Array.isArray(value)) {
    value.forEach((item) => validateExtensionContainers(item, extensionField));
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (key === extensionField) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        return fail(`${extensionField} must be an object wherever it appears`);
      }
      const invalid = Object.keys(item).filter((extensionKey) => {
        const separator = extensionKey.indexOf(":");
        return separator <= 0 || separator === extensionKey.length - 1;
      });
      if (invalid.length > 0) {
        return fail(
          `${extensionField} contains non-namespaced keys: ${invalid.join(", ")}`,
          "invalid_extension_namespace",
        );
      }
    } else {
      validateExtensionContainers(item, extensionField);
    }
  }
}

/**
 * Validate an opaque JSON document and return a detached semantic copy.
 *
 * Unknown namespaced extension values are never decoded into app-specific
 * models, so nested future values survive decode/encode forwarding unchanged.
 */
export function preserveUnknownExtensions(
  document: unknown,
  extensionField = "extensions",
): JsonObject {
  if (extensionField.length === 0) {
    return fail("extension document and extension field are invalid");
  }
  let normalized: JsonObject;
  try {
    normalized = canonicalJsonObject(document, "extension document");
  } catch (error) {
    // Canonicalisation already knows exactly why it refused. Flattening that into `invalid_support`
    // discarded the distinction the fixtures are written to check.
    if (error instanceof CanonicalValueError) return fail(error.message, canonicalReason(error));
    throw error;
  }
  validateExtensionContainers(normalized, extensionField.normalize("NFC"));
  return normalized;
}
