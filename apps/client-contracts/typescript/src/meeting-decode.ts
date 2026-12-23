import { canonicalJsonValue } from "./canonical.js";
import { ContractDecodeError } from "./decode.js";
import { validate } from "./schema-validation.js";
import { MEETING_SCHEMA } from "./meeting-schema.js";
import type { MeetingTypes } from "./meeting.js";

/** Validate canonical meeting values against the separately pinned service protocol. */
export function decodeMeeting<K extends keyof MeetingTypes>(value: unknown, definition: K): MeetingTypes[K] {
  const normalized = canonicalJsonValue(value, "meeting document");
  const errors = validate(normalized, {
    schemaFile: "meeting.schema.json", pointer: `#/$defs/${definition}`,
    store: { load: (filename) => {
      if (filename !== "meeting.schema.json") throw new ContractDecodeError("Unsupported meeting schema reference");
      return MEETING_SCHEMA;
    } },
  });
  if (errors.length) throw new ContractDecodeError(errors.slice(0, 10).join("; "));
  return normalized as unknown as MeetingTypes[K];
}
