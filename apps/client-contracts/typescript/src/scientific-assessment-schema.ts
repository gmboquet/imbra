// Pinned scientific assessment transport schema.
export const SCIENTIFIC_ASSESSMENT_SCHEMA = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://imbra.ai/protocols/v1/scientific-assessment.schema.json",
  "title": "Scientific assessment receipt transport, not scientific admission",
  "$defs": {
    "artifact": {
      "type": "object",
      "properties": {
        "artifact_id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "schema_id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "schema_version": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "content_sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "media_type": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "revision": {
          "type": "integer",
          "minimum": 1
        },
        "size_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1048576
        }
      },
      "required": [
        "artifact_id",
        "schema_id",
        "schema_version",
        "content_sha256",
        "media_type",
        "revision",
        "size_bytes"
      ],
      "additionalProperties": false
    },
    "criterion": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "source": {
          "type": "object",
          "properties": {
            "receipt_sha256": {
              "type": "string",
              "pattern": "^[a-f0-9]{64}$"
            },
            "json_pointer": {
              "type": "string",
              "maxLength": 2048,
              "pattern": "^(/.*)?$"
            }
          },
          "required": [
            "receipt_sha256",
            "json_pointer"
          ],
          "additionalProperties": false
        },
        "value": {
          "oneOf": [
            {
              "type": "object",
              "properties": {
                "kind": {
                  "const": "number"
                },
                "value": {
                  "type": "number"
                }
              },
              "required": [
                "kind",
                "value"
              ],
              "additionalProperties": false
            },
            {
              "type": "object",
              "properties": {
                "kind": {
                  "const": "boolean"
                },
                "value": {
                  "type": "boolean"
                }
              },
              "required": [
                "kind",
                "value"
              ],
              "additionalProperties": false
            }
          ]
        },
        "comparison": {
          "anyOf": [
            {
              "type": "object",
              "properties": {
                "operator": {
                  "enum": [
                    "lt",
                    "lte",
                    "eq",
                    "gte",
                    "gt"
                  ]
                },
                "threshold": {
                  "type": [
                    "number",
                    "boolean"
                  ]
                }
              },
              "required": [
                "operator",
                "threshold"
              ],
              "additionalProperties": false
            },
            {
              "type": "null"
            }
          ]
        },
        "producer_verdict": {
          "enum": [
            "passed",
            "rejected",
            "not_evaluated",
            "pending",
            "unknown"
          ]
        },
        "unit": {
          "type": "string",
          "maxLength": 16000
        }
      },
      "required": [
        "id",
        "source",
        "value",
        "comparison",
        "producer_verdict",
        "unit"
      ],
      "additionalProperties": false
    },
    "assessment": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "label": {
          "type": "string",
          "maxLength": 16000
        },
        "producer": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "execution": {
          "type": "object",
          "properties": {
            "status": {
              "enum": [
                "completed",
                "failed",
                "running",
                "pending",
                "cancelled",
                "unknown"
              ]
            },
            "reason": {
              "anyOf": [
                {
                  "type": "string",
                  "maxLength": 16000
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": [
            "status",
            "reason"
          ],
          "additionalProperties": false
        },
        "numerical_assessment": {
          "type": "object",
          "properties": {
            "verdict": {
              "enum": [
                "passed",
                "rejected",
                "not_evaluated",
                "pending",
                "unknown"
              ]
            },
            "reason": {
              "anyOf": [
                {
                  "type": "string",
                  "maxLength": 16000
                },
                {
                  "type": "null"
                }
              ]
            },
            "criterion_ids": {
              "type": "array",
              "items": {
                "type": "string",
                "minLength": 1,
                "maxLength": 1024
              },
              "minItems": 0,
              "maxItems": 100
            }
          },
          "required": [
            "verdict",
            "reason",
            "criterion_ids"
          ],
          "additionalProperties": false
        },
        "predictive_assessment": {
          "type": "object",
          "properties": {
            "verdict": {
              "enum": [
                "passed",
                "rejected",
                "not_evaluated",
                "pending",
                "unknown"
              ]
            },
            "reason": {
              "anyOf": [
                {
                  "type": "string",
                  "maxLength": 16000
                },
                {
                  "type": "null"
                }
              ]
            },
            "scheduled": {
              "type": "boolean"
            }
          },
          "required": [
            "verdict",
            "reason",
            "scheduled"
          ],
          "additionalProperties": false
        },
        "uncertainty": {
          "type": "object",
          "properties": {
            "weight_kind": {
              "enum": [
                "scenario",
                "bayesian_bootstrap_predictive"
              ]
            },
            "calibrated_flood_probability": {
              "type": "null"
            },
            "weights_available": {
              "type": "boolean"
            }
          },
          "required": [
            "weight_kind",
            "calibrated_flood_probability"
          ],
          "additionalProperties": false
        },
        "source_receipt": {
          "type": "object",
          "properties": {
            "path": {
              "type": "string",
              "maxLength": 16000
            },
            "sha256": {
              "type": "string",
              "pattern": "^[a-f0-9]{64}$"
            },
            "artifact_ref": {
              "anyOf": [
                {
                  "$ref": "#/$defs/artifact"
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": [
            "path",
            "sha256",
            "artifact_ref"
          ],
          "additionalProperties": false
        },
        "limitations": {
          "type": "array",
          "items": {
            "type": "string",
            "maxLength": 16000
          },
          "minItems": 0,
          "maxItems": 100
        },
        "external_identity": {
          "type": "object",
          "properties": {
            "producer_run_id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 1024
            },
            "platform_binding_status": {
              "const": "unbound"
            },
            "project_id": {
              "type": "null"
            },
            "task_id": {
              "type": "null"
            },
            "result_id": {
              "type": "null"
            },
            "run_id": {
              "type": "null"
            },
            "artifact_ref": {
              "type": "null"
            }
          },
          "required": [
            "producer_run_id",
            "platform_binding_status",
            "project_id",
            "task_id",
            "result_id",
            "run_id",
            "artifact_ref"
          ],
          "additionalProperties": false
        },
        "interpretation_model": {
          "type": "object",
          "properties": {
            "requested": {
              "anyOf": [
                {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 1024
                },
                {
                  "type": "null"
                }
              ]
            },
            "reported": {
              "anyOf": [
                {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 1024
                },
                {
                  "type": "null"
                }
              ]
            },
            "reason": {
              "anyOf": [
                {
                  "type": "string",
                  "maxLength": 16000
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": [
            "requested",
            "reported"
          ],
          "additionalProperties": false
        },
        "criteria": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/criterion"
          },
          "minItems": 0,
          "maxItems": 100
        },
        "scope": {
          "type": "object",
          "maxProperties": 100
        }
      },
      "required": [
        "id",
        "label",
        "producer",
        "execution",
        "numerical_assessment",
        "predictive_assessment",
        "uncertainty",
        "source_receipt",
        "limitations",
        "external_identity",
        "interpretation_model",
        "criteria",
        "scope"
      ],
      "additionalProperties": false
    },
    "lineage": {
      "type": "object",
      "properties": {
        "result": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "result_receipt_sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "predecessor": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "predecessor_receipt_sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "reason": {
          "type": "string",
          "maxLength": 16000
        }
      },
      "required": [
        "result",
        "result_receipt_sha256",
        "predecessor",
        "predecessor_receipt_sha256",
        "reason"
      ],
      "additionalProperties": false
    },
    "proposal": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "scientific-assessment-proposal/2"
        },
        "created_utc": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "consumer_integration_status": {
          "type": "string",
          "maxLength": 16000
        },
        "unknown_schema_policy": {
          "type": "string",
          "maxLength": 16000
        },
        "intended_interpretation_provider": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 1024
            },
            {
              "type": "null"
            }
          ]
        },
        "assessments": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/assessment"
          },
          "minItems": 1,
          "maxItems": 100
        },
        "lineage": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/lineage"
          },
          "minItems": 0,
          "maxItems": 100
        },
        "previous_collection": {
          "type": "object",
          "properties": {
            "path": {
              "type": "string",
              "maxLength": 16000
            },
            "sha256": {
              "type": "string",
              "pattern": "^[a-f0-9]{64}$"
            }
          },
          "required": [
            "path",
            "sha256"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "schema_version",
        "created_utc",
        "consumer_integration_status",
        "unknown_schema_policy",
        "intended_interpretation_provider",
        "assessments",
        "lineage",
        "previous_collection"
      ],
      "additionalProperties": false
    },
    "binding": {
      "type": "object",
      "properties": {
        "kind": {
          "const": "receipt_import"
        },
        "project": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "task": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "run_id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1024
        },
        "problem_sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "program_sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        },
        "operation_id": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$"
        }
      },
      "required": [
        "kind",
        "project",
        "task",
        "run_id",
        "problem_sha256",
        "program_sha256",
        "operation_id"
      ],
      "additionalProperties": false
    },
    "collection": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "kind": {
          "const": "scientific_assessments"
        },
        "source_collection": {
          "$ref": "#/$defs/artifact"
        },
        "binding": {
          "anyOf": [
            {
              "$ref": "#/$defs/binding"
            },
            {
              "type": "null"
            }
          ]
        },
        "assessments": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/assessment"
          },
          "minItems": 1,
          "maxItems": 100
        },
        "lineage": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/lineage"
          },
          "minItems": 0,
          "maxItems": 100
        },
        "extensions": {
          "type": "object",
          "maxProperties": 100,
          "propertyNames": {
            "pattern": "^[A-Za-z][A-Za-z0-9_.-]*:[A-Za-z0-9_.-]+$"
          }
        }
      },
      "required": [
        "schema_version",
        "kind",
        "source_collection",
        "binding",
        "assessments",
        "lineage",
        "extensions"
      ],
      "additionalProperties": false
    },
    "block": {
      "type": "object",
      "properties": {
        "artifact": {
          "$ref": "#/$defs/artifact"
        },
        "content_base64": {
          "type": "string",
          "maxLength": 1398104
        }
      },
      "required": [
        "artifact",
        "content_base64"
      ],
      "additionalProperties": false
    },
    "package": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "kind": {
          "const": "scientific_assessment_package"
        },
        "collection": {
          "$ref": "#/$defs/block"
        },
        "sources": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/block"
          },
          "minItems": 2,
          "maxItems": 101
        },
        "extensions": {
          "type": "object",
          "maxProperties": 100,
          "propertyNames": {
            "pattern": "^[A-Za-z][A-Za-z0-9_.-]*:[A-Za-z0-9_.-]+$"
          }
        }
      },
      "required": [
        "schema_version",
        "kind",
        "collection",
        "sources",
        "extensions"
      ],
      "additionalProperties": false
    }
  }
} as const;
