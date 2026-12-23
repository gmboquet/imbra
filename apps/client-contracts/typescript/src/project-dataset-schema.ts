// Generated from the pinned project-dataset.schema.json by tools/sync_workspace_bindings.py.
export const PROJECT_DATASET_SCHEMA = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://imbra.ai/protocols/v1/project-dataset.schema.json",
  "title": "Project dataset gathering API",
  "description": "Typed editorial collection requests and account-scoped receipts. Schema validity is not scientific acceptance, artifact custody, completion, dataset admission, or permission to send. Envelopes add schema_version/extensions only at the transport boundary; immutable nested record digests exclude transport additions. Canonical Data producers validate semantic cross-field relationships and byte budgets.",
  "$defs": {
    "dataset_artifact_ref": {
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
          "minLength": 1,
          "maxLength": 262144
        },
        "schema_id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 262144
        },
        "schema_version": {
          "type": "string",
          "minLength": 1,
          "maxLength": 262144
        },
        "content_sha256": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "media_type": {
          "type": "string",
          "minLength": 1,
          "maxLength": 262144
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "size_bytes": {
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
        }
      }
    },
    "dataset_requirement": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "statement",
        "acceptance",
        "expected_fidelity"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "statement": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "acceptance": {
          "type": "string",
          "minLength": 0,
          "maxLength": 4000
        },
        "expected_fidelity": {
          "enum": [
            "native",
            "lossless",
            "declared-loss",
            "unspecified"
          ]
        }
      }
    },
    "dataset_spec": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "title",
        "purpose",
        "requirements",
        "downstream_tasks",
        "sources"
      ],
      "properties": {
        "title": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "purpose": {
          "type": "string",
          "minLength": 1,
          "maxLength": 20000
        },
        "requirements": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_requirement"
          },
          "minItems": 1,
          "maxItems": 100
        },
        "downstream_tasks": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "sources": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        }
      },
      "description": "Canonical CollectionSpec.to_document() shape. The producer additionally enforces its 512 KiB byte budget and unique requirement IDs."
    },
    "dataset_correlation": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "integration",
        "operation",
        "remote_principal",
        "conversation",
        "message",
        "task"
      ],
      "properties": {
        "integration": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "operation": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "remote_principal": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "conversation": {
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
        "message": {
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
        "task": {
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
        "artifact": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 1000
            },
            {
              "type": "null"
            }
          ],
          "description": "Actual remote artifact, part or anchored response entry locator. Omitted or null retains the legacy canonical delivery identity; a non-null locator distinguishes entries in one response."
        }
      }
    },
    "dataset_native_locator": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "uri",
        "content_sha256",
        "size_bytes",
        "access_method",
        "schema_version"
      ],
      "properties": {
        "uri": {
          "type": "string",
          "minLength": 1,
          "maxLength": 262144
        },
        "content_sha256": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "size_bytes": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "access_method": {
          "enum": [
            "content-addressed",
            "https",
            "s3",
            "gcs",
            "file"
          ]
        },
        "schema_version": {
          "const": "1.0.0"
        }
      },
      "allOf": [
        {
          "if": {
            "properties": {
              "access_method": {
                "const": "content-addressed"
              }
            }
          },
          "then": {
            "properties": {
              "uri": {
                "type": "string",
                "pattern": "^[Ss][Hh][Aa]256:"
              }
            }
          }
        },
        {
          "if": {
            "properties": {
              "access_method": {
                "const": "https"
              }
            }
          },
          "then": {
            "properties": {
              "uri": {
                "type": "string",
                "pattern": "^[Hh][Tt][Tt][Pp][Ss]:"
              }
            }
          }
        },
        {
          "if": {
            "properties": {
              "access_method": {
                "const": "s3"
              }
            }
          },
          "then": {
            "properties": {
              "uri": {
                "type": "string",
                "pattern": "^[Ss]3:"
              }
            }
          }
        },
        {
          "if": {
            "properties": {
              "access_method": {
                "const": "gcs"
              }
            }
          },
          "then": {
            "properties": {
              "uri": {
                "type": "string",
                "pattern": "^[Gg][Ss]:"
              }
            }
          }
        },
        {
          "if": {
            "properties": {
              "access_method": {
                "const": "file"
              }
            }
          },
          "then": {
            "properties": {
              "uri": {
                "type": "string",
                "pattern": "^[Ff][Ii][Ll][Ee]:"
              }
            }
          }
        }
      ]
    },
    "dataset_native_payload": {
      "description": "Exact structural projection of imbra.data.native_reference.NativePayloadReference.to_record(). Cross-field digest/size/artifact equality, locator URI identity and canonical content integrity are checked by the existing native producer, not redefined here. Transport admits only complete lossless native envelopes.",
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "text"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.text"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "type": "string",
                  "pattern": "^[Tt][Ee][Xx][Tt]/[Pp][Ll][Aa][Ii][Nn]; [Cc][Hh][Aa][Rr][Ss][Ee][Tt]="
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "document"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.document"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.document+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "table"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.table"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.table+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "graph"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.graph"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.graph+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "image"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.image"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.image+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "audio"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.audio"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.audio+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "video"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.video"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.video+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "signal"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.signal"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.signal+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "timeseries"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.timeseries"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.timeseries+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "field"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.field"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.field+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "volume"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.volume"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.volume+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "geometry"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.geometry"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.geometry+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "mesh"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.mesh"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.mesh+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind",
            "artifact",
            "locators",
            "fidelity",
            "schema_version"
          ],
          "properties": {
            "kind": {
              "const": "tensor"
            },
            "artifact": {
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
                  "minLength": 1,
                  "maxLength": 262144
                },
                "schema_id": {
                  "const": "imbra.data.native.tensor"
                },
                "schema_version": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 262144
                },
                "content_sha256": {
                  "type": "string",
                  "pattern": "^[0-9a-f]{64}$"
                },
                "media_type": {
                  "const": "application/vnd.imbra.native.tensor+v1"
                },
                "revision": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991
                },
                "size_bytes": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991
                }
              }
            },
            "locators": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/dataset_native_locator"
              },
              "minItems": 1,
              "maxItems": 2048,
              "uniqueItems": true
            },
            "fidelity": {
              "const": "lossless_native"
            },
            "schema_version": {
              "const": "1.0.0"
            }
          }
        }
      ]
    },
    "dataset_contribution": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "native",
        "source_kind",
        "source_owner",
        "source_locator",
        "requirement_ids",
        "fidelity",
        "units",
        "coverage",
        "metadata",
        "quality",
        "loss",
        "calibration",
        "sensor",
        "simulation",
        "limitations",
        "correlation",
        "native_payload"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "native": {
          "$ref": "#/$defs/dataset_artifact_ref"
        },
        "source_kind": {
          "enum": [
            "observed",
            "derived",
            "simulated",
            "model-generated"
          ]
        },
        "source_owner": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "source_locator": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "requirement_ids": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 1,
          "maxItems": 100,
          "uniqueItems": true
        },
        "fidelity": {
          "enum": [
            "native",
            "lossless",
            "lossy",
            "unknown"
          ]
        },
        "units": {
          "type": "object",
          "maxProperties": 100,
          "propertyNames": {
            "type": "string",
            "minLength": 1,
            "maxLength": 256
          },
          "additionalProperties": {
            "type": "string",
            "minLength": 1,
            "maxLength": 256
          }
        },
        "coverage": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "metadata": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "quality": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "loss": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "calibration": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "sensor": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "simulation": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "limitations": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 4000
          },
          "minItems": 0,
          "maxItems": 100
        },
        "correlation": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_correlation"
            },
            {
              "type": "null"
            }
          ]
        },
        "native_payload": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_native_payload"
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "allOf": [
        {
          "if": {
            "properties": {
              "native_payload": {
                "type": "object"
              }
            }
          },
          "then": {
            "properties": {
              "fidelity": {
                "enum": [
                  "native",
                  "lossless"
                ]
              }
            }
          }
        }
      ],
      "description": "Canonical CollectionContribution.to_document() shape. The producer additionally enforces its 256 KiB byte budget and exact native-payload/reference consistency."
    },
    "dataset_detail": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "id",
        "revision",
        "spec",
        "spec_digest",
        "counts",
        "actor",
        "current_plan",
        "stale_reason",
        "can_contribute",
        "can_review",
        "can_prepare_delivery",
        "can_record_delivery",
        "created_at",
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
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "spec": {
          "$ref": "#/$defs/dataset_spec"
        },
        "spec_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "counts": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "contributions",
            "reviews",
            "versions",
            "deliveries"
          ],
          "properties": {
            "contributions": {
              "type": "integer",
              "minimum": 0,
              "maximum": 1000
            },
            "reviews": {
              "type": "integer",
              "minimum": 0,
              "maximum": 5000
            },
            "versions": {
              "type": "integer",
              "minimum": 0,
              "maximum": 100
            },
            "deliveries": {
              "type": "integer",
              "minimum": 0,
              "maximum": 5000
            }
          }
        },
        "actor": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "current_plan": {
          "type": "boolean"
        },
        "stale_reason": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "can_contribute": {
          "type": "boolean"
        },
        "can_review": {
          "type": "boolean"
        },
        "can_prepare_delivery": {
          "type": "boolean"
        },
        "can_record_delivery": {
          "type": "boolean"
        },
        "created_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        }
      }
    },
    "dataset_collection_record": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "id",
        "revision",
        "spec",
        "spec_digest",
        "counts",
        "actor",
        "current_plan",
        "stale_reason",
        "can_contribute",
        "can_review",
        "can_prepare_delivery",
        "can_record_delivery",
        "created_at",
        "collection_revision",
        "digest"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "spec": {
          "$ref": "#/$defs/dataset_spec"
        },
        "spec_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "counts": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "contributions",
            "reviews",
            "versions",
            "deliveries"
          ],
          "properties": {
            "contributions": {
              "type": "integer",
              "minimum": 0,
              "maximum": 1000
            },
            "reviews": {
              "type": "integer",
              "minimum": 0,
              "maximum": 5000
            },
            "versions": {
              "type": "integer",
              "minimum": 0,
              "maximum": 100
            },
            "deliveries": {
              "type": "integer",
              "minimum": 0,
              "maximum": 5000
            }
          }
        },
        "actor": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "current_plan": {
          "type": "boolean"
        },
        "stale_reason": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "can_contribute": {
          "type": "boolean"
        },
        "can_review": {
          "type": "boolean"
        },
        "can_prepare_delivery": {
          "type": "boolean"
        },
        "can_record_delivery": {
          "type": "boolean"
        },
        "created_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "collection_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        }
      }
    },
    "dataset_list": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "items",
        "next",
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
        "items": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "schema_version",
              "project",
              "collection",
              "plan_revision",
              "plan_digest",
              "task",
              "id",
              "revision",
              "spec",
              "spec_digest",
              "counts",
              "actor",
              "current_plan",
              "stale_reason",
              "can_contribute",
              "can_review",
              "can_prepare_delivery",
              "can_record_delivery",
              "created_at",
              "sequence"
            ],
            "properties": {
              "schema_version": {
                "const": "1.0.0"
              },
              "project": {
                "type": "string",
                "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
              },
              "collection": {
                "type": "string",
                "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
              },
              "plan_revision": {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              "plan_digest": {
                "type": "string",
                "pattern": "^[0-9a-f]{64}$"
              },
              "task": {
                "type": "string",
                "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
              },
              "id": {
                "type": "string",
                "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
              },
              "revision": {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              "spec": {
                "$ref": "#/$defs/dataset_spec"
              },
              "spec_digest": {
                "type": "string",
                "pattern": "^[0-9a-f]{64}$"
              },
              "counts": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "contributions",
                  "reviews",
                  "versions",
                  "deliveries"
                ],
                "properties": {
                  "contributions": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 1000
                  },
                  "reviews": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 5000
                  },
                  "versions": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 100
                  },
                  "deliveries": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 5000
                  }
                }
              },
              "actor": {
                "type": "string",
                "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
              },
              "current_plan": {
                "type": "boolean"
              },
              "stale_reason": {
                "anyOf": [
                  {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 4000
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "can_contribute": {
                "type": "boolean"
              },
              "can_review": {
                "type": "boolean"
              },
              "can_prepare_delivery": {
                "type": "boolean"
              },
              "can_record_delivery": {
                "type": "boolean"
              },
              "created_at": {
                "type": "string",
                "minLength": 1,
                "maxLength": 64
              },
              "sequence": {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              }
            }
          },
          "minItems": 0,
          "maxItems": 100
        },
        "next": {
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
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        }
      }
    },
    "dataset_contribution_record": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "native",
        "source_kind",
        "source_owner",
        "source_locator",
        "requirement_ids",
        "fidelity",
        "units",
        "coverage",
        "metadata",
        "quality",
        "loss",
        "calibration",
        "sensor",
        "simulation",
        "limitations",
        "correlation",
        "native_payload",
        "schema_version",
        "project",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "revision",
        "collection_revision",
        "digest",
        "contribution_digest",
        "contributor",
        "contributor_kind",
        "received_by",
        "created_at"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "native": {
          "$ref": "#/$defs/dataset_artifact_ref"
        },
        "source_kind": {
          "enum": [
            "observed",
            "derived",
            "simulated",
            "model-generated"
          ]
        },
        "source_owner": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "source_locator": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "requirement_ids": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 1,
          "maxItems": 100,
          "uniqueItems": true
        },
        "fidelity": {
          "enum": [
            "native",
            "lossless",
            "lossy",
            "unknown"
          ]
        },
        "units": {
          "type": "object",
          "maxProperties": 100,
          "propertyNames": {
            "type": "string",
            "minLength": 1,
            "maxLength": 256
          },
          "additionalProperties": {
            "type": "string",
            "minLength": 1,
            "maxLength": 256
          }
        },
        "coverage": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "metadata": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "quality": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "loss": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "calibration": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "sensor": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "simulation": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "limitations": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 4000
          },
          "minItems": 0,
          "maxItems": 100
        },
        "correlation": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_correlation"
            },
            {
              "type": "null"
            }
          ]
        },
        "native_payload": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_native_payload"
            },
            {
              "type": "null"
            }
          ]
        },
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "collection_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "contribution_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "contributor": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "contributor_kind": {
          "enum": [
            "human",
            "agent",
            "integration"
          ]
        },
        "received_by": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "created_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        }
      },
      "allOf": [
        {
          "if": {
            "properties": {
              "native_payload": {
                "type": "object"
              }
            }
          },
          "then": {
            "properties": {
              "fidelity": {
                "enum": [
                  "native",
                  "lossless"
                ]
              }
            }
          }
        }
      ]
    },
    "dataset_review_record": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "revision",
        "collection_revision",
        "digest",
        "id",
        "reviewer",
        "contribution_id",
        "contribution_digest",
        "requirement_ids",
        "disposition",
        "reason",
        "evidence",
        "created_at",
        "scope"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "collection_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "reviewer": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "contribution_id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "contribution_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "requirement_ids": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 1,
          "maxItems": 100,
          "uniqueItems": true
        },
        "disposition": {
          "enum": [
            "include",
            "exclude",
            "needs-work"
          ]
        },
        "reason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "evidence": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "created_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "scope": {
          "const": "project-curation"
        }
      }
    },
    "dataset_review_row": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "revision",
        "collection_revision",
        "digest",
        "id",
        "reviewer",
        "contribution_id",
        "contribution_digest",
        "requirement_ids",
        "disposition",
        "reason",
        "evidence",
        "created_at",
        "scope",
        "sequence"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "collection_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "reviewer": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "contribution_id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "contribution_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "requirement_ids": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 1,
          "maxItems": 100,
          "uniqueItems": true
        },
        "disposition": {
          "enum": [
            "include",
            "exclude",
            "needs-work"
          ]
        },
        "reason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "evidence": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "created_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "scope": {
          "const": "project-curation"
        },
        "sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        }
      }
    },
    "dataset_contribution_row": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "native",
        "source_kind",
        "source_owner",
        "source_locator",
        "requirement_ids",
        "fidelity",
        "units",
        "coverage",
        "metadata",
        "quality",
        "loss",
        "calibration",
        "sensor",
        "simulation",
        "limitations",
        "correlation",
        "native_payload",
        "schema_version",
        "project",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "revision",
        "collection_revision",
        "digest",
        "contribution_digest",
        "contributor",
        "contributor_kind",
        "received_by",
        "created_at",
        "sequence",
        "latest_reviews",
        "latest_review"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "native": {
          "$ref": "#/$defs/dataset_artifact_ref"
        },
        "source_kind": {
          "enum": [
            "observed",
            "derived",
            "simulated",
            "model-generated"
          ]
        },
        "source_owner": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "source_locator": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "requirement_ids": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 1,
          "maxItems": 100,
          "uniqueItems": true
        },
        "fidelity": {
          "enum": [
            "native",
            "lossless",
            "lossy",
            "unknown"
          ]
        },
        "units": {
          "type": "object",
          "maxProperties": 100,
          "propertyNames": {
            "type": "string",
            "minLength": 1,
            "maxLength": 256
          },
          "additionalProperties": {
            "type": "string",
            "minLength": 1,
            "maxLength": 256
          }
        },
        "coverage": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "metadata": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "quality": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "loss": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "calibration": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "sensor": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "simulation": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "limitations": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 4000
          },
          "minItems": 0,
          "maxItems": 100
        },
        "correlation": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_correlation"
            },
            {
              "type": "null"
            }
          ]
        },
        "native_payload": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_native_payload"
            },
            {
              "type": "null"
            }
          ]
        },
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "collection_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "contribution_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "contributor": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "contributor_kind": {
          "enum": [
            "human",
            "agent",
            "integration"
          ]
        },
        "received_by": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "created_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "latest_reviews": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_review_row"
          },
          "minItems": 0,
          "maxItems": 100
        },
        "latest_review": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_review_row"
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "allOf": [
        {
          "if": {
            "properties": {
              "native_payload": {
                "type": "object"
              }
            }
          },
          "then": {
            "properties": {
              "fidelity": {
                "enum": [
                  "native",
                  "lossless"
                ]
              }
            }
          }
        }
      ]
    },
    "dataset_version_record": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "revision",
        "collection_revision",
        "digest",
        "id",
        "kind",
        "spec_digest",
        "selected",
        "sources",
        "uncovered_requirements",
        "unresolved_requirements",
        "created_by",
        "created_at",
        "limitations",
        "artifact"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "collection_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "kind": {
          "const": "reviewed-collection"
        },
        "spec_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "selected": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "contribution_id",
              "contribution_digest",
              "requirement_ids",
              "reviews"
            ],
            "properties": {
              "contribution_id": {
                "type": "string",
                "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
              },
              "contribution_digest": {
                "type": "string",
                "pattern": "^[0-9a-f]{64}$"
              },
              "requirement_ids": {
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
                },
                "minItems": 1,
                "maxItems": 100,
                "uniqueItems": true
              },
              "reviews": {
                "type": "array",
                "items": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                    "id",
                    "digest",
                    "requirement"
                  ],
                  "properties": {
                    "id": {
                      "type": "string",
                      "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
                    },
                    "digest": {
                      "type": "string",
                      "pattern": "^[0-9a-f]{64}$"
                    },
                    "requirement": {
                      "type": "string",
                      "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
                    }
                  }
                },
                "minItems": 1,
                "maxItems": 100
              }
            }
          },
          "minItems": 0,
          "maxItems": 1000
        },
        "sources": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 1000,
          "uniqueItems": true
        },
        "uncovered_requirements": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "unresolved_requirements": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "created_by": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "created_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "limitations": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 4000
          },
          "minItems": 0,
          "maxItems": 100
        },
        "artifact": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_artifact_ref"
            },
            {
              "type": "null"
            }
          ]
        }
      }
    },
    "dataset_delivery": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "integration",
        "remote_principal",
        "operation",
        "artifact",
        "state",
        "conversation",
        "message",
        "remote_task",
        "receipt",
        "error"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "integration": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "remote_principal": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "operation": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "artifact": {
          "allOf": [
            {
              "$ref": "#/$defs/dataset_artifact_ref"
            },
            {
              "properties": {
                "size_bytes": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 262144
                }
              }
            }
          ]
        },
        "state": {
          "enum": [
            "prepared",
            "sending",
            "sent",
            "uncertain",
            "failed",
            "cancelled"
          ]
        },
        "conversation": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "message": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "remote_task": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "receipt": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_artifact_ref"
            },
            {
              "type": "null"
            }
          ]
        },
        "error": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "allOf": [
        {
          "if": {
            "properties": {
              "state": {
                "const": "sent"
              }
            }
          },
          "then": {
            "allOf": [
              {
                "properties": {
                  "receipt": {
                    "$ref": "#/$defs/dataset_artifact_ref"
                  }
                }
              },
              {
                "anyOf": [
                  {
                    "properties": {
                      "message": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 4000
                      }
                    }
                  },
                  {
                    "properties": {
                      "remote_task": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 4000
                      }
                    }
                  }
                ]
              }
            ]
          }
        }
      ]
    },
    "dataset_delivery_record": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "integration",
        "remote_principal",
        "operation",
        "artifact",
        "state",
        "conversation",
        "message",
        "remote_task",
        "receipt",
        "error",
        "schema_version",
        "project",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "revision",
        "collection_revision",
        "digest",
        "recorded_by",
        "previous_digest",
        "created_at",
        "scope"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "integration": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "remote_principal": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "operation": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "artifact": {
          "allOf": [
            {
              "$ref": "#/$defs/dataset_artifact_ref"
            },
            {
              "properties": {
                "size_bytes": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 262144
                }
              }
            }
          ]
        },
        "state": {
          "enum": [
            "prepared",
            "sending",
            "sent",
            "uncertain",
            "failed",
            "cancelled"
          ]
        },
        "conversation": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "message": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "remote_task": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "receipt": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_artifact_ref"
            },
            {
              "type": "null"
            }
          ]
        },
        "error": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "collection_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "recorded_by": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "previous_digest": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "created_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "scope": {
          "const": "external-delivery-only"
        }
      },
      "allOf": [
        {
          "if": {
            "properties": {
              "state": {
                "const": "sent"
              }
            }
          },
          "then": {
            "allOf": [
              {
                "properties": {
                  "receipt": {
                    "$ref": "#/$defs/dataset_artifact_ref"
                  }
                }
              },
              {
                "anyOf": [
                  {
                    "properties": {
                      "message": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 4000
                      }
                    }
                  },
                  {
                    "properties": {
                      "remote_task": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 4000
                      }
                    }
                  }
                ]
              }
            ]
          }
        }
      ]
    },
    "dataset_contributions_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "next",
        "extensions",
        "kind",
        "items"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "next": {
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
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "kind": {
          "const": "contributions"
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_contribution_row"
          },
          "minItems": 0,
          "maxItems": 100
        }
      }
    },
    "dataset_reviews_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "next",
        "extensions",
        "kind",
        "items"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "next": {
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
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "kind": {
          "const": "reviews"
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_review_row"
          },
          "minItems": 0,
          "maxItems": 100
        }
      }
    },
    "dataset_version_row": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "revision",
        "collection_revision",
        "digest",
        "id",
        "kind",
        "spec_digest",
        "selected",
        "sources",
        "uncovered_requirements",
        "unresolved_requirements",
        "created_by",
        "created_at",
        "limitations",
        "artifact",
        "sequence"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "collection_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "kind": {
          "const": "reviewed-collection"
        },
        "spec_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "selected": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "contribution_id",
              "contribution_digest",
              "requirement_ids",
              "reviews"
            ],
            "properties": {
              "contribution_id": {
                "type": "string",
                "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
              },
              "contribution_digest": {
                "type": "string",
                "pattern": "^[0-9a-f]{64}$"
              },
              "requirement_ids": {
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
                },
                "minItems": 1,
                "maxItems": 100,
                "uniqueItems": true
              },
              "reviews": {
                "type": "array",
                "items": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                    "id",
                    "digest",
                    "requirement"
                  ],
                  "properties": {
                    "id": {
                      "type": "string",
                      "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
                    },
                    "digest": {
                      "type": "string",
                      "pattern": "^[0-9a-f]{64}$"
                    },
                    "requirement": {
                      "type": "string",
                      "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
                    }
                  }
                },
                "minItems": 1,
                "maxItems": 100
              }
            }
          },
          "minItems": 0,
          "maxItems": 1000
        },
        "sources": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 1000,
          "uniqueItems": true
        },
        "uncovered_requirements": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "unresolved_requirements": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        },
        "created_by": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "created_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "limitations": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 4000
          },
          "minItems": 0,
          "maxItems": 100
        },
        "artifact": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_artifact_ref"
            },
            {
              "type": "null"
            }
          ]
        },
        "sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        }
      }
    },
    "dataset_versions_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "next",
        "extensions",
        "kind",
        "items"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "next": {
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
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "kind": {
          "const": "versions"
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_version_row"
          },
          "minItems": 0,
          "maxItems": 100
        }
      }
    },
    "dataset_deliveries_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "next",
        "extensions",
        "kind",
        "items"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "next": {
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
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "kind": {
          "const": "deliveries"
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_delivery_row"
          },
          "minItems": 0,
          "maxItems": 100
        }
      }
    },
    "dataset_records_page": {
      "oneOf": [
        {
          "$ref": "#/$defs/dataset_contributions_page"
        },
        {
          "$ref": "#/$defs/dataset_reviews_page"
        },
        {
          "$ref": "#/$defs/dataset_versions_page"
        },
        {
          "$ref": "#/$defs/dataset_deliveries_page"
        }
      ]
    },
    "dataset_event": {
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "project",
            "collection",
            "plan_revision",
            "plan_digest",
            "task",
            "revision",
            "request",
            "actor",
            "record_id",
            "record_digest",
            "created_at",
            "sequence",
            "action",
            "kind"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "plan_revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "plan_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "task": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "actor": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_id": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "created_at": {
              "type": "string",
              "minLength": 1,
              "maxLength": 64
            },
            "sequence": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "action": {
              "const": "create"
            },
            "kind": {
              "const": "collection"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "project",
            "collection",
            "plan_revision",
            "plan_digest",
            "task",
            "revision",
            "request",
            "actor",
            "record_id",
            "record_digest",
            "created_at",
            "sequence",
            "action",
            "kind"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "plan_revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "plan_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "task": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "actor": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_id": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "created_at": {
              "type": "string",
              "minLength": 1,
              "maxLength": 64
            },
            "sequence": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "action": {
              "const": "contribute"
            },
            "kind": {
              "const": "contributions"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "project",
            "collection",
            "plan_revision",
            "plan_digest",
            "task",
            "revision",
            "request",
            "actor",
            "record_id",
            "record_digest",
            "created_at",
            "sequence",
            "action",
            "kind"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "plan_revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "plan_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "task": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "actor": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_id": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "created_at": {
              "type": "string",
              "minLength": 1,
              "maxLength": 64
            },
            "sequence": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "action": {
              "const": "review"
            },
            "kind": {
              "const": "reviews"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "project",
            "collection",
            "plan_revision",
            "plan_digest",
            "task",
            "revision",
            "request",
            "actor",
            "record_id",
            "record_digest",
            "created_at",
            "sequence",
            "action",
            "kind"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "plan_revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "plan_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "task": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "actor": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_id": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "created_at": {
              "type": "string",
              "minLength": 1,
              "maxLength": 64
            },
            "sequence": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "action": {
              "const": "freeze"
            },
            "kind": {
              "const": "versions"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "project",
            "collection",
            "plan_revision",
            "plan_digest",
            "task",
            "revision",
            "request",
            "actor",
            "record_id",
            "record_digest",
            "created_at",
            "sequence",
            "action",
            "kind"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "plan_revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "plan_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "task": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "actor": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_id": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "created_at": {
              "type": "string",
              "minLength": 1,
              "maxLength": 64
            },
            "sequence": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "action": {
              "const": "delivery"
            },
            "kind": {
              "const": "deliveries"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "project",
            "collection",
            "plan_revision",
            "plan_digest",
            "task",
            "revision",
            "request",
            "actor",
            "record_id",
            "record_digest",
            "created_at",
            "sequence",
            "action",
            "kind"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "plan_revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "plan_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "task": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "actor": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_id": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "record_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "created_at": {
              "type": "string",
              "minLength": 1,
              "maxLength": 64
            },
            "sequence": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "action": {
              "const": "exchange-reconcile"
            },
            "kind": {
              "const": "collection"
            }
          }
        }
      ]
    },
    "dataset_events_page": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "next",
        "extensions",
        "items"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "next": {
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
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_event"
          },
          "minItems": 0,
          "maxItems": 100
        }
      }
    },
    "dataset_create_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "request",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "spec"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "spec": {
          "$ref": "#/$defs/dataset_spec"
        }
      }
    },
    "dataset_contribute_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "request",
        "collection",
        "expected_revision",
        "contribution"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "contribution": {
          "$ref": "#/$defs/dataset_contribution"
        }
      }
    },
    "dataset_review_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "request",
        "collection",
        "expected_revision",
        "contribution_id",
        "contribution_digest",
        "requirement_ids",
        "disposition",
        "reason",
        "evidence"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "contribution_id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "contribution_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "requirement_ids": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 1,
          "maxItems": 100,
          "uniqueItems": true
        },
        "disposition": {
          "enum": [
            "include",
            "exclude",
            "needs-work"
          ]
        },
        "reason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "evidence": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        }
      }
    },
    "dataset_freeze_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "request",
        "collection",
        "expected_revision",
        "version"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "version": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        }
      }
    },
    "dataset_delivery_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "request",
        "collection",
        "expected_revision",
        "delivery"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "delivery": {
          "$ref": "#/$defs/dataset_delivery"
        }
      }
    },
    "dataset_create_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "revision",
        "request",
        "event_sequence",
        "extensions",
        "action",
        "record"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "event_sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "action": {
          "const": "create"
        },
        "record": {
          "$ref": "#/$defs/dataset_collection_record"
        }
      }
    },
    "dataset_contribute_result": {
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "project",
            "collection",
            "revision",
            "request",
            "event_sequence",
            "extensions",
            "action",
            "record"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "event_sequence": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "contribute"
            },
            "record": {
              "$ref": "#/$defs/dataset_contribution_record"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "project",
            "collection",
            "revision",
            "request",
            "event_sequence",
            "extensions",
            "action",
            "record",
            "duplicate_delivery"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "event_sequence": {
              "type": "null"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "contribute"
            },
            "record": {
              "$ref": "#/$defs/dataset_contribution_record"
            },
            "duplicate_delivery": {
              "const": true
            }
          }
        }
      ]
    },
    "dataset_review_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "revision",
        "request",
        "event_sequence",
        "extensions",
        "action",
        "record"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "event_sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "action": {
          "const": "review"
        },
        "record": {
          "$ref": "#/$defs/dataset_review_record"
        }
      }
    },
    "dataset_freeze_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "revision",
        "request",
        "event_sequence",
        "extensions",
        "action",
        "record"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "event_sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "action": {
          "const": "freeze"
        },
        "record": {
          "$ref": "#/$defs/dataset_version_record"
        }
      }
    },
    "dataset_delivery_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "revision",
        "request",
        "event_sequence",
        "extensions",
        "action",
        "record"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "event_sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "action": {
          "const": "delivery"
        },
        "record": {
          "$ref": "#/$defs/dataset_delivery_record"
        }
      }
    },
    "dataset_mutation": {
      "oneOf": [
        {
          "$ref": "#/$defs/dataset_create_result"
        },
        {
          "$ref": "#/$defs/dataset_contribute_result"
        },
        {
          "$ref": "#/$defs/dataset_review_result"
        },
        {
          "$ref": "#/$defs/dataset_freeze_result"
        },
        {
          "$ref": "#/$defs/dataset_delivery_result"
        }
      ]
    },
    "dataset_delivery_row": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "integration",
        "remote_principal",
        "operation",
        "artifact",
        "state",
        "conversation",
        "message",
        "remote_task",
        "receipt",
        "error",
        "schema_version",
        "project",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "revision",
        "collection_revision",
        "digest",
        "recorded_by",
        "previous_digest",
        "created_at",
        "scope",
        "sequence"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "integration": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "remote_principal": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "operation": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "artifact": {
          "allOf": [
            {
              "$ref": "#/$defs/dataset_artifact_ref"
            },
            {
              "properties": {
                "size_bytes": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 262144
                }
              }
            }
          ]
        },
        "state": {
          "enum": [
            "prepared",
            "sending",
            "sent",
            "uncertain",
            "failed",
            "cancelled"
          ]
        },
        "conversation": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "message": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "remote_task": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "receipt": {
          "anyOf": [
            {
              "$ref": "#/$defs/dataset_artifact_ref"
            },
            {
              "type": "null"
            }
          ]
        },
        "error": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "collection_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "recorded_by": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "previous_digest": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "created_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "scope": {
          "const": "external-delivery-only"
        },
        "sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        }
      },
      "allOf": [
        {
          "if": {
            "properties": {
              "state": {
                "const": "sent"
              }
            }
          },
          "then": {
            "allOf": [
              {
                "properties": {
                  "receipt": {
                    "$ref": "#/$defs/dataset_artifact_ref"
                  }
                }
              },
              {
                "anyOf": [
                  {
                    "properties": {
                      "message": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 4000
                      }
                    }
                  },
                  {
                    "properties": {
                      "remote_task": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 4000
                      }
                    }
                  }
                ]
              }
            ]
          }
        }
      ]
    },
    "dataset_create_body": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "plan_revision",
        "plan_digest",
        "task",
        "spec"
      ],
      "properties": {
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "spec": {
          "$ref": "#/$defs/dataset_spec"
        }
      }
    },
    "dataset_domain_create_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "revision",
        "request",
        "event_sequence",
        "action",
        "record"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "event_sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "action": {
          "const": "create"
        },
        "record": {
          "$ref": "#/$defs/dataset_collection_record"
        }
      }
    },
    "dataset_contribute_body": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "expected_revision",
        "contribution"
      ],
      "properties": {
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "contribution": {
          "$ref": "#/$defs/dataset_contribution"
        }
      }
    },
    "dataset_domain_contribute_result": {
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "project",
            "collection",
            "revision",
            "request",
            "event_sequence",
            "action",
            "record"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "event_sequence": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "action": {
              "const": "contribute"
            },
            "record": {
              "$ref": "#/$defs/dataset_contribution_record"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "project",
            "collection",
            "revision",
            "request",
            "event_sequence",
            "action",
            "record",
            "duplicate_delivery"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "event_sequence": {
              "type": "null"
            },
            "action": {
              "const": "contribute"
            },
            "record": {
              "$ref": "#/$defs/dataset_contribution_record"
            },
            "duplicate_delivery": {
              "const": true
            }
          }
        }
      ]
    },
    "dataset_review_body": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "expected_revision",
        "contribution_id",
        "contribution_digest",
        "requirement_ids",
        "disposition",
        "reason",
        "evidence"
      ],
      "properties": {
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "contribution_id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "contribution_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "requirement_ids": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "minItems": 1,
          "maxItems": 100,
          "uniqueItems": true
        },
        "disposition": {
          "enum": [
            "include",
            "exclude",
            "needs-work"
          ]
        },
        "reason": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "evidence": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "minItems": 0,
          "maxItems": 100,
          "uniqueItems": true
        }
      }
    },
    "dataset_domain_review_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "revision",
        "request",
        "event_sequence",
        "action",
        "record"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "event_sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "action": {
          "const": "review"
        },
        "record": {
          "$ref": "#/$defs/dataset_review_record"
        }
      }
    },
    "dataset_freeze_body": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "expected_revision",
        "version"
      ],
      "properties": {
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "version": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        }
      }
    },
    "dataset_domain_freeze_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "revision",
        "request",
        "event_sequence",
        "action",
        "record"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "event_sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "action": {
          "const": "freeze"
        },
        "record": {
          "$ref": "#/$defs/dataset_version_record"
        }
      }
    },
    "dataset_delivery_body": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "expected_revision",
        "delivery"
      ],
      "properties": {
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "delivery": {
          "$ref": "#/$defs/dataset_delivery"
        }
      }
    },
    "dataset_domain_delivery_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "revision",
        "request",
        "event_sequence",
        "action",
        "record"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "event_sequence": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "action": {
          "const": "delivery"
        },
        "record": {
          "$ref": "#/$defs/dataset_delivery_record"
        }
      }
    },
    "dataset_submission_request": {
      "description": "Submit exact action arguments under one durable request identity. Project comes from the route; account/actor come from authenticated access. The body omits all envelope keys.",
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "collection",
            "request",
            "extensions",
            "action",
            "body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "create"
            },
            "body": {
              "$ref": "#/$defs/dataset_create_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "collection",
            "request",
            "extensions",
            "action",
            "body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "contribute"
            },
            "body": {
              "$ref": "#/$defs/dataset_contribute_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "collection",
            "request",
            "extensions",
            "action",
            "body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "review"
            },
            "body": {
              "$ref": "#/$defs/dataset_review_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "collection",
            "request",
            "extensions",
            "action",
            "body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "freeze"
            },
            "body": {
              "$ref": "#/$defs/dataset_freeze_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "collection",
            "request",
            "extensions",
            "action",
            "body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "delivery"
            },
            "body": {
              "$ref": "#/$defs/dataset_delivery_body"
            }
          }
        }
      ]
    },
    "dataset_domain_mutation": {
      "description": "Original producer mutation result embedded without adding transport extensions or rewriting any digest-bound nested record.",
      "oneOf": [
        {
          "$ref": "#/$defs/dataset_domain_create_result"
        },
        {
          "$ref": "#/$defs/dataset_domain_contribute_result"
        },
        {
          "$ref": "#/$defs/dataset_domain_review_result"
        },
        {
          "$ref": "#/$defs/dataset_domain_freeze_result"
        },
        {
          "$ref": "#/$defs/dataset_domain_delivery_result"
        }
      ]
    },
    "dataset_submission_rejection": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "code",
        "detail",
        "current_revision"
      ],
      "properties": {
        "code": {
          "enum": [
            "invalid_request",
            "stale_revision",
            "stale_plan",
            "fidelity_conflict",
            "record_limit",
            "domain_rejected"
          ]
        },
        "detail": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "current_revision": {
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
        }
      }
    },
    "dataset_submission_receipt": {
      "description": "Durable account/project/collection/action/request-bound decision. request_digest is semantic_hash({account,project,collection,action,request,body}) over exact canonical-normalized submitted body, without filling defaults. A rejected receipt is emitted only for explicit known domain rejection; authentication, custody, I/O, interruption, transport and response-validation errors do not establish rejection. Clients must verify all scope fields and the exact request digest before resolving pending state. request_body echoes the exact normalized submitted body for client comparison; no sibling-value equality is implied by structural schema validation.",
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "outcome",
            "accepted",
            "rejection",
            "request_body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "create"
            },
            "outcome": {
              "const": "accepted"
            },
            "accepted": {
              "$ref": "#/$defs/dataset_domain_create_result"
            },
            "rejection": {
              "type": "null"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_create_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "outcome",
            "accepted",
            "rejection",
            "request_body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "contribute"
            },
            "outcome": {
              "const": "accepted"
            },
            "accepted": {
              "$ref": "#/$defs/dataset_domain_contribute_result"
            },
            "rejection": {
              "type": "null"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_contribute_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "outcome",
            "accepted",
            "rejection",
            "request_body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "review"
            },
            "outcome": {
              "const": "accepted"
            },
            "accepted": {
              "$ref": "#/$defs/dataset_domain_review_result"
            },
            "rejection": {
              "type": "null"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_review_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "outcome",
            "accepted",
            "rejection",
            "request_body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "freeze"
            },
            "outcome": {
              "const": "accepted"
            },
            "accepted": {
              "$ref": "#/$defs/dataset_domain_freeze_result"
            },
            "rejection": {
              "type": "null"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_freeze_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "outcome",
            "accepted",
            "rejection",
            "request_body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "delivery"
            },
            "outcome": {
              "const": "accepted"
            },
            "accepted": {
              "$ref": "#/$defs/dataset_domain_delivery_result"
            },
            "rejection": {
              "type": "null"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_delivery_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "outcome",
            "accepted",
            "rejection",
            "request_body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "create"
            },
            "outcome": {
              "const": "rejected"
            },
            "accepted": {
              "type": "null"
            },
            "rejection": {
              "$ref": "#/$defs/dataset_submission_rejection"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_create_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "outcome",
            "accepted",
            "rejection",
            "request_body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "contribute"
            },
            "outcome": {
              "const": "rejected"
            },
            "accepted": {
              "type": "null"
            },
            "rejection": {
              "$ref": "#/$defs/dataset_submission_rejection"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_contribute_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "outcome",
            "accepted",
            "rejection",
            "request_body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "review"
            },
            "outcome": {
              "const": "rejected"
            },
            "accepted": {
              "type": "null"
            },
            "rejection": {
              "$ref": "#/$defs/dataset_submission_rejection"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_review_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "outcome",
            "accepted",
            "rejection",
            "request_body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "freeze"
            },
            "outcome": {
              "const": "rejected"
            },
            "accepted": {
              "type": "null"
            },
            "rejection": {
              "$ref": "#/$defs/dataset_submission_rejection"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_freeze_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "outcome",
            "accepted",
            "rejection",
            "request_body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "delivery"
            },
            "outcome": {
              "const": "rejected"
            },
            "accepted": {
              "type": "null"
            },
            "rejection": {
              "$ref": "#/$defs/dataset_submission_rejection"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_delivery_body"
            }
          }
        }
      ]
    },
    "dataset_exchange_destination": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "label",
        "integration",
        "remote_principal",
        "mode",
        "can_send",
        "can_reconcile",
        "limitation"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "label": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "integration": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "remote_principal": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "mode": {
          "enum": [
            "synthetic",
            "live"
          ]
        },
        "can_send": {
          "type": "boolean"
        },
        "can_reconcile": {
          "type": "boolean"
        },
        "limitation": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        }
      }
    },
    "dataset_exchange_destinations": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "project",
        "destinations"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "destinations": {
          "type": "array",
          "minItems": 0,
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/dataset_exchange_destination"
          }
        }
      }
    },
    "dataset_exchange_prepare_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "collection",
        "request",
        "expected_revision",
        "destination",
        "operation",
        "requirement_ids",
        "instruction",
        "native_refs"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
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
        "destination": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "operation": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "requirement_ids": {
          "type": "array",
          "minItems": 1,
          "maxItems": 100,
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "uniqueItems": true
        },
        "instruction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "native_refs": {
          "type": "array",
          "minItems": 0,
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "uniqueItems": true
        }
      }
    },
    "dataset_exchange_prepare_result": {
      "$ref": "#/$defs/dataset_delivery_result"
    },
    "dataset_exchange_send_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "collection",
        "request",
        "expected_revision",
        "delivery"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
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
        "delivery": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        }
      }
    },
    "dataset_exchange_reconcile_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "collection",
        "request",
        "expected_revision",
        "delivery"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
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
        "delivery": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        }
      }
    },
    "dataset_domain_detail": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "project",
        "collection",
        "plan_revision",
        "plan_digest",
        "task",
        "id",
        "revision",
        "spec",
        "spec_digest",
        "counts",
        "actor",
        "current_plan",
        "stale_reason",
        "can_contribute",
        "can_review",
        "can_prepare_delivery",
        "can_record_delivery",
        "created_at"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "plan_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "plan_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "task": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "spec": {
          "$ref": "#/$defs/dataset_spec"
        },
        "spec_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "counts": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "contributions",
            "reviews",
            "versions",
            "deliveries"
          ],
          "properties": {
            "contributions": {
              "type": "integer",
              "minimum": 0,
              "maximum": 1000
            },
            "reviews": {
              "type": "integer",
              "minimum": 0,
              "maximum": 5000
            },
            "versions": {
              "type": "integer",
              "minimum": 0,
              "maximum": 100
            },
            "deliveries": {
              "type": "integer",
              "minimum": 0,
              "maximum": 5000
            }
          }
        },
        "actor": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "current_plan": {
          "type": "boolean"
        },
        "stale_reason": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        },
        "can_contribute": {
          "type": "boolean"
        },
        "can_review": {
          "type": "boolean"
        },
        "can_prepare_delivery": {
          "type": "boolean"
        },
        "can_record_delivery": {
          "type": "boolean"
        },
        "created_at": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        }
      }
    },
    "dataset_exchange_observation": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "outcome",
        "remote_state",
        "contributions_admitted",
        "error"
      ],
      "properties": {
        "outcome": {
          "enum": [
            "sent",
            "uncertain",
            "failed",
            "observed",
            "waiting"
          ]
        },
        "remote_state": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 100
            },
            {
              "type": "null"
            }
          ]
        },
        "contributions_admitted": {
          "type": "integer",
          "minimum": 0,
          "maximum": 100
        },
        "error": {
          "anyOf": [
            {
              "type": "string",
              "minLength": 1,
              "maxLength": 4000
            },
            {
              "type": "null"
            }
          ]
        }
      }
    },
    "dataset_exchange_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "collection",
        "delivery",
        "observation",
        "action",
        "request",
        "request_body",
        "request_digest",
        "request_document"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "collection": {
          "$ref": "#/$defs/dataset_domain_detail"
        },
        "delivery": {
          "$ref": "#/$defs/dataset_delivery_record"
        },
        "observation": {
          "$ref": "#/$defs/dataset_exchange_observation"
        },
        "action": {
          "enum": [
            "send",
            "reconcile"
          ]
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "request_body": {
          "$ref": "#/$defs/dataset_exchange_action_body"
        },
        "request_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "request_document": {
          "$ref": "#/$defs/dataset_exchange_request_document"
        }
      },
      "description": "A bounded transport observation joined to the exact project collection and immutable delivery record. Sending, remote state and admitted external contributions do not establish scientific satisfaction or task completion. Nested records retain producer shape without added transport extensions."
    },
    "dataset_exchange_request_document": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema",
        "operation",
        "binding",
        "instruction",
        "requirement_ids",
        "native_refs"
      ],
      "properties": {
        "schema": {
          "const": "urn:imbra:dataset-request:1"
        },
        "operation": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "binding": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "project",
            "plan_revision",
            "plan_digest",
            "task",
            "collection",
            "content_revision"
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
            "plan_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "task": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "content_revision": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            }
          }
        },
        "instruction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "requirement_ids": {
          "type": "array",
          "minItems": 1,
          "maxItems": 100,
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "uniqueItems": true
        },
        "native_refs": {
          "type": "array",
          "minItems": 0,
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "uniqueItems": true
        }
      },
      "description": "Exact provisional DatasetRequest.to_document() retained in account artifact custody. The schema validates its typed projection; the producer enforces byte budgets, exact stored artifact bytes, saved-plan binding, custody and authorized destination."
    },
    "dataset_exchange_read_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "collection",
        "delivery"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "collection": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "delivery": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        }
      }
    },
    "dataset_exchange_read_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "collection",
        "delivery",
        "destination",
        "request_document"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "collection": {
          "$ref": "#/$defs/dataset_domain_detail"
        },
        "delivery": {
          "$ref": "#/$defs/dataset_delivery_record"
        },
        "destination": {
          "$ref": "#/$defs/dataset_exchange_destination"
        },
        "request_document": {
          "$ref": "#/$defs/dataset_exchange_request_document"
        }
      }
    },
    "dataset_exchange_action_body": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "expected_revision",
        "delivery"
      ],
      "properties": {
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "delivery": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        }
      }
    },
    "dataset_exchange_prepare_body": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "expected_revision",
        "destination",
        "operation",
        "requirement_ids",
        "instruction",
        "native_refs"
      ],
      "properties": {
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "destination": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "operation": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "requirement_ids": {
          "type": "array",
          "minItems": 1,
          "maxItems": 100,
          "items": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
          },
          "uniqueItems": true
        },
        "instruction": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        },
        "native_refs": {
          "type": "array",
          "minItems": 0,
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/dataset_artifact_ref"
          },
          "uniqueItems": true
        }
      }
    },
    "dataset_domain_exchange_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "collection",
        "delivery",
        "observation",
        "action",
        "request",
        "request_body",
        "request_digest",
        "request_document"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "collection": {
          "$ref": "#/$defs/dataset_domain_detail"
        },
        "delivery": {
          "$ref": "#/$defs/dataset_delivery_record"
        },
        "observation": {
          "$ref": "#/$defs/dataset_exchange_observation"
        },
        "action": {
          "enum": [
            "send",
            "reconcile"
          ]
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "request_body": {
          "$ref": "#/$defs/dataset_exchange_action_body"
        },
        "request_digest": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "request_document": {
          "$ref": "#/$defs/dataset_exchange_request_document"
        }
      },
      "description": "A bounded transport observation joined to the exact project collection and immutable delivery record. Sending, remote state and admitted external contributions do not establish scientific satisfaction or task completion. Nested records retain producer shape without added transport extensions."
    },
    "dataset_domain_exchange_prepare_result": {
      "$ref": "#/$defs/dataset_domain_delivery_result"
    },
    "dataset_exchange_submission_request": {
      "description": "Exact exchange action arguments; account and actor come from authenticated access, project from the route. Send and reconcile retain the original prepared delivery identity.",
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "collection",
            "request",
            "extensions",
            "action",
            "body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "prepare"
            },
            "body": {
              "$ref": "#/$defs/dataset_exchange_prepare_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "collection",
            "request",
            "extensions",
            "action",
            "body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "send"
            },
            "body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "collection",
            "request",
            "extensions",
            "action",
            "body"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "reconcile"
            },
            "body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            }
          }
        }
      ]
    },
    "dataset_exchange_submission_receipt": {
      "description": "Durable exchange decision with exact account/project/collection/action/request/body/digest binding. Accepted means the bounded coordinator action returned; its transport observation may remain uncertain. Only explicit known rejection establishes rejected. The nested original result has no transport extensions. Schema validates structure, not arbitrary cross-field identity equality; clients must compare scope, body and digest before resolving pending state.",
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "prepare"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_prepare_body"
            },
            "outcome": {
              "const": "accepted"
            },
            "accepted": {
              "$ref": "#/$defs/dataset_domain_exchange_prepare_result"
            },
            "rejection": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "prepare"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_prepare_body"
            },
            "outcome": {
              "const": "rejected"
            },
            "accepted": {
              "type": "null"
            },
            "rejection": {
              "$ref": "#/$defs/dataset_submission_rejection"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "send"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "outcome": {
              "const": "accepted"
            },
            "accepted": {
              "allOf": [
                {
                  "$ref": "#/$defs/dataset_domain_exchange_result"
                },
                {
                  "properties": {
                    "action": {
                      "const": "send"
                    }
                  }
                }
              ]
            },
            "rejection": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "send"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "outcome": {
              "const": "rejected"
            },
            "accepted": {
              "type": "null"
            },
            "rejection": {
              "$ref": "#/$defs/dataset_submission_rejection"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "reconcile"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "outcome": {
              "const": "accepted"
            },
            "accepted": {
              "allOf": [
                {
                  "$ref": "#/$defs/dataset_domain_exchange_result"
                },
                {
                  "properties": {
                    "action": {
                      "const": "reconcile"
                    }
                  }
                }
              ]
            },
            "rejection": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "reconcile"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "outcome": {
              "const": "rejected"
            },
            "accepted": {
              "type": "null"
            },
            "rejection": {
              "$ref": "#/$defs/dataset_submission_rejection"
            }
          }
        }
      ]
    },
    "dataset_domain_exchange_submission_receipt": {
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "action": {
              "const": "prepare"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_prepare_body"
            },
            "outcome": {
              "const": "accepted"
            },
            "accepted": {
              "$ref": "#/$defs/dataset_domain_exchange_prepare_result"
            },
            "rejection": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "action": {
              "const": "prepare"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_prepare_body"
            },
            "outcome": {
              "const": "rejected"
            },
            "accepted": {
              "type": "null"
            },
            "rejection": {
              "$ref": "#/$defs/dataset_submission_rejection"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "action": {
              "const": "send"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "outcome": {
              "const": "accepted"
            },
            "accepted": {
              "allOf": [
                {
                  "$ref": "#/$defs/dataset_domain_exchange_result"
                },
                {
                  "properties": {
                    "action": {
                      "const": "send"
                    }
                  }
                }
              ]
            },
            "rejection": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "action": {
              "const": "send"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "outcome": {
              "const": "rejected"
            },
            "accepted": {
              "type": "null"
            },
            "rejection": {
              "$ref": "#/$defs/dataset_submission_rejection"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "action": {
              "const": "reconcile"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "outcome": {
              "const": "accepted"
            },
            "accepted": {
              "allOf": [
                {
                  "$ref": "#/$defs/dataset_domain_exchange_result"
                },
                {
                  "properties": {
                    "action": {
                      "const": "reconcile"
                    }
                  }
                }
              ]
            },
            "rejection": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "action",
            "request_body",
            "outcome",
            "accepted",
            "rejection"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "action": {
              "const": "reconcile"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "outcome": {
              "const": "rejected"
            },
            "accepted": {
              "type": "null"
            },
            "rejection": {
              "$ref": "#/$defs/dataset_submission_rejection"
            }
          }
        }
      ]
    },
    "dataset_exchange_status_request": {
      "$ref": "#/$defs/dataset_exchange_submission_request"
    },
    "dataset_exchange_status_result": {
      "description": "Read-only durable lookup of one exact exchange intent. Missing and pending have no terminal receipt. Accepted and rejected carry the original matching domain receipt, without nested transport extensions. The client must compare every scope field, request_body and request_digest against the saved intent.",
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "prepare"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_prepare_body"
            },
            "state": {
              "const": "missing"
            },
            "receipt": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "prepare"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_prepare_body"
            },
            "state": {
              "const": "pending"
            },
            "receipt": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "prepare"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_prepare_body"
            },
            "state": {
              "const": "accepted"
            },
            "receipt": {
              "allOf": [
                {
                  "$ref": "#/$defs/dataset_domain_exchange_submission_receipt"
                },
                {
                  "properties": {
                    "action": {
                      "const": "prepare"
                    },
                    "outcome": {
                      "const": "accepted"
                    }
                  }
                }
              ]
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "prepare"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_prepare_body"
            },
            "state": {
              "const": "rejected"
            },
            "receipt": {
              "allOf": [
                {
                  "$ref": "#/$defs/dataset_domain_exchange_submission_receipt"
                },
                {
                  "properties": {
                    "action": {
                      "const": "prepare"
                    },
                    "outcome": {
                      "const": "rejected"
                    }
                  }
                }
              ]
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "send"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "state": {
              "const": "missing"
            },
            "receipt": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "send"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "state": {
              "const": "pending"
            },
            "receipt": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "send"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "state": {
              "const": "accepted"
            },
            "receipt": {
              "allOf": [
                {
                  "$ref": "#/$defs/dataset_domain_exchange_submission_receipt"
                },
                {
                  "properties": {
                    "action": {
                      "const": "send"
                    },
                    "outcome": {
                      "const": "accepted"
                    }
                  }
                }
              ]
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "send"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "state": {
              "const": "rejected"
            },
            "receipt": {
              "allOf": [
                {
                  "$ref": "#/$defs/dataset_domain_exchange_submission_receipt"
                },
                {
                  "properties": {
                    "action": {
                      "const": "send"
                    },
                    "outcome": {
                      "const": "rejected"
                    }
                  }
                }
              ]
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "reconcile"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "state": {
              "const": "missing"
            },
            "receipt": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "reconcile"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "state": {
              "const": "pending"
            },
            "receipt": {
              "type": "null"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "reconcile"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "state": {
              "const": "accepted"
            },
            "receipt": {
              "allOf": [
                {
                  "$ref": "#/$defs/dataset_domain_exchange_submission_receipt"
                },
                {
                  "properties": {
                    "action": {
                      "const": "reconcile"
                    },
                    "outcome": {
                      "const": "accepted"
                    }
                  }
                }
              ]
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "account",
            "project",
            "collection",
            "request",
            "request_digest",
            "extensions",
            "action",
            "request_body",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "account": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "collection": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "request_digest": {
              "type": "string",
              "pattern": "^[0-9a-f]{64}$"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "action": {
              "const": "reconcile"
            },
            "request_body": {
              "$ref": "#/$defs/dataset_exchange_action_body"
            },
            "state": {
              "const": "rejected"
            },
            "receipt": {
              "allOf": [
                {
                  "$ref": "#/$defs/dataset_domain_exchange_submission_receipt"
                },
                {
                  "properties": {
                    "action": {
                      "const": "reconcile"
                    },
                    "outcome": {
                      "const": "rejected"
                    }
                  }
                }
              ]
            }
          }
        }
      ]
    },
    "dataset_connection_config": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "label",
        "protocol",
        "enabled",
        "options"
      ],
      "properties": {
        "label": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        },
        "protocol": {
          "enum": [
            "slack",
            "a2a"
          ]
        },
        "enabled": {
          "type": "boolean"
        },
        "options": {
          "type": "object",
          "maxProperties": 32
        }
      }
    },
    "dataset_connection_check": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "revision",
        "checked_at",
        "status",
        "summary"
      ],
      "properties": {
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "checked_at": {
          "type": "number",
          "minimum": 0
        },
        "status": {
          "enum": [
            "passed",
            "failed"
          ]
        },
        "summary": {
          "type": "string",
          "minLength": 1,
          "maxLength": 4000
        }
      }
    },
    "dataset_connection": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "revision",
        "config",
        "local_principal",
        "credential_status",
        "last_test",
        "mode"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[a-z][a-z0-9_-]{0,63}$"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        },
        "config": {
          "$ref": "#/$defs/dataset_connection_config"
        },
        "local_principal": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "credential_status": {
          "enum": [
            "stored",
            "missing"
          ]
        },
        "last_test": {
          "anyOf": [
            {
              "type": "null"
            },
            {
              "$ref": "#/$defs/dataset_connection_check"
            }
          ]
        },
        "mode": {
          "enum": [
            "synthetic",
            "live"
          ]
        }
      }
    },
    "dataset_connection_list": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "project",
        "connections",
        "can_manage"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "connections": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/dataset_connection"
          }
        },
        "can_manage": {
          "type": "boolean"
        }
      }
    },
    "dataset_connection_save_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "request",
        "expected_revision",
        "config"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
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
        "config": {
          "$ref": "#/$defs/dataset_connection_config"
        },
        "credentials": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "token"
          ],
          "properties": {
            "token": {
              "type": "string",
              "minLength": 1,
              "maxLength": 4096
            },
            "signing_secret": {
              "type": "string",
              "minLength": 1,
              "maxLength": 4096
            }
          }
        }
      }
    },
    "dataset_connection_remove_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "request",
        "expected_revision"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        }
      }
    },
    "dataset_connection_test_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "expected_revision"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "expected_revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991
        }
      }
    },
    "dataset_connection_mutation_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "project",
        "request",
        "connection",
        "removed"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "connection": {
          "$ref": "#/$defs/dataset_connection"
        },
        "removed": {
          "type": "boolean"
        }
      }
    },
    "dataset_connection_test_result": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "project",
        "connection"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "project": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        },
        "connection": {
          "$ref": "#/$defs/dataset_connection"
        }
      }
    },
    "dataset_connection_status_request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version",
        "extensions",
        "request"
      ],
      "properties": {
        "schema_version": {
          "const": "1.0.0"
        },
        "extensions": {
          "type": "object",
          "maxProperties": 128,
          "propertyNames": {
            "pattern": "^[^:]+:.+$"
          }
        },
        "request": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
        }
      }
    },
    "dataset_connection_status_result": {
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "extensions",
            "project",
            "connection_id",
            "request",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "connection_id": {
              "type": "string",
              "pattern": "^[a-z][a-z0-9_-]{0,63}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "state": {
              "const": "saved"
            },
            "receipt": {
              "$ref": "#/$defs/dataset_connection_mutation_result"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "schema_version",
            "extensions",
            "project",
            "connection_id",
            "request",
            "state",
            "receipt"
          ],
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            },
            "extensions": {
              "type": "object",
              "maxProperties": 128,
              "propertyNames": {
                "pattern": "^[^:]+:.+$"
              }
            },
            "project": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "connection_id": {
              "type": "string",
              "pattern": "^[a-z][a-z0-9_-]{0,63}$"
            },
            "request": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$"
            },
            "state": {
              "enum": [
                "missing",
                "pending"
              ]
            },
            "receipt": {
              "type": "null"
            }
          }
        }
      ]
    }
  }
} as const;
