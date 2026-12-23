// Generated from the pinned workspace.schema.json by tools/sync_workspace_bindings.py.
export const WORKSPACE_SCHEMA = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://imbra.ai/protocols/v1/workspace.schema.json",
  "title": "Imbra durable project workspace API",
  "$defs": {
    "extensions": {
      "type": "object",
      "maxProperties": 128,
      "propertyNames": {
        "pattern": "^[^:]+:.+$"
      }
    },
    "resource_limit": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "unit",
        "ceiling",
        "renewable"
      ],
      "properties": {
        "unit": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "ceiling": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "renewable": {
          "type": "boolean"
        }
      }
    },
    "limits": {
      "type": "object",
      "minProperties": 1,
      "maxProperties": 128,
      "propertyNames": {
        "type": "string",
        "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
      },
      "additionalProperties": {
        "$ref": "#/$defs/resource_limit"
      }
    },
    "project_create": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "id",
        "title",
        "limits",
        "max_active",
        "max_outstanding",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
        },
        "title": {
          "type": "string",
          "maxLength": 1000,
          "minLength": 1
        },
        "limits": {
          "$ref": "#/$defs/limits"
        },
        "max_active": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1000000
        },
        "max_outstanding": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1000000
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "summary": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "title",
        "revision",
        "state",
        "max_active",
        "max_outstanding"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
        },
        "title": {
          "type": "string",
          "maxLength": 1000
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "state": {
          "enum": [
            "initializing",
            "active",
            "cancelling",
            "cancelled"
          ]
        },
        "max_active": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1000000
        },
        "max_outstanding": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1000000
        }
      }
    },
    "balance_line": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "unit",
        "renewable",
        "ceiling",
        "reserved",
        "spent",
        "available"
      ],
      "properties": {
        "unit": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "renewable": {
          "type": "boolean"
        },
        "ceiling": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "reserved": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "spent": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "available": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      }
    },
    "balance": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "account",
        "revision",
        "resources"
      ],
      "properties": {
        "account": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "resources": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "additionalProperties": {
            "$ref": "#/$defs/balance_line"
          }
        }
      }
    },
    "project_list": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "items",
        "next_cursor",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/summary"
          },
          "maxItems": 100
        },
        "next_cursor": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "project_detail": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "counts",
        "balance",
        "parent_balance",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "$ref": "#/$defs/summary"
        },
        "counts": {
          "type": "object",
          "additionalProperties": {
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          }
        },
        "balance": {
          "$ref": "#/$defs/balance"
        },
        "parent_balance": {
          "$ref": "#/$defs/balance"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "workspace_policy": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "principal",
        "account",
        "max_active",
        "max_outstanding",
        "can_manage",
        "can_dispatch",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "principal": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "account": {
          "$ref": "#/$defs/balance"
        },
        "max_active": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1000000
        },
        "max_outstanding": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1000000
        },
        "can_manage": {
          "type": "boolean"
        },
        "can_dispatch": {
          "type": "boolean"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "project_cancel": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "expected_revision",
        "reason",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "reason": {
          "type": "string",
          "maxLength": 2000,
          "minLength": 1
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "project_dispatch": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "limit",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1000
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "project_pulse": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "after",
        "limit",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "after": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1000
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "project_limit": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "expected_revision",
        "resource",
        "ceiling",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "resource": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "ceiling": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "project_task": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "sequence",
        "id",
        "title",
        "milestone",
        "due",
        "assignee",
        "state",
        "error",
        "result"
      ],
      "properties": {
        "sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "title": {
          "type": "string",
          "maxLength": 1000
        },
        "milestone": {
          "type": "string",
          "maxLength": 1000
        },
        "due": {
          "anyOf": [
            {
              "type": "string",
              "maxLength": 10
            },
            {
              "type": "null"
            }
          ]
        },
        "assignee": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "state": {
          "enum": [
            "queued",
            "dispatching",
            "submitted",
            "budget_blocked",
            "completed",
            "failed",
            "cancelled",
            "blocked"
          ]
        },
        "error": {
          "anyOf": [
            {
              "type": "string",
              "maxLength": 100000
            },
            {
              "type": "null"
            }
          ]
        },
        "result": {
          "anyOf": [
            {
              "type": "string",
              "maxLength": 8000000
            },
            {
              "type": "null"
            }
          ]
        }
      }
    },
    "task_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "items",
        "next_cursor",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/project_task"
          },
          "maxItems": 1000
        },
        "next_cursor": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "change": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "revision",
        "request",
        "digest",
        "detail"
      ],
      "properties": {
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "digest": {
          "type": "string",
          "maxLength": 100
        },
        "detail": {
          "type": "object"
        }
      }
    },
    "change_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "items",
        "next_cursor",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/change"
          },
          "maxItems": 1000
        },
        "next_cursor": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "dispatch_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "outcomes",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "outcomes": {
          "type": "object",
          "maxProperties": 1000,
          "propertyNames": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "additionalProperties": {
            "type": "string"
          }
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "revision_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "revision",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "pulse_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "after",
        "remaining_cancellations",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "after": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "remaining_cancellations": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "authority": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "principals",
        "readable_scopes",
        "writable_scopes",
        "allowed_effects",
        "approvals"
      ],
      "properties": {
        "principals": {
          "type": "array",
          "uniqueItems": true,
          "items": {
            "type": "string"
          }
        },
        "readable_scopes": {
          "type": "array",
          "uniqueItems": true,
          "items": {
            "type": "string"
          }
        },
        "writable_scopes": {
          "type": "array",
          "uniqueItems": true,
          "items": {
            "type": "string"
          }
        },
        "allowed_effects": {
          "type": "array",
          "uniqueItems": true,
          "items": {
            "enum": [
              "pure",
              "read",
              "write",
              "external",
              "privileged"
            ]
          }
        },
        "approvals": {
          "type": "array",
          "uniqueItems": true,
          "items": {
            "type": "string"
          }
        }
      }
    },
    "budget": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "wall_seconds",
        "cpu_seconds",
        "accelerator_seconds",
        "memory_bytes",
        "storage_bytes",
        "network_bytes",
        "tokens",
        "cost",
        "child_depth"
      ],
      "properties": {
        "wall_seconds": {
          "type": "number",
          "minimum": 0
        },
        "cpu_seconds": {
          "type": "number",
          "minimum": 0
        },
        "accelerator_seconds": {
          "type": "number",
          "minimum": 0
        },
        "memory_bytes": {
          "type": "integer",
          "minimum": 0
        },
        "storage_bytes": {
          "type": "integer",
          "minimum": 0
        },
        "network_bytes": {
          "type": "integer",
          "minimum": 0
        },
        "tokens": {
          "type": "integer",
          "minimum": 0
        },
        "cost": {
          "type": "number",
          "minimum": 0
        },
        "child_depth": {
          "type": "integer",
          "minimum": 0
        }
      }
    },
    "work": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "work_id",
        "problem_ref",
        "program_ref",
        "node_id",
        "payload",
        "required_capabilities",
        "dependencies",
        "priority",
        "shard",
        "idempotency_key",
        "max_attempts",
        "budget",
        "authority"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "work_id": {
          "type": "string",
          "minLength": 1
        },
        "problem_ref": {
          "type": "string",
          "minLength": 1
        },
        "program_ref": {
          "type": "string",
          "minLength": 1
        },
        "node_id": {
          "type": "string",
          "minLength": 1
        },
        "payload": {
          "type": "object"
        },
        "required_capabilities": {
          "type": "array",
          "minItems": 1,
          "uniqueItems": true,
          "items": {
            "type": "string"
          }
        },
        "dependencies": {
          "type": "array",
          "uniqueItems": true,
          "items": {
            "type": "string"
          }
        },
        "priority": {
          "type": "integer"
        },
        "shard": {
          "type": "string",
          "minLength": 1
        },
        "idempotency_key": {
          "type": "string",
          "minLength": 1
        },
        "max_attempts": {
          "type": "integer",
          "minimum": 1
        },
        "budget": {
          "$ref": "#/$defs/budget"
        },
        "authority": {
          "$ref": "#/$defs/authority"
        }
      }
    },
    "task_intent": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "work",
        "title",
        "milestone",
        "due",
        "assignee",
        "resources"
      ],
      "properties": {
        "work": {
          "$ref": "#/$defs/work"
        },
        "title": {
          "type": "string",
          "maxLength": 1000,
          "minLength": 1
        },
        "milestone": {
          "type": "string",
          "maxLength": 1000
        },
        "due": {
          "anyOf": [
            {
              "type": "string",
              "maxLength": 10
            },
            {
              "type": "null"
            }
          ]
        },
        "assignee": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "resources": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "additionalProperties": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          }
        }
      }
    },
    "task_batch": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "request",
        "expected_revision",
        "tasks",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "tasks": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/task_intent"
          },
          "maxItems": 1000,
          "minItems": 1
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "plan_milestone": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "title",
        "due"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "title": {
          "type": "string",
          "maxLength": 1000,
          "minLength": 1
        },
        "due": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$"
            },
            {
              "type": "null"
            }
          ]
        }
      }
    },
    "planned_task": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "title",
        "instructions",
        "kind",
        "assignee",
        "dependencies",
        "milestone",
        "due",
        "resources"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "title": {
          "type": "string",
          "maxLength": 1000,
          "minLength": 1
        },
        "instructions": {
          "type": "string",
          "maxLength": 4000
        },
        "kind": {
          "enum": [
            "ai",
            "human"
          ]
        },
        "assignee": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "dependencies": {
          "type": "array",
          "maxItems": 1000,
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "uniqueItems": true
        },
        "milestone": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "due": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "resources": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "additionalProperties": {
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          }
        }
      }
    },
    "plan_artifact": {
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
    "plan_document": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "objective",
        "strategy",
        "criteria",
        "milestones",
        "tasks",
        "sources",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "objective": {
          "type": "string",
          "maxLength": 20000,
          "minLength": 1
        },
        "strategy": {
          "type": "string",
          "maxLength": 20000
        },
        "criteria": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "type": "string",
            "maxLength": 2000,
            "minLength": 1
          }
        },
        "milestones": {
          "type": "array",
          "maxItems": 1000,
          "items": {
            "$ref": "#/$defs/plan_milestone"
          }
        },
        "tasks": {
          "type": "array",
          "maxItems": 1000,
          "items": {
            "$ref": "#/$defs/planned_task"
          }
        },
        "sources": {
          "type": "array",
          "maxItems": 1000,
          "items": {
            "$ref": "#/$defs/plan_artifact"
          }
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "plan_write": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "request",
        "expected_revision",
        "plan",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "plan": {
          "$ref": "#/$defs/plan_document"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "plan_snapshot": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "revision",
        "digest",
        "author",
        "plan",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "digest": {
          "anyOf": [
            {
              "type": "string",
              "maxLength": 100
            },
            {
              "type": "null"
            }
          ]
        },
        "author": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "plan": {
          "anyOf": [
            {
              "$ref": "#/$defs/plan_document"
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "program_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "request",
        "expected_revision",
        "plan_revision",
        "programs",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "programs": {
          "type": "object",
          "minProperties": 1,
          "maxProperties": 1000,
          "propertyNames": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "additionalProperties": {
            "$ref": "#/$defs/plan_artifact"
          }
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "program_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "revision",
        "plan_revision",
        "tasks",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "tasks": {
          "type": "object",
          "maxProperties": 1000,
          "propertyNames": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "additionalProperties": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          }
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "result_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "task",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "result_preview_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "task",
        "role",
        "index",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "role": {
          "enum": [
            "output",
            "evidence"
          ]
        },
        "index": {
          "type": "integer",
          "minimum": 0,
          "maximum": 10000
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "task_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "task",
        "status",
        "output",
        "evidence",
        "limitations",
        "unresolved",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "status": {
          "enum": [
            "satisfied",
            "partial",
            "unsupported",
            "insufficient",
            "conflicted",
            "not_identifiable",
            "budget_exhausted",
            "failed",
            "cancelled"
          ]
        },
        "output": {
          "anyOf": [
            {
              "$ref": "#/$defs/plan_artifact"
            },
            {
              "type": "null"
            }
          ]
        },
        "evidence": {
          "type": "array",
          "maxItems": 10000,
          "items": {
            "$ref": "#/$defs/plan_artifact"
          }
        },
        "limitations": {
          "type": "array",
          "maxItems": 10000,
          "items": {
            "type": "string"
          }
        },
        "unresolved": {
          "type": "array",
          "maxItems": 10000,
          "items": {
            "type": "string"
          }
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "result_preview": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "task",
        "role",
        "index",
        "artifact",
        "format",
        "content",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "role": {
          "enum": [
            "output",
            "evidence"
          ]
        },
        "index": {
          "type": "integer",
          "minimum": 0,
          "maximum": 10000
        },
        "artifact": {
          "$ref": "#/$defs/plan_artifact"
        },
        "format": {
          "enum": [
            "text",
            "json",
            "image",
            "binary",
            "large"
          ]
        },
        "content": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 1400000
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "human_record": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "project",
        "plan_revision",
        "task",
        "actor",
        "note",
        "evidence",
        "completed_at",
        "receipt"
      ],
      "properties": {
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "actor": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "note": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "evidence": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/plan_artifact"
          }
        },
        "completed_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "receipt": {
          "$ref": "#/$defs/plan_artifact"
        }
      }
    },
    "human_completion": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "plan_revision",
        "task",
        "actor",
        "note",
        "evidence",
        "completed_at",
        "receipt",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "actor": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "note": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "evidence": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/plan_artifact"
          }
        },
        "completed_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "receipt": {
          "$ref": "#/$defs/plan_artifact"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "human_completion_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "plan_revision",
        "task",
        "request",
        "note",
        "evidence",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "note": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "evidence": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/plan_artifact"
          }
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "human_task_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "plan_revision",
        "items",
        "next_cursor",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "items": {
          "type": "array",
          "maxItems": 50,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "task",
              "completion",
              "waiting_for",
              "can_complete"
            ],
            "properties": {
              "task": {
                "type": "string",
                "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
              },
              "completion": {
                "anyOf": [
                  {
                    "$ref": "#/$defs/human_record"
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "waiting_for": {
                "type": "array",
                "maxItems": 1000,
                "items": {
                  "type": "string",
                  "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
                }
              },
              "can_complete": {
                "type": "boolean"
              }
            }
          }
        },
        "next_cursor": {
          "type": [
            "integer",
            "null"
          ],
          "minimum": 1,
          "maximum": 1000
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_batch": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "title",
        "state",
        "files"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "title": {
          "type": "string",
          "maxLength": 1000
        },
        "state": {
          "enum": [
            "open",
            "closed"
          ]
        },
        "files": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1000000
        }
      }
    },
    "library_batch_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "request",
        "title",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "title": {
          "type": "string",
          "maxLength": 1000,
          "minLength": 1
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_batch_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "batch",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "batch": {
          "$ref": "#/$defs/library_batch"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_batch_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "batches",
        "next",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "batches": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/library_batch"
          }
        },
        "next": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_empty_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_file_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "request",
        "path",
        "size_bytes",
        "media_type",
        "expected_sha256",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "path": {
          "type": "string",
          "maxLength": 2048,
          "minLength": 1
        },
        "size_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1099511627776
        },
        "media_type": {
          "type": "string",
          "maxLength": 128,
          "minLength": 1
        },
        "expected_sha256": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[a-f0-9]{64}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_upload": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "batch",
        "sequence",
        "path",
        "size_bytes",
        "received_bytes",
        "state",
        "expected_sha256",
        "media_type",
        "source",
        "chunk_bytes",
        "intent_sha256"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "batch": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "sequence": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "path": {
          "type": "string",
          "maxLength": 2048
        },
        "size_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1099511627776
        },
        "received_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1099511627776
        },
        "state": {
          "enum": [
            "uploading",
            "sealed",
            "publishing",
            "stored",
            "cancelling",
            "cancelled"
          ]
        },
        "expected_sha256": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[a-f0-9]{64}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "media_type": {
          "type": "string",
          "maxLength": 128
        },
        "source": {
          "anyOf": [
            {
              "$ref": "#/$defs/plan_artifact"
            },
            {
              "type": "null"
            }
          ]
        },
        "chunk_bytes": {
          "const": 1048576
        },
        "intent_sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        }
      }
    },
    "library_upload_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "upload",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "upload": {
          "$ref": "#/$defs/library_upload"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_file_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "files",
        "next",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "files": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/library_upload"
          }
        },
        "next": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_chunk_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "offset",
        "sha256",
        "content",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "offset": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1099511627776
        },
        "sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "content": {
          "type": "string",
          "maxLength": 1398104,
          "minLength": 1
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_upload_chunks": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "upload",
        "chunks",
        "next",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "upload": {
          "$ref": "#/$defs/library_upload"
        },
        "chunks": {
          "type": "array",
          "maxItems": 256,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "number",
              "size",
              "sha256"
            ],
            "properties": {
              "number": {
                "type": "integer",
                "minimum": 0,
                "maximum": 9007199254740991
              },
              "size": {
                "type": "integer",
                "minimum": 1,
                "maximum": 1048576
              },
              "sha256": {
                "type": "string",
                "pattern": "^[a-f0-9]{64}$"
              }
            }
          }
        },
        "next": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_queue_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "request",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_job": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "sequence",
        "upload",
        "path",
        "state",
        "cancel_requested",
        "detail",
        "item"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "sequence": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "upload": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "path": {
          "type": "string",
          "maxLength": 2048
        },
        "state": {
          "enum": [
            "queued",
            "waiting",
            "waiting_for_resources",
            "indexing",
            "reconciling",
            "cancelling",
            "completed",
            "failed",
            "cancelled"
          ]
        },
        "cancel_requested": {
          "type": "boolean"
        },
        "detail": {
          "anyOf": [
            {
              "type": "string",
              "maxLength": 128
            },
            {
              "type": "null"
            }
          ]
        },
        "item": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        }
      }
    },
    "library_job_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "job",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "job": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_job_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "job",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "job": {
          "$ref": "#/$defs/library_job"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_job_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "jobs",
        "next",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "jobs": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/library_job"
          }
        },
        "next": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_location": {
      "type": "object",
      "additionalProperties": false,
      "required": [],
      "properties": {
        "chunk": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "element": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "image": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "media_part": {
          "type": "string",
          "maxLength": 1024
        },
        "media_part_uri": {
          "type": "string",
          "maxLength": 6144
        },
        "page": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "paragraph": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "part": {
          "type": "string",
          "maxLength": 1024
        },
        "part_uri": {
          "type": "string",
          "maxLength": 6144
        },
        "relationship": {
          "type": "string",
          "maxLength": 1024
        },
        "role": {
          "type": "string",
          "maxLength": 1024
        },
        "slide": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "table": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      }
    },
    "library_part": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "ordinal",
        "kind",
        "artifact",
        "location",
        "transform",
        "fidelity"
      ],
      "properties": {
        "ordinal": {
          "type": "integer",
          "minimum": 0,
          "maximum": 20000
        },
        "kind": {
          "enum": [
            "text",
            "image",
            "table",
            "audio",
            "video",
            "file"
          ]
        },
        "artifact": {
          "$ref": "#/$defs/plan_artifact"
        },
        "location": {
          "$ref": "#/$defs/library_location"
        },
        "transform": {
          "type": "string",
          "maxLength": 80
        },
        "fidelity": {
          "enum": [
            "byte-exact-part",
            "derived"
          ]
        }
      }
    },
    "library_part_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "work",
        "items",
        "next",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "work": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "items": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/library_part"
          }
        },
        "next": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_item_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "work",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "work": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_part_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "work",
        "after",
        "limit",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "work": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "after": {
          "type": "integer",
          "minimum": 0,
          "maximum": 20000
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 100
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_preview_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "work",
        "ordinal",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "work": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "ordinal": {
          "type": "integer",
          "minimum": 0,
          "maximum": 20000
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_native_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "work",
        "number",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "work": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "number": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_preview": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "work",
        "ordinal",
        "kind",
        "artifact",
        "location",
        "transform",
        "fidelity",
        "format",
        "content",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "work": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "ordinal": {
          "type": "integer",
          "minimum": 0,
          "maximum": 20000
        },
        "kind": {
          "enum": [
            "text",
            "image",
            "table",
            "audio",
            "video",
            "file"
          ]
        },
        "artifact": {
          "$ref": "#/$defs/plan_artifact"
        },
        "location": {
          "$ref": "#/$defs/library_location"
        },
        "transform": {
          "type": "string",
          "maxLength": 80
        },
        "fidelity": {
          "enum": [
            "byte-exact-part",
            "derived"
          ]
        },
        "format": {
          "enum": [
            "text",
            "json",
            "image",
            "binary",
            "large"
          ]
        },
        "content": {
          "anyOf": [
            {
              "type": "string",
              "maxLength": 1398104
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_summary": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "work",
        "project",
        "sequence",
        "upload",
        "path",
        "source",
        "status",
        "parts",
        "kinds",
        "issue_count",
        "usage",
        "match"
      ],
      "properties": {
        "work": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "sequence": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "upload": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "path": {
          "type": "string",
          "maxLength": 2048
        },
        "source": {
          "$ref": "#/$defs/plan_artifact"
        },
        "status": {
          "enum": [
            "indexed",
            "partial",
            "stored",
            "failed"
          ]
        },
        "parts": {
          "type": "integer",
          "minimum": 0,
          "maximum": 20000
        },
        "kinds": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "audio",
            "file",
            "image",
            "table",
            "text",
            "video"
          ],
          "properties": {
            "audio": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "file": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "image": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "table": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "text": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "video": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            }
          }
        },
        "issue_count": {
          "type": "integer",
          "minimum": 0,
          "maximum": 128
        },
        "usage": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "wall_seconds",
            "cpu_seconds",
            "storage_bytes"
          ],
          "properties": {
            "wall_seconds": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "cpu_seconds": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "storage_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            }
          }
        },
        "match": {
          "anyOf": [
            {
              "type": "object",
              "additionalProperties": false,
              "required": [
                "ordinal",
                "start",
                "excerpt"
              ],
              "properties": {
                "ordinal": {
                  "type": "integer",
                  "minimum": -1,
                  "maximum": 20000
                },
                "start": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                },
                "excerpt": {
                  "type": "string",
                  "maxLength": 2000
                }
              }
            },
            {
              "type": "null"
            }
          ]
        }
      }
    },
    "library_item_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "items",
        "next",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "items": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/library_summary"
          }
        },
        "next": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_item": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "work",
        "project",
        "sequence",
        "upload",
        "path",
        "source",
        "status",
        "parts",
        "kinds",
        "issue_count",
        "usage",
        "issues",
        "parser",
        "limits",
        "process",
        "transfer",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "work": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "sequence": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "upload": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "path": {
          "type": "string",
          "maxLength": 2048
        },
        "source": {
          "$ref": "#/$defs/plan_artifact"
        },
        "status": {
          "enum": [
            "indexed",
            "partial",
            "stored",
            "failed"
          ]
        },
        "parts": {
          "type": "integer",
          "minimum": 0,
          "maximum": 20000
        },
        "kinds": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "audio",
            "file",
            "image",
            "table",
            "text",
            "video"
          ],
          "properties": {
            "audio": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "file": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "image": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "table": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "text": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "video": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            }
          }
        },
        "issue_count": {
          "type": "integer",
          "minimum": 0,
          "maximum": 128
        },
        "usage": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "wall_seconds",
            "cpu_seconds",
            "storage_bytes"
          ],
          "properties": {
            "wall_seconds": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "cpu_seconds": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "storage_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            }
          }
        },
        "issues": {
          "type": "array",
          "maxItems": 128,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "code",
              "location"
            ],
            "properties": {
              "code": {
                "type": "string",
                "maxLength": 80
              },
              "location": {
                "$ref": "#/$defs/library_location"
              }
            }
          }
        },
        "parser": {
          "type": "string",
          "maxLength": 128
        },
        "limits": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "source_bytes",
            "output_bytes",
            "part_bytes",
            "xml_bytes",
            "xml_nodes",
            "zip_members",
            "expanded_bytes",
            "items",
            "pages",
            "image_pixels",
            "memory_bytes",
            "wall_seconds"
          ],
          "properties": {
            "source_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "output_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "part_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "xml_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "xml_nodes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "zip_members": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "expanded_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "items": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "pages": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "image_pixels": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "memory_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "wall_seconds": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            }
          }
        },
        "process": {
          "type": "object",
          "maxProperties": 16,
          "additionalProperties": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": 0,
                "maximum": 9007199254740991
              },
              {
                "type": "string",
                "maxLength": 128
              },
              {
                "type": "boolean"
              }
            ]
          }
        },
        "transfer": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "size_bytes",
            "chunk_bytes",
            "chunks"
          ],
          "properties": {
            "size_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 1099511627776
            },
            "chunk_bytes": {
              "const": 1048576
            },
            "chunks": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            }
          }
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_native_chunk": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "work",
        "source",
        "number",
        "offset",
        "size_bytes",
        "sha256",
        "content",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "work": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "source": {
          "$ref": "#/$defs/plan_artifact"
        },
        "number": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "offset": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1099511627776
        },
        "size_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1048576
        },
        "sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "content": {
          "type": "string",
          "maxLength": 1398104
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_policy": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "chunk_bytes",
        "max_file_bytes",
        "max_files",
        "max_active",
        "max_outstanding",
        "extraction_limits",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "chunk_bytes": {
          "const": 1048576
        },
        "max_file_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1099511627776
        },
        "max_files": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1000000
        },
        "max_active": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1000000
        },
        "max_outstanding": {
          "type": "integer",
          "minimum": 1,
          "maximum": 1000000
        },
        "extraction_limits": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "source_bytes",
            "output_bytes",
            "part_bytes",
            "xml_bytes",
            "xml_nodes",
            "zip_members",
            "expanded_bytes",
            "items",
            "pages",
            "image_pixels",
            "memory_bytes",
            "wall_seconds"
          ],
          "properties": {
            "source_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "output_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "part_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "xml_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "xml_nodes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "zip_members": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "expanded_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "items": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "pages": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "image_pixels": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "memory_bytes": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            "wall_seconds": {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            }
          }
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "library_preparation": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "scanner",
        "count",
        "counts",
        "native_status",
        "training_status",
        "limitations"
      ],
      "properties": {
        "scanner": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "id",
            "version"
          ],
          "properties": {
            "id": {
              "const": "imbra.data.native-screen"
            },
            "version": {
              "const": "1.0.0"
            }
          }
        },
        "count": {
          "type": "integer",
          "minimum": 0,
          "maximum": 20000
        },
        "counts": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "accepted",
            "quarantined",
            "duplicate"
          ],
          "properties": {
            "accepted": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "quarantined": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "duplicate": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            }
          }
        },
        "native_status": {
          "const": "requires_modality_quality_check"
        },
        "training_status": {
          "const": "not_admitted"
        },
        "limitations": {
          "type": "array",
          "maxItems": 8,
          "items": {
            "type": "string",
            "maxLength": 1024
          }
        }
      }
    },
    "library_candidate": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "ordinal",
        "kind",
        "artifact",
        "location",
        "transform",
        "fidelity",
        "sample_id",
        "source_id",
        "status",
        "duplicate_of",
        "duplicate_group",
        "checks",
        "findings"
      ],
      "properties": {
        "ordinal": {
          "type": "integer",
          "minimum": 0,
          "maximum": 20000
        },
        "kind": {
          "enum": [
            "text",
            "image",
            "table",
            "audio",
            "video",
            "file"
          ]
        },
        "artifact": {
          "$ref": "#/$defs/plan_artifact"
        },
        "location": {
          "$ref": "#/$defs/library_location"
        },
        "transform": {
          "type": "string",
          "maxLength": 80
        },
        "fidelity": {
          "enum": [
            "byte-exact-part",
            "derived"
          ]
        },
        "sample_id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "source_id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "status": {
          "enum": [
            "accepted",
            "quarantined",
            "duplicate"
          ]
        },
        "duplicate_of": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "duplicate_group": {
          "anyOf": [
            {
              "type": "string",
              "maxLength": 256
            },
            {
              "type": "null"
            }
          ]
        },
        "checks": {
          "type": "array",
          "maxItems": 16,
          "items": {
            "type": "string",
            "maxLength": 256
          }
        },
        "findings": {
          "type": "array",
          "maxItems": 16,
          "items": {
            "type": "string",
            "maxLength": 512
          }
        }
      }
    },
    "library_candidate_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "work",
        "preparation",
        "items",
        "next",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "work": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "preparation": {
          "anyOf": [
            {
              "$ref": "#/$defs/library_preparation"
            },
            {
              "type": "null"
            }
          ]
        },
        "items": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/library_candidate"
          }
        },
        "next": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_identity": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "name",
        "kind",
        "binding"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "name": {
          "type": "string",
          "maxLength": 256,
          "minLength": 1
        },
        "kind": {
          "enum": [
            "assistant",
            "agent",
            "model"
          ]
        },
        "binding": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        }
      }
    },
    "chat_identity_version": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "revision",
        "id",
        "name",
        "kind",
        "binding"
      ],
      "properties": {
        "revision": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "name": {
          "type": "string",
          "maxLength": 256,
          "minLength": 1
        },
        "kind": {
          "enum": [
            "assistant",
            "agent",
            "model"
          ]
        },
        "binding": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        }
      }
    },
    "chat_identity_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "items",
        "next",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "items": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/chat_identity_version"
          }
        },
        "next": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_summary": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "revision",
        "title",
        "kind",
        "members",
        "archived",
        "messages",
        "activity"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "title": {
          "type": "string",
          "maxLength": 1024,
          "minLength": 1
        },
        "kind": {
          "enum": [
            "direct",
            "group"
          ]
        },
        "members": {
          "type": "array",
          "maxItems": 256,
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 1,
          "uniqueItems": true
        },
        "archived": {
          "type": "boolean"
        },
        "messages": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1000000
        },
        "activity": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      }
    },
    "chat_detail": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "id",
        "revision",
        "title",
        "kind",
        "members",
        "archived",
        "messages",
        "activity",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "title": {
          "type": "string",
          "maxLength": 1024,
          "minLength": 1
        },
        "kind": {
          "enum": [
            "direct",
            "group"
          ]
        },
        "members": {
          "type": "array",
          "maxItems": 256,
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 1,
          "uniqueItems": true
        },
        "archived": {
          "type": "boolean"
        },
        "messages": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1000000
        },
        "activity": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_create": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "request",
        "title",
        "kind",
        "members",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "title": {
          "type": "string",
          "maxLength": 1024,
          "minLength": 1
        },
        "kind": {
          "enum": [
            "direct",
            "group"
          ]
        },
        "members": {
          "type": "array",
          "maxItems": 256,
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 1,
          "uniqueItems": true
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "chat",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "chat": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_update": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "chat",
        "expected_revision",
        "title",
        "members",
        "archived",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "chat": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "title": {
          "type": "string",
          "maxLength": 1024,
          "minLength": 1
        },
        "members": {
          "type": "array",
          "maxItems": 256,
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 1,
          "uniqueItems": true
        },
        "archived": {
          "type": "boolean"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_changed": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "id",
        "revision",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "items",
        "next",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "items": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/chat_summary"
          }
        },
        "next": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_messages_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "chat",
        "after",
        "limit",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "chat": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "after": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 100
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_send": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "chat",
        "request",
        "text",
        "recipient",
        "reply_to",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "enum": [
            "1.0.0",
            "1.1.0"
          ]
        },
        "chat": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "text": {
          "type": "string",
          "maxLength": 65536,
          "minLength": 1
        },
        "recipient": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "reply_to": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        },
        "source": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        }
      },
      "allOf": [
        {
          "anyOf": [
            {
              "properties": {
                "schema_version": {
                  "const": "1.0.0"
                }
              },
              "not": {
                "required": [
                  "source"
                ]
              }
            },
            {
              "properties": {
                "schema_version": {
                  "const": "1.1.0"
                }
              },
              "required": [
                "source"
              ]
            }
          ]
        }
      ]
    },
    "chat_statement": {
      "anyOf": [
        {
          "$ref": "#/$defs/chat_human_statement"
        },
        {
          "$ref": "#/$defs/chat_reply_statement"
        }
      ]
    },
    "chat_message_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "message",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "message": {
          "$ref": "#/$defs/chat_statement"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_message_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "chat",
        "items",
        "next",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "chat": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "items": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/chat_statement"
          }
        },
        "next": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 0,
              "maximum": 9007199254740991
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_human_statement": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "id",
        "chat",
        "sequence",
        "author",
        "author_kind",
        "kind",
        "text",
        "recipient",
        "reply_to",
        "participants",
        "membership_revision",
        "created_ms",
        "previous_sha256"
      ],
      "properties": {
        "schema_version": {
          "enum": [
            "1.0.0",
            "1.2.0"
          ]
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "chat": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "sequence": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1000000
        },
        "author": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "author_kind": {
          "const": "human"
        },
        "kind": {
          "const": "statement"
        },
        "text": {
          "type": "string",
          "maxLength": 65536,
          "minLength": 1
        },
        "recipient": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "reply_to": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "participants": {
          "type": "array",
          "maxItems": 256,
          "items": {
            "$ref": "#/$defs/chat_identity"
          }
        },
        "membership_revision": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "created_ms": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "previous_sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "source": {
          "$ref": "#/$defs/chat_source_summary"
        }
      },
      "allOf": [
        {
          "anyOf": [
            {
              "properties": {
                "schema_version": {
                  "const": "1.0.0"
                }
              },
              "not": {
                "required": [
                  "source"
                ]
              }
            },
            {
              "properties": {
                "schema_version": {
                  "const": "1.2.0"
                }
              },
              "required": [
                "source"
              ]
            }
          ]
        }
      ]
    },
    "chat_reply_provenance": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "project",
        "task",
        "work_sha256",
        "source_sha256",
        "result",
        "output",
        "identity",
        "included",
        "omitted_before",
        "text_complete",
        "quality_status"
      ],
      "properties": {
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "work_sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "source_sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "result": {
          "$ref": "#/$defs/plan_artifact"
        },
        "output": {
          "$ref": "#/$defs/plan_artifact"
        },
        "identity": {
          "$ref": "#/$defs/chat_identity"
        },
        "included": {
          "type": "array",
          "minItems": 1,
          "maxItems": 64,
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          }
        },
        "omitted_before": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1000000
        },
        "text_complete": {
          "type": "boolean"
        },
        "quality_status": {
          "const": "not_evaluated"
        }
      }
    },
    "chat_reply_statement": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "id",
        "chat",
        "sequence",
        "author",
        "author_kind",
        "kind",
        "text",
        "recipient",
        "reply_to",
        "participants",
        "membership_revision",
        "created_ms",
        "previous_sha256",
        "provenance"
      ],
      "properties": {
        "schema_version": {
          "const": "1.1.0"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "chat": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "sequence": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1000000
        },
        "author": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "author_kind": {
          "enum": [
            "assistant",
            "agent",
            "model"
          ]
        },
        "kind": {
          "const": "reply"
        },
        "text": {
          "type": "string",
          "maxLength": 65536,
          "minLength": 1
        },
        "recipient": {
          "type": "null"
        },
        "reply_to": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "participants": {
          "type": "array",
          "maxItems": 256,
          "items": {
            "$ref": "#/$defs/chat_identity"
          }
        },
        "membership_revision": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "created_ms": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "previous_sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "provenance": {
          "$ref": "#/$defs/chat_reply_provenance"
        }
      }
    },
    "chat_execution_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "chat",
        "message",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "chat": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "message": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_execution": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "id",
        "chat",
        "message",
        "identity",
        "project",
        "task",
        "state",
        "detail",
        "reply",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "chat": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "message": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "identity": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "state": {
          "enum": [
            "queued",
            "active",
            "cancelling",
            "published",
            "unavailable",
            "failed",
            "cancelled"
          ]
        },
        "detail": {
          "type": "string",
          "maxLength": 2000
        },
        "reply": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      },
      "allOf": [
        {
          "anyOf": [
            {
              "properties": {
                "state": {
                  "enum": [
                    "queued",
                    "active",
                    "cancelling",
                    "unavailable",
                    "failed",
                    "cancelled"
                  ]
                },
                "reply": {
                  "type": "null"
                }
              }
            },
            {
              "properties": {
                "state": {
                  "const": "published"
                },
                "reply": {
                  "type": "string",
                  "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
                }
              }
            }
          ]
        }
      ]
    },
    "chat_submission_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "message",
        "execution",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "message": {
          "$ref": "#/$defs/chat_human_statement"
        },
        "execution": {
          "$ref": "#/$defs/chat_execution"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_source_location": {
      "type": "object",
      "additionalProperties": false,
      "required": [],
      "properties": {
        "chunk": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "element": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "image": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "media_part": {
          "type": "string",
          "maxLength": 1024
        },
        "media_part_uri": {
          "type": "string",
          "maxLength": 6144
        },
        "page": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "paragraph": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "part": {
          "type": "string",
          "maxLength": 1024
        },
        "part_uri": {
          "type": "string",
          "maxLength": 6144
        },
        "relationship": {
          "type": "string",
          "maxLength": 1024
        },
        "role": {
          "type": "string",
          "maxLength": 1024
        },
        "slide": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "table": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "path": {
          "type": "string",
          "maxLength": 2048
        }
      }
    },
    "chat_source_part": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "ordinal",
        "kind",
        "artifact",
        "location",
        "transform",
        "fidelity",
        "included_bytes",
        "complete"
      ],
      "properties": {
        "ordinal": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            {
              "type": "null"
            }
          ]
        },
        "kind": {
          "enum": [
            "text",
            "image",
            "table",
            "audio",
            "video",
            "file"
          ]
        },
        "artifact": {
          "$ref": "#/$defs/plan_artifact"
        },
        "location": {
          "$ref": "#/$defs/chat_source_location"
        },
        "transform": {
          "type": "string",
          "maxLength": 80
        },
        "fidelity": {
          "enum": [
            "byte-exact-part",
            "derived",
            "native"
          ]
        },
        "included_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 8388608
        },
        "complete": {
          "type": "boolean"
        }
      }
    },
    "chat_source_file": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "work",
        "path",
        "source",
        "status",
        "issue_count",
        "parts",
        "omitted_parts",
        "omissions"
      ],
      "properties": {
        "work": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "path": {
          "type": "string",
          "maxLength": 2048
        },
        "source": {
          "$ref": "#/$defs/plan_artifact"
        },
        "status": {
          "enum": [
            "indexed",
            "partial",
            "stored",
            "failed"
          ]
        },
        "issue_count": {
          "type": "integer",
          "minimum": 0,
          "maximum": 128
        },
        "parts": {
          "type": "array",
          "maxItems": 96,
          "items": {
            "$ref": "#/$defs/chat_source_part"
          }
        },
        "omitted_parts": {
          "type": "integer",
          "minimum": 0,
          "maximum": 20000
        },
        "omissions": {
          "type": "object",
          "additionalProperties": false,
          "required": [],
          "properties": {
            "image_limit": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "text_limit": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "unsupported_encoding": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "unsupported_modality": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "part_limit": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "text_excerpt": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            },
            "context_block_limit": {
              "type": "integer",
              "minimum": 0,
              "maximum": 20000
            }
          }
        }
      }
    },
    "chat_source_summary": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "policy",
        "files"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "policy": {
          "const": "imbra.chat-library-projection/1.0.0"
        },
        "files": {
          "type": "array",
          "minItems": 1,
          "maxItems": 16,
          "items": {
            "$ref": "#/$defs/chat_source_file"
          }
        }
      }
    },
    "chat_source_detail": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "id",
        "policy",
        "files",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "policy": {
          "const": "imbra.chat-library-projection/1.0.0"
        },
        "files": {
          "type": "array",
          "minItems": 1,
          "maxItems": 16,
          "items": {
            "$ref": "#/$defs/chat_source_file"
          }
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_source_prepare": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "works",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "works": {
          "type": "array",
          "minItems": 1,
          "maxItems": 16,
          "uniqueItems": true,
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          }
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    },
    "chat_source_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "id",
        "extensions"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "extensions": {
          "$ref": "#/$defs/extensions"
        }
      }
    }
  }
} as const;
