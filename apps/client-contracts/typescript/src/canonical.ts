// Canonical JSON constraints shared with Python and Swift.
import type { JsonObject, JsonValue } from "./models.js";

export const MAXIMUM_SAFE_INTEGER = 9_007_199_254_740_991;

/**
 * Reasons canonicalisation refuses a value.
 *
 * Named codes rather than prose alone. The conformance fixtures state their expectation as an error
 * code (`nfc_key_collision`, `unsafe_integer`), and a caller that can only match a message cannot
 * distinguish one refusal from another without depending on wording that is free to change.
 *
 * `invalid_canonical_json` is the catch-all for the parser's own structural complaints, which are
 * numerous and which nothing branches on.
 */
export type CanonicalValueReason =
  | "nfc_key_collision"
  | "unsafe_integer"
  | "non_finite_number"
  | "invalid_canonical_json";

export class CanonicalValueError extends Error {
  readonly reason: CanonicalValueReason;

  constructor(message: string, reason: CanonicalValueReason = "invalid_canonical_json") {
    super(message);
    this.reason = reason;
  }
}

function normalizedString(value: string): string {
  return value.normalize("NFC");
}

class RawJsonKeyValidator {
  private index = 0;
  private readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  validate(): void {
    this.skipWhitespace();
    this.parseValue();
    this.skipWhitespace();
    if (this.index !== this.text.length) {
      throw new CanonicalValueError("document contains trailing JSON data");
    }
  }

  private parseValue(): void {
    switch (this.current()) {
      case "{":
        this.parseObject();
        return;
      case "[":
        this.parseArray();
        return;
      case "\"":
        this.parseString();
        return;
      case "t":
        this.consumeLiteral("true");
        return;
      case "f":
        this.consumeLiteral("false");
        return;
      case "n":
        this.consumeLiteral("null");
        return;
      default:
        this.parseNumber();
    }
  }

  private parseObject(): void {
    this.consume("{");
    this.skipWhitespace();
    if (this.consumeIf("}")) return;
    const normalizedKeys = new Set<string>();
    while (true) {
      const key = normalizedString(this.parseString());
      if (normalizedKeys.has(key)) {
        throw new CanonicalValueError(
          "document has duplicate object keys after NFC normalization",
        );
      }
      normalizedKeys.add(key);
      this.skipWhitespace();
      this.consume(":");
      this.skipWhitespace();
      this.parseValue();
      this.skipWhitespace();
      if (this.consumeIf("}")) return;
      this.consume(",");
      this.skipWhitespace();
    }
  }

  private parseArray(): void {
    this.consume("[");
    this.skipWhitespace();
    if (this.consumeIf("]")) return;
    while (true) {
      this.parseValue();
      this.skipWhitespace();
      if (this.consumeIf("]")) return;
      this.consume(",");
      this.skipWhitespace();
    }
  }

  private parseString(): string {
    const start = this.index;
    this.consume("\"");
    while (this.index < this.text.length) {
      const value = this.text[this.index++];
      if (value === "\\") {
        this.index += 1;
      } else if (value === "\"") {
        return JSON.parse(this.text.slice(start, this.index)) as string;
      }
    }
    throw new CanonicalValueError("document contains an unterminated JSON string");
  }

  private parseNumber(): void {
    const start = this.index;
    while (
      this.index < this.text.length &&
      !",]} \t\n\r".includes(this.text[this.index] ?? "")
    ) {
      this.index += 1;
    }
    if (this.index === start) {
      throw new CanonicalValueError("document contains an invalid JSON value");
    }
  }

  private consumeLiteral(value: string): void {
    if (this.text.slice(this.index, this.index + value.length) !== value) {
      throw new CanonicalValueError("document contains an invalid JSON literal");
    }
    this.index += value.length;
  }

  private consume(expected: string): void {
    if (this.current() !== expected) {
      throw new CanonicalValueError(`document expected ${expected}`);
    }
    this.index += 1;
  }

  private consumeIf(expected: string): boolean {
    if (this.current() !== expected) return false;
    this.index += 1;
    return true;
  }

  private skipWhitespace(): void {
    while (this.index < this.text.length && " \t\n\r".includes(this.text[this.index] as string)) {
      this.index += 1;
    }
  }

  private current(): string | undefined {
    return this.text[this.index];
  }
}

/** Parse untrusted JSON without allowing duplicate wire keys to collapse. */
export function parseCanonicalJson(text: string, label = "document"): JsonValue {
  if (typeof text !== "string") {
    throw new CanonicalValueError(`${label} must be UTF-8 JSON text`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CanonicalValueError(`${label} is not valid JSON: ${String(error)}`);
  }
  new RawJsonKeyValidator(text).validate();
  return canonicalJsonValue(parsed, label);
}

/** Normalize the dependency-free Imbra canonical JSON value model. */
export function canonicalJsonValue(value: unknown, label = "value"): JsonValue {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return normalizedString(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new CanonicalValueError(`${label} must be finite`, "non_finite_number");
    }
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
      throw new CanonicalValueError(
        `${label} is outside the cross-language-safe integer range`,
        "unsafe_integer",
      );
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => canonicalJsonValue(item, `${label}[${index}]`));
  }
  if (typeof value !== "object") {
    throw new CanonicalValueError(`${label} is not canonical JSON data`);
  }
  const normalized = Object.entries(value as Record<string, unknown>).map(
    ([key, item]) =>
      [normalizedString(key), canonicalJsonValue(item, `${label}.${key}`)] as const,
  );
  const keys = normalized.map(([key]) => key);
  if (new Set(keys).size !== keys.length) {
    throw new CanonicalValueError(
      `${label} has keys that collide after NFC normalization`,
      "nfc_key_collision",
    );
  }
  normalized.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return Object.fromEntries(normalized);
}

export function canonicalJsonObject(value: unknown, label = "value"): JsonObject {
  const normalized = canonicalJsonValue(value, label);
  if (normalized === null || typeof normalized !== "object" || Array.isArray(normalized)) {
    throw new CanonicalValueError(`${label} must be an object`);
  }
  return normalized;
}
