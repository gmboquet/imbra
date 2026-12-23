// Pinned bi-temporal claim time schema. Kept byte-identical to the Swift resource copy.
export const CLAIM_TIME_SCHEMA = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://imbra.ai/protocols/v1/claim-time.schema.json",
  "title": "When a claim was true, as distinct from when it was recorded",
  "$defs": {
    "claim_time": {
      "type": "object",
      "properties": {
        "valid_from": { "type": ["string", "null"], "minLength": 4, "maxLength": 64 },
        "valid_to": { "type": ["string", "null"], "minLength": 4, "maxLength": 64 },
        "valid_basis": { "enum": ["stated", "named", "filed", "none"] },
        "valid_evidence": { "type": ["string", "null"], "maxLength": 4096 },
        "valid_ambiguous": { "type": "boolean" },
        "valid_confidence": { "type": ["number", "null"], "minimum": 0, "maximum": 1 },
        "valid_because": { "type": ["string", "null"], "maxLength": 4096 }
      },
      "required": [
        "valid_from",
        "valid_to",
        "valid_basis",
        "valid_evidence",
        "valid_ambiguous",
        "valid_confidence",
        "valid_because"
      ],
      "additionalProperties": false
    }
  },
  "$ref": "#/$defs/claim_time"
} as const;
