// Generated from the pinned knowledge-graph.schema.json by tools/sync_workspace_bindings.py.
export const KNOWLEDGE_GRAPH_SCHEMA = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://imbra.dev/protocols/v1/knowledge-graph.schema.json",
  "title": "Account-scoped native evidence graph",
  "description": "A metadata projection. Complete refers to page exhaustion within scope, never task-evidence sufficiency. Edge endpoints may be on another page. Recorded bytes are not reverified by a graph read. Semantic relationships are emitted only from explicit typed records.",
  "$defs": {
    "artifact_ref": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "artifact_id",
        "schema_id",
        "schema_version",
        "content_sha256",
        "media_type",
        "revision",
        "size_bytes"
      ],
      "properties": {
        "artifact_id": {
          "type": "string",
          "minLength": 1
        },
        "schema_id": {
          "type": "string",
          "minLength": 1
        },
        "schema_version": {
          "type": "string",
          "minLength": 1
        },
        "content_sha256": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "media_type": {
          "type": "string",
          "minLength": 1
        },
        "revision": {
          "type": "integer",
          "minimum": 1
        },
        "size_bytes": {
          "type": [
            "integer",
            "null"
          ],
          "minimum": 0
        }
      }
    },
    "locator": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "work",
        "upload",
        "path",
        "ordinal",
        "location"
      ],
      "properties": {
        "work": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 4096
        },
        "upload": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 4096
        },
        "path": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 4096
        },
        "ordinal": {
          "type": [
            "integer",
            "null"
          ],
          "minimum": 0
        },
        "location": {
          "type": "object"
        }
      }
    },
    "provenance": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_id",
        "schema_version",
        "producer",
        "model",
        "transform",
        "fidelity"
      ],
      "properties": {
        "schema_id": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 4096
        },
        "schema_version": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 4096
        },
        "producer": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 4096
        },
        "model": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 4096
        },
        "transform": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 4096
        },
        "fidelity": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 4096
        }
      }
    },
    "node": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "kind",
        "label",
        "modality",
        "availability",
        "reading",
        "detail",
        "artifact",
        "locator",
        "provenance"
      ],
      "properties": {
        "id": {
          "type": "string",
          "maxLength": 4096
        },
        "kind": {
          "enum": [
            "artifact",
            "part",
            "gap",
            "knowledge",
            "meeting",
            "segment",
            "person",
            "activity"
          ]
        },
        "label": {
          "type": "string",
          "maxLength": 4096
        },
        "modality": {
          "type": "string",
          "maxLength": 128
        },
        "availability": {
          "enum": [
            "recorded",
            "missing",
            "unknown"
          ]
        },
        "reading": {
          "enum": [
            "indexed",
            "native_only",
            "partial",
            "failed",
            "unread",
            "unknown"
          ]
        },
        "detail": {
          "type": "string",
          "maxLength": 12000
        },
        "artifact": {
          "anyOf": [
            {
              "$ref": "#/$defs/artifact_ref"
            },
            {
              "type": "null"
            }
          ]
        },
        "locator": {
          "$ref": "#/$defs/locator"
        },
        "provenance": {
          "$ref": "#/$defs/provenance"
        }
      }
    },
    "edge": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "source",
        "target",
        "kind",
        "predicate",
        "basis",
        "target_status"
      ],
      "properties": {
        "id": {
          "type": "string",
          "maxLength": 4096
        },
        "source": {
          "type": "string",
          "maxLength": 4096
        },
        "target": {
          "type": "string",
          "maxLength": 4096
        },
        "kind": {
          "enum": [
            "contains",
            "derived_from",
            "has_gap",
            "references",
            "spoken_by",
            "participated_in",
            "evidenced_by",
            "assigned_to"
          ]
        },
        "predicate": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 4096
        },
        "basis": {
          "type": "string",
          "maxLength": 12000
        },
        "target_status": {
          "enum": [
            "in_scope",
            "unavailable"
          ]
        }
      }
    },
    "scope": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "kind",
        "account",
        "sources",
        "excluded"
      ],
      "properties": {
        "kind": {
          "enum": [
            "workspace"
          ]
        },
        "account": {
          "type": "string",
          "maxLength": 4096
        },
        "sources": {
          "type": "array",
          "items": {
            "enum": [
              "library",
              "meetings",
              "knowledge"
            ]
          },
          "maxItems": 3
        },
        "excluded": {
          "type": "array",
          "items": {
            "type": "string",
            "maxLength": 12000
          },
          "maxItems": 20
        }
      }
    },
    "counts": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "nodes",
        "edges",
        "files",
        "parts",
        "unread",
        "issues"
      ],
      "properties": {
        "nodes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "edges": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "files": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "parts": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "unread": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "issues": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      }
    },
    "graph_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "scope",
        "revision",
        "nodes",
        "edges",
        "counts",
        "next_cursor",
        "complete",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "enum": [
            "1.0.0"
          ]
        },
        "scope": {
          "$ref": "#/$defs/scope"
        },
        "revision": {
          "type": "string",
          "maxLength": 256
        },
        "nodes": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/node"
          },
          "maxItems": 100
        },
        "edges": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/edge"
          },
          "maxItems": 1000
        },
        "counts": {
          "$ref": "#/$defs/counts"
        },
        "next_cursor": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 4096
        },
        "complete": {
          "type": "boolean"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        }
      }
    }
  },
  "$ref": "#/$defs/graph_page"
} as const;
