import { canonicalJsonValue } from "./canonical.js";
import { ContractDecodeError } from "./decode.js";
import { validate } from "./schema-validation.js";
import { SCIENTIFIC_ASSESSMENT_SCHEMA } from "./scientific-assessment-schema.js";
import type { ArtifactRef, JsonObject } from "./models.js";

export type ScientificVerdict = "passed" | "rejected" | "not_evaluated" | "pending" | "unknown";
export interface ScientificCriterion {
  id: string;
  source: { receipt_sha256: string; json_pointer: string };
  value: { kind: "number"; value: number } | { kind: "boolean"; value: boolean };
  comparison: { operator: "lt" | "lte" | "eq" | "gte" | "gt"; threshold: number | boolean } | null;
  producer_verdict: ScientificVerdict;
  unit: string;
}
export interface ScientificAssessment {
  id: string; label: string; producer: string;
  execution: { status: "completed" | "failed" | "running" | "pending" | "cancelled" | "unknown"; reason: string | null };
  numerical_assessment: { verdict: ScientificVerdict; reason: string | null; criterion_ids: string[] };
  predictive_assessment: { verdict: ScientificVerdict; reason: string | null; scheduled: boolean };
  uncertainty: { weight_kind: "scenario" | "bayesian_bootstrap_predictive"; calibrated_flood_probability: null; weights_available?: boolean };
  source_receipt: { path: string; sha256: string; artifact_ref: ArtifactRef | null };
  limitations: string[];
  external_identity: { producer_run_id: string; platform_binding_status: "unbound"; project_id: null; task_id: null; result_id: null; run_id: null; artifact_ref: null };
  interpretation_model: { requested: string | null; reported: string | null; reason?: string | null };
  criteria: ScientificCriterion[]; scope: JsonObject;
}
export interface ScientificLineage { result: string; result_receipt_sha256: string; predecessor: string; predecessor_receipt_sha256: string; reason: string }
export interface ScientificBinding { kind: "receipt_import"; project: string; task: string; run_id: string; problem_sha256: string; program_sha256: string; operation_id: string }
export interface ScientificCollection {
  schema_version: "1.0.0"; kind: "scientific_assessments"; source_collection: ArtifactRef;
  binding: ScientificBinding | null; assessments: ScientificAssessment[]; lineage: ScientificLineage[]; extensions: JsonObject;
}
export interface ScientificProposal {
  schema_version: "scientific-assessment-proposal/2"; created_utc: string; consumer_integration_status: string;
  unknown_schema_policy: string; intended_interpretation_provider: string | null;
  assessments: ScientificAssessment[]; lineage: ScientificLineage[]; previous_collection: { path: string; sha256: string };
}
export interface ScientificBlock { artifact: ArtifactRef; content_base64: string }
export interface ScientificPackage {
  schema_version: "1.0.0"; kind: "scientific_assessment_package"; collection: ScientificBlock; sources: ScientificBlock[]; extensions: JsonObject;
}
export interface ScientificTypes { collection: ScientificCollection; proposal: ScientificProposal; package: ScientificPackage }

/** Decode structure only; applications must separately verify native artifact bytes and associations. */
export function decodeScientific<K extends keyof ScientificTypes>(value: unknown, definition: K): ScientificTypes[K] {
  const normalized = canonicalJsonValue(value, "scientific assessment");
  const errors = validate(normalized, { schemaFile: "scientific-assessment.schema.json", pointer: `#/$defs/${definition}`,
    store: { load: filename => {
      if (filename !== "scientific-assessment.schema.json") throw new ContractDecodeError("Unsupported assessment schema reference");
      return SCIENTIFIC_ASSESSMENT_SCHEMA;
    } },
  });
  if (errors.length) throw new ContractDecodeError(errors.slice(0, 5).join("; "));
  return normalized as unknown as ScientificTypes[K];
}
