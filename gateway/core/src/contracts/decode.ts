import {
  CLIENT_PROTOCOL_VERSION,
  type ArtifactRef,
  type Authority,
  type ClientSession,
  type EventEnvelope,
  type EventPage,
  type Extensions,
  type JsonObject,
} from "./models.js";
import { CanonicalValueError, canonicalJsonObject } from "./canonical.js";

import { SHA256_PATTERN } from "./builders.js";

export class ContractDecodeError extends Error {}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ContractDecodeError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ContractDecodeError(`${label} must be a non-empty string`);
  }
  return value;
}

function integer(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ContractDecodeError(`${label} must be a non-negative integer`);
  }
  return value;
}

function array<T>(value: unknown, label: string, decode: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) {
    throw new ContractDecodeError(`${label} must be an array`);
  }
  return value.map(decode);
}

function jsonObject(value: unknown, label: string): JsonObject {
  try {
    return canonicalJsonObject(value, label);
  } catch (error) {
    if (error instanceof CanonicalValueError) {
      throw new ContractDecodeError(error.message);
    }
    throw error;
  }
}

function version(value: unknown): typeof CLIENT_PROTOCOL_VERSION {
  if (value !== CLIENT_PROTOCOL_VERSION) {
    throw new ContractDecodeError(`unsupported client protocol version ${String(value)}`);
  }
  return value;
}

export function decodeExtensions(value: unknown): Extensions {
  const source = jsonObject(value, "extensions");
  for (const key of Object.keys(source)) {
    const separator = key.indexOf(":");
    if (separator <= 0 || separator === key.length - 1) {
      throw new ContractDecodeError(`extension key ${key} is not namespaced`);
    }
  }
  return source as Extensions;
}

export function decodeAuthority(value: unknown): Authority {
  const source = record(value, "authority");
  const strings = (name: string): string[] =>
    array(source[name], `authority.${name}`, (item) => text(item, `authority.${name}[]`));
  const allowedEffects = strings("allowed_effects");
  const effects = new Set(["pure", "read", "write", "external", "privileged"]);
  if (allowedEffects.some((effect) => !effects.has(effect))) {
    throw new ContractDecodeError("authority.allowed_effects contains an unknown effect");
  }
  return {
    principals: strings("principals"),
    readable_scopes: strings("readable_scopes"),
    writable_scopes: strings("writable_scopes"),
    allowed_effects: allowedEffects as Authority["allowed_effects"],
    approvals: strings("approvals"),
  };
}

export function decodeArtifactRef(value: unknown): ArtifactRef {
  const source = record(value, "artifact");
  const digest = text(source.content_sha256, "artifact.content_sha256");
  if (!SHA256_PATTERN.test(digest)) {
    throw new ContractDecodeError("artifact.content_sha256 must be lowercase SHA-256");
  }
  const revision = integer(source.revision, "artifact.revision");
  if (revision < 1) {
    throw new ContractDecodeError("artifact.revision must be positive");
  }
  const size = source.size_bytes;
  return {
    artifact_id: text(source.artifact_id, "artifact.artifact_id"),
    schema_id: text(source.schema_id, "artifact.schema_id"),
    schema_version: text(source.schema_version, "artifact.schema_version"),
    content_sha256: digest,
    media_type: text(source.media_type, "artifact.media_type"),
    revision,

    size_bytes: size == null ? null : integer(size, "artifact.size_bytes"),
  };
}

export function decodeClientSession(value: unknown): ClientSession {
  const source = record(value, "session");
  return {
    schema_version: version(source.schema_version),
    session_id: text(source.session_id, "session.session_id"),
    principal_id: text(source.principal_id, "session.principal_id"),
    created_at: text(source.created_at, "session.created_at"),
    expires_at: text(source.expires_at, "session.expires_at"),
    authority: decodeAuthority(source.authority),
    event_cursor: source.event_cursor === null ? null : text(source.event_cursor, "session.event_cursor"),
    extensions: decodeExtensions(source.extensions),
  };
}

export function decodeEvent(value: unknown): EventEnvelope {
  const source = record(value, "event");
  return {
    schema_version: version(source.schema_version),
    event_id: text(source.event_id, "event.event_id"),
    stream_id: text(source.stream_id, "event.stream_id"),
    sequence: integer(source.sequence, "event.sequence"),
    event_type: text(source.event_type, "event.event_type"),
    subject_id: text(source.subject_id, "event.subject_id"),
    subject_revision: integer(source.subject_revision, "event.subject_revision"),
    occurred_at: text(source.occurred_at, "event.occurred_at"),
    payload: jsonObject(source.payload, "event.payload"),
    artifacts: array(source.artifacts, "event.artifacts", decodeArtifactRef),
    causation_id:
      source.causation_id === null ? null : text(source.causation_id, "event.causation_id"),
    correlation_id:
      source.correlation_id === null ? null : text(source.correlation_id, "event.correlation_id"),
    extensions: decodeExtensions(source.extensions),
  };
}

export function decodeEventPage(value: unknown): EventPage {
  const source = record(value, "event page");
  return {
    schema_version: version(source.schema_version),
    events: array(source.events, "event page.events", decodeEvent),
    next_cursor: text(source.next_cursor, "event page.next_cursor"),
    has_more:
      typeof source.has_more === "boolean"
        ? source.has_more
        : (() => {
            throw new ContractDecodeError("event page.has_more must be boolean");
          })(),
  };
}

export function commandEnvelopeProblem(body: unknown): string | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return "a command must be a JSON object.";
  }
  const record = body as Record<string, unknown>;
  const named = (field: string): string | null => {
    const value = record[field];
    if (typeof value !== "string" || value.trim() === "") {
      return `${field} is required and must be a non-empty string.`;
    }
    return null;
  };
  return (
    named("command_type") ??
    named("command_id") ??

    named("idempotency_key") ??
    (record["payload"] !== undefined && (typeof record["payload"] !== "object" || record["payload"] === null || Array.isArray(record["payload"]))
      ? "payload must be a JSON object when it is given."
      : null)
  );
}
