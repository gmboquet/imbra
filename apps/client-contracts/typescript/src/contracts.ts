// Fail-closed contract construction for every protocol-v1 raw fixture family.
//
// Direct, faithful port of imbra's src/imbra/language/model.py, authority.py, and
// semantics.py `__post_init__` validation, plus the `_BUILDERS` table in
// src/imbra/language/conformance.py. Each exported `build*` function takes a plain JSON
// payload (as read from a fixture file) and either returns a validated value or throws
// ContractError, matching the Python reference's accept/reject behavior exactly. Keep this
// in sync with those three Python modules.

import type { Authority, ResourceBudget, ArtifactRef, CapabilityRef, Problem, ProgramNode, Program, Result, Effect } from "./models.js";

export class ContractError extends Error {}

const SCHEMA_VERSION = "1.0.0";
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const EFFECTS: readonly Effect[] = ["pure", "read", "write", "external", "privileged"];
const RESULT_STATUSES = new Set([
  "satisfied", "partial", "unsupported", "insufficient", "conflicted",
  "not_identifiable", "budget_exhausted", "failed", "cancelled",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new ContractError(`${label} must be an array`);
  }
  return value;
}

function canonicalText(value: unknown, label: string, options: { nonempty?: boolean } = {}): string {
  const nonempty = options.nonempty ?? true;
  if (typeof value !== "string" || (nonempty && value.trim() === "")) {
    const qualifier = nonempty ? "non-empty " : "";
    throw new ContractError(`${label} must be a ${qualifier}string`);
  }
  return value.normalize("NFC");
}

function optionalNonempty(value: unknown, label: string): string | null {
  if (value === null || value === undefined) return null;
  return canonicalText(value, label);
}

function stringTuple(value: unknown, label: string, options: { nonempty?: boolean } = {}): string[] {
  const items = requireArray(value, label);
  return items.map((item) => canonicalText(item, `${label} item`, options));
}

function nonnegative(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new ContractError(`${label} must be finite and non-negative`);
  }
  return value;
}

function nonnegativeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new ContractError(`${label} must be a non-negative integer`);
  }
  return value;
}

function positiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ContractError(`${label} must be a positive integer`);
  }
  return value;
}

function sha256(value: unknown, label: string): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new ContractError(`${label} must be a lowercase 64-character hexadecimal digest`);
  }
  return value;
}

function requireSchemaVersion(value: unknown): string {
  if (value !== SCHEMA_VERSION) {
    throw new ContractError(`schema_version must be ${SCHEMA_VERSION}`);
  }
  return value;
}

function requireId(value: unknown, label: string): string {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    throw new ContractError(`${label} must be a portable non-empty identifier`);
  }
  return value;
}

function isNamespacedExtensionKey(value: string): boolean {
  const index = value.indexOf(":");
  if (index <= 0) return false;
  const namespace = value.slice(0, index);
  const name = value.slice(index + 1);
  return namespace.length > 0 && name.length > 0;
}

function effect(value: unknown, label: string): Effect {
  if (typeof value !== "string" || !EFFECTS.includes(value as Effect)) {
    throw new ContractError(`${label} contains an invalid effect`);
  }
  return value as Effect;
}

function effectTuple(value: unknown, label: string): Effect[] {
  const items = requireArray(value, label).map((item) => effect(item, label));
  if (items.length === 0) {
    throw new ContractError(`${label} must not be empty`);
  }
  if (new Set(items).size !== items.length) {
    throw new ContractError(`${label} must contain unique effects`);
  }
  return items;
}

function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ContractError(`${label} must be finite`);
  }
  return value;
}

function canonicalRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new ContractError(`${label} must be an object`);
  }
  return value;
}

// -- common: Authority, ResourceBudget --------------------------------------------------

export function buildAuthority(payload: unknown): Authority {
  const record = canonicalRecord(payload, "authority");
  const principals = stringTuple(record["principals"], "principals", { nonempty: false });
  const readableScopes = stringTuple(record["readable_scopes"], "readable_scopes", { nonempty: false });
  const writableScopes = stringTuple(record["writable_scopes"], "writable_scopes", { nonempty: false });
  const approvals = stringTuple(record["approvals"], "approvals", { nonempty: false });
  for (const [values, label] of [
    [principals, "principals"], [readableScopes, "readable_scopes"],
    [writableScopes, "writable_scopes"], [approvals, "approvals"],
  ] as const) {
    if (new Set(values).size !== values.length) {
      throw new ContractError(`${label} must contain unique values`);
    }
  }
  const allowedEffects = effectTuple(record["allowed_effects"], "allowed_effects");
  if (new Set(allowedEffects).size !== allowedEffects.length) {
    throw new ContractError("allowed_effects must contain unique values");
  }
  return {
    principals, readable_scopes: readableScopes, writable_scopes: writableScopes,
    allowed_effects: allowedEffects, approvals,
  };
}

export function buildResourceBudget(payload: unknown): ResourceBudget {
  const record = canonicalRecord(payload, "budget");
  return {
    wall_seconds: nonnegative(record["wall_seconds"], "wall_seconds"),
    cpu_seconds: nonnegative(record["cpu_seconds"], "cpu_seconds"),
    accelerator_seconds: nonnegative(record["accelerator_seconds"], "accelerator_seconds"),
    memory_bytes: nonnegativeInteger(record["memory_bytes"], "memory_bytes"),
    storage_bytes: nonnegativeInteger(record["storage_bytes"], "storage_bytes"),
    network_bytes: nonnegativeInteger(record["network_bytes"], "network_bytes"),
    tokens: nonnegativeInteger(record["tokens"], "tokens"),
    cost: nonnegative(record["cost"], "cost"),
    child_depth: nonnegativeInteger(record["child_depth"], "child_depth"),
  };
}

// -- language: ArtifactRef, CapabilityRef, Problem, ProgramNode, Program, Result --------

export function buildArtifactRef(payload: unknown): ArtifactRef {
  const record = canonicalRecord(payload, "artifact_ref");
  const artifactId = canonicalText(record["artifact_id"], "artifact_id");
  const schemaId = canonicalText(record["schema_id"], "schema_id");
  const schemaVersion = canonicalText(record["schema_version"], "schema_version");
  const mediaType = canonicalText(record["media_type"] ?? "application/json", "media_type");
  const contentSha256 = sha256(record["content_sha256"], "content_sha256");
  const revision = positiveInteger(record["revision"] ?? 1, "revision");
  const sizeBytesRaw = record["size_bytes"] ?? null;
  const sizeBytes = sizeBytesRaw === null ? null : nonnegativeInteger(sizeBytesRaw, "size_bytes");
  return {
    artifact_id: artifactId, schema_id: schemaId, schema_version: schemaVersion,
    content_sha256: contentSha256, media_type: mediaType, revision, size_bytes: sizeBytes,
  };
}

export function buildCapabilityRef(payload: unknown): CapabilityRef {
  const record = canonicalRecord(payload, "capability_ref");
  const capabilityId = canonicalText(record["capability_id"], "capability_id");
  const version = canonicalText(record["version"], "version");
  const inputSchema = canonicalText(record["input_schema"], "input_schema");
  const outputSchema = canonicalText(record["output_schema"], "output_schema");
  const effects = effectTuple(record["effects"] ?? ["pure"], "effects");
  if (new Set(effects).size !== effects.length) {
    throw new ContractError("capability effects must be non-empty and unique");
  }
  const verifierRaw = record["verifier"] ?? null;
  const verifier = verifierRaw === null ? null : canonicalText(verifierRaw, "verifier", { nonempty: false });
  return {
    capability_id: capabilityId, version, input_schema: inputSchema, output_schema: outputSchema,
    effects, verifier,
  };
}

export function buildProblem(payload: unknown): Problem {
  const record = canonicalRecord(payload, "problem");
  const problemId = canonicalText(record["problem_id"], "problem_id");
  const objective = canonicalText(record["objective"], "objective");
  const outputSchema = canonicalText(record["output_schema"], "output_schema");
  const acceptance = canonicalRecord(record["acceptance"], "acceptance");
  if (Object.keys(acceptance).length === 0) {
    throw new ContractError("acceptance must be explicit");
  }
  const evidence = stringTuple(record["evidence"] ?? [], "evidence");
  const inputsRaw = requireArray(record["inputs"] ?? [], "inputs");
  const inputs = inputsRaw.map((item) => buildArtifactRef(item));
  const authority = record["authority"] === undefined ? buildAuthority({
    principals: [], readable_scopes: [], writable_scopes: [], allowed_effects: ["pure"], approvals: [],
  }) : buildAuthority(record["authority"]);
  const budget = record["budget"] === undefined ? buildResourceBudget({
    wall_seconds: 0, cpu_seconds: 0, accelerator_seconds: 0, memory_bytes: 0,
    storage_bytes: 0, network_bytes: 0, tokens: 0, cost: 0, child_depth: 0,
  }) : buildResourceBudget(record["budget"]);
  const parentProblemId = optionalNonempty(record["parent_problem_id"] ?? null, "parent_problem_id");
  const extensionsRaw = record["extensions"] ?? {};
  const extensions = canonicalRecord(extensionsRaw, "extensions");
  for (const key of Object.keys(extensions)) {
    if (!isNamespacedExtensionKey(key)) {
      throw new ContractError("extension keys must be namespaced as '<namespace>:<name>'");
    }
  }
  requireSchemaVersion(record["schema_version"] ?? SCHEMA_VERSION);
  return {
    schema_version: SCHEMA_VERSION, problem_id: problemId, objective, output_schema: outputSchema,
    acceptance, evidence, inputs, authority, budget,
    parent_problem_id: parentProblemId, extensions: extensions as never,
  };
}

export function buildProgramNode(payload: unknown): ProgramNode {
  const record = canonicalRecord(payload, "program_node");
  const nodeId = canonicalText(record["node_id"], "node_id");
  const operation = canonicalText(record["operation"], "operation");
  const capabilityRaw = record["capability"] ?? null;
  const capability = capabilityRaw === null ? null : buildCapabilityRef(capabilityRaw);
  const dependencies = stringTuple(record["dependencies"] ?? [], "dependencies", { nonempty: true });
  if (new Set(dependencies).size !== dependencies.length) {
    throw new ContractError("node dependencies must be unique");
  }
  const inputRefs = stringTuple(record["input_refs"] ?? [], "input_refs", { nonempty: true });
  const childProblemRaw = record["child_problem"] ?? null;
  const childProblem = childProblemRaw === null ? null : buildProblem(childProblemRaw);
  const terminal = record["terminal"] ?? false;
  if (typeof terminal !== "boolean") {
    throw new ContractError("terminal must be boolean");
  }
  if (operation === "delegate" && childProblem === null) {
    throw new ContractError("delegate nodes require a child problem");
  }
  if (operation === "call" && capability === null) {
    throw new ContractError("call nodes require a capability");
  }
  return {
    node_id: nodeId, operation, capability, dependencies, input_refs: inputRefs,
    child_problem: childProblem, terminal,
  };
}

export function buildProgram(payload: unknown): Program {
  const record = canonicalRecord(payload, "program");
  const programId = canonicalText(record["program_id"], "program_id");
  const problemId = canonicalText(record["problem_id"], "problem_id");
  const architectureEpoch = canonicalText(record["architecture_epoch"], "architecture_epoch");
  const nodesRaw = requireArray(record["nodes"], "nodes");
  if (nodesRaw.length === 0) {
    throw new ContractError("program requires at least one node");
  }
  const nodes = nodesRaw.map((item) => buildProgramNode(item));
  const revision = positiveInteger(record["revision"] ?? 1, "revision");
  const parentProgramSha256Raw = record["parent_program_sha256"] ?? null;
  const parentProgramSha256 = parentProgramSha256Raw === null ? null : sha256(parentProgramSha256Raw, "parent_program_sha256");
  requireSchemaVersion(record["schema_version"] ?? SCHEMA_VERSION);
  const ids = nodes.map((node) => node.node_id);
  if (new Set(ids).size !== ids.length) {
    throw new ContractError("program node ids must be unique");
  }
  const known = new Set<string>();
  for (const node of nodes) {
    if (!node.dependencies.every((dep) => known.has(dep))) {
      throw new ContractError(`node ${node.node_id} has missing or forward dependencies`);
    }
    known.add(node.node_id);
  }
  if (!nodes.some((node) => node.terminal)) {
    throw new ContractError("program requires a terminal node");
  }
  return {
    schema_version: SCHEMA_VERSION, program_id: programId, problem_id: problemId, nodes,
    architecture_epoch: architectureEpoch, revision, parent_program_sha256: parentProgramSha256,
  };
}

export function buildResult(payload: unknown): Result {
  const record = canonicalRecord(payload, "result");
  const problemId = canonicalText(record["problem_id"], "problem_id");
  const status = record["status"];
  if (typeof status !== "string" || !RESULT_STATUSES.has(status)) {
    throw new ContractError("status must be a ResultStatus");
  }
  const outputRaw = record["output"] ?? null;
  const output = outputRaw === null ? null : buildArtifactRef(outputRaw);
  const evidenceRaw = requireArray(record["evidence"] ?? [], "evidence");
  const evidence = evidenceRaw.map((item) => buildArtifactRef(item));
  const limitations = stringTuple(record["limitations"] ?? [], "limitations", { nonempty: true });
  const unresolved = stringTuple(record["unresolved"] ?? [], "unresolved", { nonempty: true });
  const runId = optionalNonempty(record["run_id"] ?? null, "run_id");
  requireSchemaVersion(record["schema_version"] ?? SCHEMA_VERSION);
  if (status === "satisfied" && output === null) {
    throw new ContractError("satisfied results require an output");
  }
  if (status !== "satisfied" && limitations.length === 0 && unresolved.length === 0) {
    throw new ContractError("non-satisfied results require a limitation or unresolved condition");
  }
  return {
    schema_version: SCHEMA_VERSION, problem_id: problemId, status: status as Result["status"],
    output, evidence, limitations, unresolved, run_id: runId,
  };
}

// -- authority: EffectApproval, ExecutionDisclosure, AuthorizationReceipt --------------

export interface EffectApproval {
  effect: Effect;
  approval_id: string;
}

export interface ExecutionDisclosure {
  authority: Authority;
  budget: ResourceBudget;
  effects: Effect[];
  approvals: EffectApproval[];
}

export interface AuthorizationReceipt {
  capability_id: string;
  capability_version: string;
  authority: Authority;
  budget: ResourceBudget;
  effects: Effect[];
  approvals: EffectApproval[];
}

function approvalEffect(approvalId: string): Effect {
  const parts = approvalId.split(":");
  if (parts.length < 3 || parts[0] !== "approval" || parts.slice(2).join(":") === "") {
    throw new ContractError("approval_id must use 'approval:<effect>:<issuer-opaque-id>'");
  }
  return effect(parts[1], "approval_id bound effect");
}

export function buildEffectApproval(payload: unknown): EffectApproval {
  const record = canonicalRecord(payload, "effect_approval");
  const declaredEffect = effect(record["effect"], "effect");
  const approvalId = canonicalText(record["approval_id"], "approval_id");
  if (approvalEffect(approvalId) !== declaredEffect) {
    throw new ContractError("approval_id is not bound to its declared effect");
  }
  return { effect: declaredEffect, approval_id: approvalId };
}

function canonicalAuthority(authority: Authority): Authority {
  return {
    principals: [...authority.principals].sort(),
    readable_scopes: [...authority.readable_scopes].sort(),
    writable_scopes: [...authority.writable_scopes].sort(),
    allowed_effects: [...authority.allowed_effects].sort(),
    approvals: [...authority.approvals].sort(),
  };
}

export function buildExecutionDisclosure(payload: unknown): ExecutionDisclosure {
  const record = canonicalRecord(payload, "execution_disclosure");
  const authority = canonicalAuthority(buildAuthority(record["authority"]));
  const budget = buildResourceBudget(record["budget"]);
  const effects = effectTuple(record["effects"], "disclosed effects");
  const approvalsRaw = requireArray(record["approvals"] ?? [], "approvals");
  const approvals = approvalsRaw
    .map((item) => buildEffectApproval(item))
    .sort((a, b) => (a.effect === b.effect ? a.approval_id.localeCompare(b.approval_id) : a.effect.localeCompare(b.effect)));
  if (new Set(approvals.map((a) => a.approval_id)).size !== approvals.length) {
    throw new ContractError("an approval identifier cannot be reused");
  }
  if (new Set(approvals.map((a) => a.effect)).size !== approvals.length) {
    throw new ContractError("each effect must have exactly one approval");
  }
  return { authority, budget, effects, approvals };
}

export function buildAuthorizationReceipt(payload: unknown): AuthorizationReceipt {
  // Mirrors imbra.language.authority.AuthorizationReceipt, which has no __post_init__ at all
  // (it is only ever constructed by authorize_capability() after every check has already
  // passed) -- so, faithfully, this builder performs no additional validation beyond decoding
  // each field's own shape. See protocols/v1/NOTES.md's "Known gaps" section.
  const record = canonicalRecord(payload, "authorization_receipt");
  return {
    capability_id: canonicalText(record["capability_id"], "capability_id", { nonempty: false }),
    capability_version: canonicalText(record["capability_version"], "capability_version", { nonempty: false }),
    authority: buildAuthority(record["authority"]),
    budget: buildResourceBudget(record["budget"]),
    effects: requireArray(record["effects"], "effects").map((item) => effect(item, "effects")),
    approvals: requireArray(record["approvals"], "approvals").map((item) => buildEffectApproval(item)),
  };
}

// -- quantitative-semantics: 13 families -------------------------------------------------

export interface ConstraintSpec {
  lower: number | null;
  upper: number | null;
  lower_inclusive: boolean;
  upper_inclusive: boolean;
  allowed_values: (string | number | boolean)[];
  schema_version: string;
}

export function buildConstraintSpec(payload: unknown): ConstraintSpec {
  const record = canonicalRecord(payload, "constraint_spec");
  const lowerRaw = record["lower"] ?? null;
  const upperRaw = record["upper"] ?? null;
  const lower = lowerRaw === null ? null : finiteNumber(lowerRaw, "constraint lower bound");
  const upper = upperRaw === null ? null : finiteNumber(upperRaw, "constraint upper bound");
  if (lower !== null && upper !== null && lower > upper) {
    throw new ContractError("constraint lower bound exceeds upper bound");
  }
  const allowedValues = requireArray(record["allowed_values"] ?? [], "allowed_values") as (string | number | boolean)[];
  if (new Set(allowedValues).size !== allowedValues.length) {
    throw new ContractError("constraint allowed_values must be unique");
  }
  return {
    lower, upper,
    lower_inclusive: (record["lower_inclusive"] ?? true) as boolean,
    upper_inclusive: (record["upper_inclusive"] ?? true) as boolean,
    allowed_values: allowedValues,
    schema_version: canonicalText(record["schema_version"] ?? SCHEMA_VERSION, "schema_version", { nonempty: false }),
  };
}

export interface TransformSpec {
  kind: "identity" | "log" | "logit" | "affine";
  scale: number;
  offset: number;
  lower: number;
  upper: number;
  schema_version: string;
}

export function buildTransformSpec(payload: unknown): TransformSpec {
  const record = canonicalRecord(payload, "transform_spec");
  const kind = (record["kind"] ?? "identity") as TransformSpec["kind"];
  if (!["identity", "log", "logit", "affine"].includes(kind)) {
    throw new ContractError("transform kind is invalid");
  }
  const scale = finiteNumber(record["scale"] ?? 1.0, "transform scale");
  const offset = finiteNumber(record["offset"] ?? 0.0, "transform offset");
  const lower = finiteNumber(record["lower"] ?? 0.0, "transform lower");
  const upper = finiteNumber(record["upper"] ?? 1.0, "transform upper");
  if (kind === "affine" && scale === 0) {
    throw new ContractError("affine transform scale cannot be zero");
  }
  if (kind === "logit" && lower >= upper) {
    throw new ContractError("logit transform requires lower < upper");
  }
  return { kind, scale, offset, lower, upper, schema_version: SCHEMA_VERSION };
}

export interface PriorSpec {
  id: string;
  family: string;
  parameters: Record<string, unknown>;
  unit: string;
  source_ref: string | null;
  schema_version: string;
}

export function buildPriorSpec(payload: unknown): PriorSpec {
  const record = canonicalRecord(payload, "prior_spec");
  const id = requireId(record["id"], "prior id");
  const family = requireId(record["family"], "prior family");
  const unit = (record["unit"] ?? "1") as string;
  if (!unit) {
    throw new ContractError("prior unit is required; use '1' for dimensionless");
  }
  const parameters = canonicalRecord(record["parameters"], "parameters");
  return {
    id, family, parameters, unit,
    source_ref: optionalNonempty(record["source_ref"] ?? null, "source_ref"),
    schema_version: SCHEMA_VERSION,
  };
}

const VALUE_ROLES = new Set(["fixed", "free", "observed", "latent", "derived", "controlled"]);

export interface ValueSpec {
  id: string;
  role: string;
  unit: string;
  dtype: string;
  shape: number[];
  transform: TransformSpec;
  constraint: ConstraintSpec | null;
  prior: PriorSpec | null;
  value: unknown;
  expression: string | null;
  dependencies: string[];
  description: string;
  schema_version: string;
}

export function buildValueSpec(payload: unknown): ValueSpec {
  const record = canonicalRecord(payload, "value_spec");
  const id = requireId(record["id"], "value id");
  const role = record["role"];
  if (typeof role !== "string" || !VALUE_ROLES.has(role)) {
    throw new ContractError("value role is invalid");
  }
  const unit = record["unit"];
  if (typeof unit !== "string" || !unit) {
    throw new ContractError("value unit is required; use '1' for dimensionless");
  }
  const shapeRaw = requireArray(record["shape"] ?? [], "shape");
  const shape = shapeRaw.map((item) => {
    if (typeof item !== "number" || !Number.isInteger(item) || item <= 0) {
      throw new ContractError("value shape dimensions must be positive integers");
    }
    return item;
  });
  const transform = record["transform"] === undefined ? buildTransformSpec({}) : buildTransformSpec(record["transform"]);
  const constraintRaw = record["constraint"] ?? null;
  const constraint = constraintRaw === null ? null : buildConstraintSpec(constraintRaw);
  const priorRaw = record["prior"] ?? null;
  const prior = priorRaw === null ? null : buildPriorSpec(priorRaw);
  const value = record["value"] ?? null;
  const expression = optionalNonempty(record["expression"] ?? null, "expression");
  const dependencies = stringTuple(record["dependencies"] ?? [], "dependencies");
  if ((role === "free" || role === "latent") && prior === null) {
    throw new ContractError(`${role} values require a prior`);
  }
  if ((role === "fixed" || role === "controlled") && value === null) {
    throw new ContractError(`${role} values require a value`);
  }
  if (role === "derived" && (!expression || dependencies.length === 0)) {
    throw new ContractError("derived values require an expression and dependencies");
  }
  if (role !== "derived" && (expression || dependencies.length > 0)) {
    throw new ContractError("only derived values may declare expression dependencies");
  }
  if (["fixed", "controlled", "observed", "derived"].includes(role) && prior !== null) {
    throw new ContractError(`${role} values cannot declare a prior`);
  }
  return {
    id, role, unit, dtype: (record["dtype"] ?? "float64") as string, shape, transform, constraint, prior,
    value, expression, dependencies, description: (record["description"] ?? "") as string,
    schema_version: SCHEMA_VERSION,
  };
}

export interface LikelihoodSpec {
  id: string;
  family: string;
  observation_ids: string[];
  parameters: Record<string, unknown>;
  discrepancy_ref: string | null;
  schema_version: string;
}

export function buildLikelihoodSpec(payload: unknown): LikelihoodSpec {
  const record = canonicalRecord(payload, "likelihood_spec");
  const id = requireId(record["id"], "likelihood id");
  const family = requireId(record["family"], "likelihood family");
  const observationIds = stringTuple(record["observation_ids"], "observation_ids");
  if (observationIds.length === 0 || new Set(observationIds).size !== observationIds.length) {
    throw new ContractError("likelihood requires unique observation ids");
  }
  const parameters = canonicalRecord(record["parameters"] ?? {}, "parameters");
  return {
    id, family, observation_ids: observationIds, parameters,
    discrepancy_ref: optionalNonempty(record["discrepancy_ref"] ?? null, "discrepancy_ref"),
    schema_version: SCHEMA_VERSION,
  };
}

export interface ObservationSpec {
  id: string;
  value_spec_id: string;
  content_digest: string;
  data_ref: string;
  likelihood: LikelihoodSpec;
  measurement_uncertainty: number | null;
  unit: string | null;
  schema_version: string;
}

export function buildObservationSpec(payload: unknown): ObservationSpec {
  const record = canonicalRecord(payload, "observation_spec");
  const id = requireId(record["id"], "observation id");
  const valueSpecId = requireId(record["value_spec_id"], "observation value id");
  const contentDigest = record["content_digest"];
  const dataRef = record["data_ref"];
  if (typeof contentDigest !== "string" || !SHA256_PATTERN.test(contentDigest) || !dataRef) {
    throw new ContractError("observation content digest and data reference are required");
  }
  const likelihood = buildLikelihoodSpec(record["likelihood"]);
  if (!likelihood.observation_ids.includes(id)) {
    throw new ContractError("observation likelihood must reference the observation id");
  }
  const measurementUncertaintyRaw = record["measurement_uncertainty"] ?? null;
  const measurementUncertainty = measurementUncertaintyRaw === null ? null : (() => {
    if (typeof measurementUncertaintyRaw !== "number" || !Number.isFinite(measurementUncertaintyRaw) || measurementUncertaintyRaw < 0) {
      throw new ContractError("measurement uncertainty must be finite and nonnegative");
    }
    return measurementUncertaintyRaw;
  })();
  return {
    id, value_spec_id: valueSpecId, content_digest: contentDigest, data_ref: dataRef as string, likelihood,
    measurement_uncertainty: measurementUncertainty,
    unit: optionalNonempty(record["unit"] ?? null, "unit"),
    schema_version: SCHEMA_VERSION,
  };
}

const UNCERTAINTY_KINDS = new Set(["aleatoric", "epistemic", "measurement", "model_discrepancy", "numerical"]);

export interface UncertaintyComponent {
  id: string;
  kind: string;
  measure: string;
  value: number | null;
  artifact_digest: string | null;
  unit: string;
  schema_version: string;
}

export function buildUncertaintyComponent(payload: unknown): UncertaintyComponent {
  const record = canonicalRecord(payload, "uncertainty_component");
  const id = requireId(record["id"], "uncertainty id");
  const kind = record["kind"];
  if (typeof kind !== "string" || !UNCERTAINTY_KINDS.has(kind)) {
    throw new ContractError("uncertainty kind is invalid");
  }
  const valueRaw = record["value"] ?? null;
  const artifactDigestRaw = record["artifact_digest"] ?? null;
  if ((valueRaw === null) === (artifactDigestRaw === null)) {
    throw new ContractError("uncertainty requires exactly one scalar value or artifact digest");
  }
  const value = valueRaw === null ? null : (() => {
    if (typeof valueRaw !== "number" || !Number.isFinite(valueRaw) || valueRaw < 0) {
      throw new ContractError("uncertainty scalar must be finite and nonnegative");
    }
    return valueRaw;
  })();
  const artifactDigest = artifactDigestRaw === null ? null : sha256(artifactDigestRaw, "uncertainty artifact digest");
  return {
    id, kind, measure: canonicalText(record["measure"], "measure", { nonempty: false }),
    value, artifact_digest: artifactDigest,
    unit: (record["unit"] ?? "1") as string,
    schema_version: SCHEMA_VERSION,
  };
}

export interface PosteriorArtifact {
  id: string;
  values: ValueSpec[];
  observations: ObservationSpec[];
  likelihood: LikelihoodSpec;
  method: string;
  random_seed: number;
  summary: Record<string, unknown>;
  uncertainty: UncertaintyComponent[];
  sample_digest: string | null;
  diagnostics: Record<string, unknown>;
  schema_version: string;
}

export function buildPosteriorArtifact(payload: unknown): PosteriorArtifact {
  const record = canonicalRecord(payload, "posterior_artifact");
  const id = requireId(record["id"], "posterior id");
  const valuesRaw = requireArray(record["values"], "values");
  const values = valuesRaw.map((item) => buildValueSpec(item));
  const observationsRaw = requireArray(record["observations"], "observations");
  const observations = observationsRaw.map((item) => buildObservationSpec(item));
  const method = record["method"];
  if (values.length === 0 || observations.length === 0 || !method) {
    throw new ContractError("posterior values, observations, and method are required");
  }
  const valueIds = new Set(values.map((v) => v.id));
  const observationIds = new Set(observations.map((o) => o.id));
  if (valueIds.size !== values.length || observationIds.size !== observations.length) {
    throw new ContractError("posterior value and observation ids must be unique");
  }
  if (observations.some((o) => !valueIds.has(o.value_spec_id))) {
    throw new ContractError("posterior observation references an unknown value");
  }
  const likelihood = buildLikelihoodSpec(record["likelihood"]);
  const likelihoodIds = new Set(likelihood.observation_ids);
  if (likelihoodIds.size !== observationIds.size || [...likelihoodIds].some((id2) => !observationIds.has(id2))) {
    throw new ContractError("posterior likelihood must close over exactly its observations");
  }
  const sampleDigestRaw = record["sample_digest"] ?? null;
  const sampleDigest = sampleDigestRaw === null ? null : sha256(sampleDigestRaw, "posterior sample digest");
  const uncertaintyRaw = requireArray(record["uncertainty"], "uncertainty");
  const uncertainty = uncertaintyRaw.map((item) => buildUncertaintyComponent(item));
  return {
    id, values, observations, likelihood, method: method as string,
    // Mirrors imbra.language.semantics.PosteriorArtifact exactly: random_seed is declared
    // int but nothing in __post_init__ actually validates it (see protocols/v1/NOTES.md's
    // "Known gaps" section) -- deliberately not stricter than the Python reference here.
    random_seed: record["random_seed"] as number,
    summary: canonicalRecord(record["summary"], "summary"),
    uncertainty, sample_digest: sampleDigest,
    diagnostics: canonicalRecord(record["diagnostics"] ?? {}, "diagnostics"),
    schema_version: SCHEMA_VERSION,
  };
}

export interface PredictiveArtifact {
  id: string;
  posterior_identity: string;
  target_value_ids: string[];
  content_digest: string;
  uncertainty: UncertaintyComponent[];
  method: string;
  schema_version: string;
}

export function buildPredictiveArtifact(payload: unknown): PredictiveArtifact {
  const record = canonicalRecord(payload, "predictive_artifact");
  const id = requireId(record["id"], "predictive id");
  const posteriorIdentity = sha256(record["posterior_identity"], "predictive posterior identity");
  const contentDigest = sha256(record["content_digest"], "predictive content identity");
  const targetValueIds = stringTuple(record["target_value_ids"], "target_value_ids");
  const method = record["method"];
  if (targetValueIds.length === 0 || !method) {
    throw new ContractError("predictive targets and method are required");
  }
  const uncertaintyRaw = requireArray(record["uncertainty"], "uncertainty");
  const uncertainty = uncertaintyRaw.map((item) => buildUncertaintyComponent(item));
  return {
    id, posterior_identity: posteriorIdentity, target_value_ids: targetValueIds,
    content_digest: contentDigest, uncertainty, method: method as string, schema_version: SCHEMA_VERSION,
  };
}

export interface CalibrationArtifact {
  id: string;
  target_identity: string;
  method: string;
  metrics: Record<string, number>;
  slice: Record<string, string>;
  schema_version: string;
}

export function buildCalibrationArtifact(payload: unknown): CalibrationArtifact {
  const record = canonicalRecord(payload, "calibration_artifact");
  const id = requireId(record["id"], "calibration id");
  const targetIdentity = record["target_identity"];
  const method = record["method"];
  const metrics = canonicalRecord(record["metrics"], "metrics");
  if (typeof targetIdentity !== "string" || !SHA256_PATTERN.test(targetIdentity) || !method || Object.keys(metrics).length === 0) {
    throw new ContractError("calibration target, method, and metrics are required");
  }
  return {
    id, target_identity: targetIdentity, method: method as string,
    metrics: metrics as Record<string, number>,
    slice: canonicalRecord(record["slice"] ?? {}, "slice") as Record<string, string>,
    schema_version: SCHEMA_VERSION,
  };
}

export interface DecisionArtifact {
  id: string;
  alternatives: string[];
  selected: string;
  utility: Record<string, number>;
  posterior_identity: string;
  risk_measure: string;
  assumptions: string[];
  schema_version: string;
}

export function buildDecisionArtifact(payload: unknown): DecisionArtifact {
  const record = canonicalRecord(payload, "decision_artifact");
  const id = requireId(record["id"], "decision id");
  const alternatives = stringTuple(record["alternatives"], "alternatives");
  if (alternatives.length < 2 || new Set(alternatives).size !== alternatives.length) {
    throw new ContractError("decision alternatives must contain at least two unique values");
  }
  const selected = record["selected"];
  const utility = canonicalRecord(record["utility"], "utility");
  const utilityKeys = new Set(Object.keys(utility));
  const alternativeSet = new Set(alternatives);
  if (!alternatives.includes(selected as string) || utilityKeys.size !== alternativeSet.size || [...utilityKeys].some((k) => !alternativeSet.has(k))) {
    throw new ContractError("decision selection and utility must close over the alternatives");
  }
  const posteriorIdentity = record["posterior_identity"];
  const riskMeasure = record["risk_measure"];
  if (typeof posteriorIdentity !== "string" || !SHA256_PATTERN.test(posteriorIdentity) || !riskMeasure) {
    throw new ContractError("decision posterior identity and risk measure are required");
  }
  for (const value of Object.values(utility)) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new ContractError("decision utility values must be finite");
    }
  }
  return {
    id, alternatives, selected: selected as string, utility: utility as Record<string, number>,
    posterior_identity: posteriorIdentity, risk_measure: riskMeasure as string,
    assumptions: stringTuple(record["assumptions"] ?? [], "assumptions"),
    schema_version: SCHEMA_VERSION,
  };
}

export interface CapabilityExtension {
  id: string;
  owner_project: string;
  input_schema_uri: string;
  output_schema_uri: string;
  maturity: string;
  schema_version: string;
}

export function buildCapabilityExtension(payload: unknown): CapabilityExtension {
  const record = canonicalRecord(payload, "capability_extension");
  const id = requireId(record["id"], "capability extension id");
  const ownerProject = requireId(record["owner_project"], "capability extension owner");
  const maturity = requireId(record["maturity"], "capability extension maturity");
  const inputSchemaUri = record["input_schema_uri"];
  const outputSchemaUri = record["output_schema_uri"];
  if (typeof inputSchemaUri !== "string" || inputSchemaUri.trim() === "" || typeof outputSchemaUri !== "string" || outputSchemaUri.trim() === "") {
    throw new ContractError("capability extension input and output schema URIs are required");
  }
  return { id, owner_project: ownerProject, input_schema_uri: inputSchemaUri, output_schema_uri: outputSchemaUri, maturity, schema_version: SCHEMA_VERSION };
}

export interface TraceEvent {
  trace_id: string;
  sequence: number;
  event_type: string;
  semantic_identity: string;
  payload: Record<string, unknown>;
  occurred_at: string;
  schema_version: string;
}

export function buildTraceEvent(payload: unknown): TraceEvent {
  const record = canonicalRecord(payload, "trace_event");
  const traceId = requireId(record["trace_id"], "trace id");
  const eventType = requireId(record["event_type"], "trace event type");
  const sequence = record["sequence"];
  if (typeof sequence !== "number" || !Number.isInteger(sequence) || sequence < 0) {
    throw new ContractError("trace sequence must be a nonnegative integer");
  }
  const semanticIdentity = sha256(record["semantic_identity"], "trace semantic identity");
  const eventPayload = canonicalRecord(record["payload"], "payload");
  const occurredAt = record["occurred_at"];
  if (typeof occurredAt !== "string") {
    throw new ContractError("trace occurred_at must be an RFC 3339 timestamp");
  }
  const parsed = new Date(occurredAt);
  if (Number.isNaN(parsed.getTime()) || !/[+-]\d{2}:\d{2}$|Z$/.test(occurredAt)) {
    throw new ContractError("trace occurred_at must include a timezone");
  }
  return {
    trace_id: traceId, sequence, event_type: eventType, semantic_identity: semanticIdentity,
    payload: eventPayload, occurred_at: occurredAt, schema_version: SCHEMA_VERSION,
  };
}

// -- The builder table, keyed exactly like imbra.language.conformance._BUILDERS ---------

export const BUILDERS: Record<string, (payload: unknown) => unknown> = {
  artifact_ref: buildArtifactRef,
  capability_ref: buildCapabilityRef,
  problem: buildProblem,
  program: buildProgram,
  result: buildResult,
  authority: buildAuthority,
  budget: buildResourceBudget,
  effect_approval: buildEffectApproval,
  execution_disclosure: buildExecutionDisclosure,
  authorization_receipt: buildAuthorizationReceipt,
  constraint_spec: buildConstraintSpec,
  transform_spec: buildTransformSpec,
  prior_spec: buildPriorSpec,
  value_spec: buildValueSpec,
  likelihood_spec: buildLikelihoodSpec,
  observation_spec: buildObservationSpec,
  uncertainty_component: buildUncertaintyComponent,
  posterior_artifact: buildPosteriorArtifact,
  predictive_artifact: buildPredictiveArtifact,
  calibration_artifact: buildCalibrationArtifact,
  decision_artifact: buildDecisionArtifact,
  capability_extension: buildCapabilityExtension,
  trace_event: buildTraceEvent,
};
