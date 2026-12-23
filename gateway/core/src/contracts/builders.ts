import type { Authority, ResourceBudget, ArtifactRef, CapabilityRef, Problem, ProgramNode, Program, Result, Effect } from "./models.js";
import { canonicalJsonObject } from "./canonical.js";

export class ContractError extends Error {}

const SCHEMA_VERSION = "1.0.0";

export const SHA256_PATTERN = /^[0-9a-f]{64}$/;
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

function canonicalRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new ContractError(`${label} must be an object`);
  }
  return value;
}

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
  let acceptance: Problem["acceptance"];
  try {
    acceptance = canonicalJsonObject(record["acceptance"], "acceptance");
  } catch (error) {
    throw new ContractError((error as Error).message);
  }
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

  requireSchemaVersion(record["schema_version"] === undefined ? SCHEMA_VERSION : record["schema_version"]);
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

  requireSchemaVersion(record["schema_version"] === undefined ? SCHEMA_VERSION : record["schema_version"]);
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

  requireSchemaVersion(record["schema_version"] === undefined ? SCHEMA_VERSION : record["schema_version"]);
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

export const BUILDERS: Record<string, (payload: unknown) => unknown> = {
  artifact_ref: buildArtifactRef,
  capability_ref: buildCapabilityRef,
  problem: buildProblem,
  program: buildProgram,
  result: buildResult,
  authority: buildAuthority,
  budget: buildResourceBudget,
};
