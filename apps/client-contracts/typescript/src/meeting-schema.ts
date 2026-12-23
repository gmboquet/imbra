// Generated from the pinned meeting.schema.json by tools/sync_workspace_bindings.py.
export const MEETING_SCHEMA = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://imbra.dev/protocols/v1/meeting.schema.json",
  "title": "Account-scoped meeting capture and speaker evidence",
  "description": "Local speech output remains evidence, voice suggestions require user confirmation. Audio and timestamped segments preserve provenance.",
  "$defs": {
    "meeting_audio": {
      "type": "object",
      "properties": {
        "sha256": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "size_bytes": {
          "type": "integer",
          "minimum": 1,
          "maximum": 62914560
        },
        "received_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 62914560
        },
        "media_type": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        }
      },
      "required": [
        "sha256",
        "size_bytes",
        "received_bytes",
        "media_type"
      ],
      "additionalProperties": false
    },
    "meeting_segment": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "start_ms": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "end_ms": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "text": {
          "type": "string",
          "minLength": 1,
          "maxLength": 65536
        },
        "speaker": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 128
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "required": [
        "id",
        "start_ms",
        "end_ms",
        "text",
        "speaker"
      ],
      "additionalProperties": false
    },
    "meeting_candidate": {
      "type": "object",
      "properties": {
        "person_id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "score": {
          "type": "number",
          "minimum": -1,
          "maximum": 1
        }
      },
      "required": [
        "person_id",
        "name",
        "score"
      ],
      "additionalProperties": false
    },
    "meeting_speaker": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "person_id": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 256
            },
            {
              "type": "null"
            }
          ]
        },
        "name": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 256
            },
            {
              "type": "null"
            }
          ]
        },
        "match_state": {
          "enum": [
            "unmatched",
            "suggested",
            "ambiguous",
            "confirmed"
          ]
        },
        "candidates": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/meeting_candidate"
          },
          "maxItems": 5
        }
      },
      "required": [
        "id",
        "person_id",
        "name",
        "match_state",
        "candidates"
      ],
      "additionalProperties": false
    },
    "meeting_activity": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "text": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4096
        },
        "kind": {
          "enum": [
            "action",
            "decision",
            "question",
            "update"
          ]
        },
        "segment_ids": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 128
          },
          "maxItems": 100
        },
        "speaker": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 128
            },
            {
              "type": "null"
            }
          ]
        },
        "status": {
          "enum": [
            "proposed",
            "confirmed",
            "dismissed"
          ]
        }
      },
      "required": [
        "id",
        "text",
        "kind",
        "segment_ids",
        "speaker",
        "status"
      ],
      "additionalProperties": false
    },
    "meeting_summary": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "title": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "started_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "duration_ms": {
          "type": "integer",
          "minimum": 1,
          "maximum": 86400000
        },
        "state": {
          "enum": [
            "uploading",
            "saved",
            "processing",
            "transcribed",
            "unavailable",
            "failed"
          ]
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "audio": {
          "$ref": "#/$defs/meeting_audio"
        },
        "error": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 1000
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "required": [
        "id",
        "title",
        "started_at",
        "duration_ms",
        "state",
        "revision",
        "audio",
        "error"
      ],
      "additionalProperties": false
    },
    "meeting_detail": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "title": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "started_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "duration_ms": {
          "type": "integer",
          "minimum": 1,
          "maximum": 86400000
        },
        "state": {
          "enum": [
            "uploading",
            "saved",
            "processing",
            "transcribed",
            "unavailable",
            "failed"
          ]
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "audio": {
          "$ref": "#/$defs/meeting_audio"
        },
        "error": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 1000
            },
            {
              "type": "null"
            }
          ]
        },
        "model": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 256
            },
            {
              "type": "null"
            }
          ]
        },
        "embedding_model": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 256
            },
            {
              "type": "null"
            }
          ]
        },
        "segments": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/meeting_segment"
          },
          "maxItems": 10000
        },
        "speakers": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/meeting_speaker"
          },
          "maxItems": 128
        },
        "activities": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/meeting_activity"
          },
          "maxItems": 1000
        },
        "chunk_receipts": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/meeting_chunk_receipt"
          },
          "maxItems": 60
        }
      },
      "required": [
        "id",
        "title",
        "started_at",
        "duration_ms",
        "state",
        "revision",
        "audio",
        "error",
        "model",
        "embedding_model",
        "segments",
        "speakers",
        "activities",
        "chunk_receipts"
      ],
      "additionalProperties": false
    },
    "meeting_person": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "id",
        "name",
        "revision"
      ],
      "additionalProperties": false
    },
    "meeting_policy": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "available": {
          "type": "boolean"
        },
        "voice_available": {
          "type": "boolean"
        },
        "model": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 256
            },
            {
              "type": "null"
            }
          ]
        },
        "embedding_model": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 256
            },
            {
              "type": "null"
            }
          ]
        },
        "max_audio_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "chunk_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "detail": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "match_threshold": {
          "type": "number"
        },
        "ambiguity_margin": {
          "type": "number"
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "available",
        "voice_available",
        "model",
        "embedding_model",
        "max_audio_bytes",
        "chunk_bytes",
        "detail",
        "match_threshold",
        "ambiguity_margin",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_result": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "meeting": {
          "$ref": "#/$defs/meeting_detail"
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "meeting",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_page": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/meeting_summary"
          },
          "maxItems": 100
        },
        "next": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 256
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "items",
        "next",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_people": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/meeting_person"
          },
          "maxItems": 100
        },
        "next": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 256
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "items",
        "next",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_create": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "request": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "title": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "started_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "duration_ms": {
          "type": "integer",
          "minimum": 1,
          "maximum": 86400000
        },
        "media_type": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "size_bytes": {
          "type": "integer",
          "minimum": 1,
          "maximum": 62914560
        },
        "sha256": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "request",
        "title",
        "started_at",
        "duration_ms",
        "media_type",
        "size_bytes",
        "sha256",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_read": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "meeting": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "meeting",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_chunk": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "meeting": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "offset": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "sha256": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "content": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1398104
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "meeting",
        "offset",
        "sha256",
        "content",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_chunk_read": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "meeting": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "offset": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "meeting",
        "offset",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_chunk_result": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "meeting": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "offset": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "sha256": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "content": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1398104
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "meeting",
        "offset",
        "sha256",
        "content",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_upload_result": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "meeting": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "received_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "meeting",
        "received_bytes",
        "revision",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_transcribe": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "meeting": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "request": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "meeting",
        "request",
        "expected_revision",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_speaker_confirm": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "meeting": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "request": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "speaker": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "person_id": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 256
            },
            {
              "type": "null"
            }
          ]
        },
        "name": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 256
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "meeting",
        "request",
        "expected_revision",
        "speaker",
        "person_id",
        "name",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_activity_confirm": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "meeting": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "request": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "activity": {
          "type": "string",
          "minLength": 1,
          "maxLength": 256
        },
        "status": {
          "enum": [
            "confirmed",
            "dismissed"
          ]
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "required": [
        "schema_version",
        "meeting",
        "request",
        "expected_revision",
        "activity",
        "status",
        "extensions"
      ],
      "additionalProperties": false
    },
    "meeting_chunk_receipt": {
      "type": "object",
      "required": [
        "offset",
        "sha256",
        "size_bytes"
      ],
      "properties": {
        "offset": {
          "type": "integer",
          "minimum": 0
        },
        "sha256": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "size_bytes": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1048576
        }
      },
      "additionalProperties": false
    },
    "meeting_extensions": {
      "type": "object",
      "propertyNames": {
        "pattern": "^[^:]+:.+$"
      },
      "additionalProperties": true
    },
    "meeting_person_meeting": {
      "type": "object",
      "required": [
        "meeting",
        "speaker_ids",
        "activities"
      ],
      "properties": {
        "meeting": {
          "$ref": "#/$defs/meeting_summary"
        },
        "speaker_ids": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "maxItems": 128
        },
        "activities": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/meeting_activity"
          },
          "maxItems": 1000
        }
      },
      "additionalProperties": false
    },
    "meeting_person_request": {
      "type": "object",
      "required": [
        "schema_version",
        "person",
        "after",
        "limit",
        "snapshot",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "person": {
          "type": "string",
          "minLength": 1
        },
        "after": {
          "type": "string"
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 50
        },
        "snapshot": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "additionalProperties": false
    },
    "meeting_person_result": {
      "type": "object",
      "required": [
        "schema_version",
        "person",
        "items",
        "next",
        "snapshot",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "person": {
          "$ref": "#/$defs/meeting_person"
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/meeting_person_meeting"
          },
          "maxItems": 50
        },
        "next": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        },
        "snapshot": {
          "type": "string",
          "minLength": 1
        },
        "extensions": {
          "$ref": "#/$defs/meeting_extensions"
        }
      },
      "additionalProperties": false
    }
  }
} as const;
