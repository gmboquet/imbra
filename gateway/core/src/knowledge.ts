export const KNOWLEDGE_EXCHANGE_SCHEMA_VERSION = "1.0.0" as const;

export type KnowledgeModality =
  | "text"
  | "table"
  | "image"
  | "raster"
  | "vector"
  | "geospatial"
  | "timeseries"
  | "document"
  | "code"
  | "model"
  | "simulator"
  | "audio"
  | "video"
  | "graph"
  | "mesh"
  | "tensor"
  | "volume"
  | "spectrum"
  | "structured"
  | "unknown";

export type KnowledgeGapStatus = "open" | "in_progress" | "resolved" | "blocked";

export const KnowledgeSchemas = {
  propertyGraph: "mixle://schema/property-graph/1",
  typedTable: "mixle://schema/typed-table/1",
  spatialMedia: "mixle://schema/spatial-media/1",
  tensor: "mixle://schema/tensor/1",
  signal: "mixle://schema/signal/1",
  mesh: "mixle://schema/mesh/1",
} as const;

export interface KnowledgeSourceRef {
  uri: string;
  media_type?: string | null;
  sha256?: string | null;
  version?: string | null;
  license?: string | null;
  captured_at?: string;
}

export interface KnowledgeAccessPolicy {
  scope?: "private" | "project" | "team" | "public";
  owner?: string | null;
  teams?: string[];
  roles?: string[];
}

export interface KnowledgeRelation {
  predicate: string;
  target_id: string;
  provenance?: KnowledgeSourceRef[];
  metadata?: Record<string, unknown>;
}

export interface KnowledgeItem {
  id: string;
  kind:
    | "project"
    | "dataset"
    | "artifact"
    | "document"
    | "file"
    | "table"
    | "geospatial_layer"
    | "timeseries"
    | "image"
    | "model"
    | "simulator"
    | "workflow"
    | "context_packet"
    | "evaluation"
    | "approval"
    | "trace"
    | "capability"
    | "mesh"
    | "tensor"
    | "signal";
  modality: KnowledgeModality;
  schema_uri: string;
  schema_version?: string;
  media_type?: string | null;
  content_hash: string;
  payload?: unknown;
  artifact_ref?: string | null;
  text_surface?: string | null;
  provenance?: KnowledgeSourceRef[];
  relations?: KnowledgeRelation[];
  uncertainty?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
  access?: KnowledgeAccessPolicy;
  revision?: number;
  supersedes?: string[];
  created_at?: string;
}

export interface KnowledgeAttempt {
  actor: string;
  query: string;
  tool_or_model?: string | null;
  status?: string;
  produced_item_ids?: string[];
  receipt_ref?: string | null;
  created_at?: string;
}

export interface KnowledgeGap {
  id: string;
  question: string;
  required_schema?: Record<string, unknown>;
  acceptance_criteria?: string[];
  status?: KnowledgeGapStatus;
  priority?: number;
  owner?: string | null;
  attempts?: KnowledgeAttempt[];
  resolved_by_item_ids?: string[];
  created_at?: string;
  updated_at?: string;
}

export interface KnowledgeGapUpdate {
  gap_id: string;
  status: KnowledgeGapStatus;
  attempt?: KnowledgeAttempt | null;
  resolved_by_item_ids?: string[];
}

export interface HandoffPolicy {
  required_item_ids?: string[];
  required_gap_ids?: string[];
  required_modalities?: KnowledgeModality[];
  max_item_loss_fraction?: number;
  allow_rendering_only?: boolean;
}

export interface ContinuationState {
  step?: number;
  state_refs?: string[];
  pending_actions?: Array<Record<string, unknown>>;
  completed_action_ids?: string[];
  idempotency_key?: string | null;
  resume_after?: string | null;
}

export interface KnowledgeBundle {
  id: string;
  project_id: string;
  task: string;
  target_kind: string;
  target_id?: string | null;
  revision?: number;
  items?: KnowledgeItem[];
  gaps?: KnowledgeGap[];
  constraints?: string[];
  citations?: KnowledgeSourceRef[];
  expected_output_schema?: Record<string, unknown>;
  token_budget?: number | null;
  byte_budget?: number | null;
  lineage?: string[];
  required_capability_ids?: string[];
  handoff_policy?: HandoffPolicy;
  continuation?: ContinuationState | null;
  renderings?: Record<string, unknown>;
  created_at?: string;
  schema_version: typeof KNOWLEDGE_EXCHANGE_SCHEMA_VERSION;
}

export interface KnowledgeDelta {
  base_bundle_id: string;
  base_revision: number;
  produced_by: string;
  model_version?: string | null;
  add_items?: KnowledgeItem[];
  add_gaps?: KnowledgeGap[];
  supersede_item_ids?: string[];
  gap_updates?: KnowledgeGapUpdate[];
  provenance?: KnowledgeSourceRef[];
  schema_version: typeof KNOWLEDGE_EXCHANGE_SCHEMA_VERSION;
}

export interface KnowledgeExecutionResult {
  delta: KnowledgeDelta;
  result_refs?: string[];
  continuation?: ContinuationState;
}

export interface KnowledgeTarget {
  id: string;
  modelVersion?: string;
  capabilityIds: string[];
  supportedSchemaUris?: string[];
  supportedModalities?: KnowledgeModality[];
  execute(bundle: KnowledgeBundle, signal?: AbortSignal): Promise<KnowledgeExecutionResult>;
}

export type KnowledgeRunState = "planned" | "running" | "completed" | "failed";

export interface KnowledgeRunEvent {
  runId: string;
  state: KnowledgeRunState;
  bundleId: string;
  bundleRevision: number;
  targetId: string;
  occurredAt: string;
  details?: Record<string, unknown>;
}

export class KnowledgeHandoffError extends Error {
  constructor(
    message: string,
    readonly code:
      | "missing_capability"
      | "missing_required_item"
      | "missing_required_gap"
      | "unsupported_schema"
      | "unsupported_modality"
      | "lossy_handoff"
      | "invalid_bundle"
      | "invalid_delta",
  ) {
    super(message);
    this.name = "KnowledgeHandoffError";
  }
}

const MODALITIES = new Set<KnowledgeModality>([
  "text",
  "table",
  "image",
  "raster",
  "vector",
  "geospatial",
  "timeseries",
  "document",
  "code",
  "model",
  "simulator",
  "audio",
  "video",
  "graph",
  "mesh",
  "tensor",
  "volume",
  "spectrum",
  "structured",
  "unknown",
]);

const RESOURCE_KINDS = new Set<KnowledgeItem["kind"]>([
  "project",
  "dataset",
  "artifact",
  "document",
  "file",
  "table",
  "geospatial_layer",
  "timeseries",
  "image",
  "model",
  "simulator",
  "workflow",
  "context_packet",
  "evaluation",
  "approval",
  "trace",
  "capability",
  "mesh",
  "tensor",
  "signal",
]);

const GAP_STATUSES = new Set<KnowledgeGapStatus>(["open", "in_progress", "resolved", "blocked"]);

function record(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  const extras = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extras.length > 0) throw new Error(`${path} has unknown fields: ${extras.sort().join(", ")}`);
}

function stringValue(value: unknown, path: string): string {
  if (typeof value !== "string") throw new Error(`${path} must be a string`);
  return value;
}

function optionalString(value: unknown, path: string): void {
  if (value !== undefined && value !== null) stringValue(value, path);
}

function numberValue(value: unknown, path: string, minimum?: number, maximum?: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${path} must be a finite number`);
  if (minimum !== undefined && value < minimum) throw new Error(`${path} must be at least ${minimum}`);
  if (maximum !== undefined && value > maximum) throw new Error(`${path} must be at most ${maximum}`);
  return value;
}

function integerValue(value: unknown, path: string, minimum?: number): number {
  const result = numberValue(value, path, minimum);
  if (!Number.isInteger(result)) throw new Error(`${path} must be an integer`);
  return result;
}

function stringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  return value.map((item, index) => stringValue(item, `${path}[${index}]`));
}

function optionalStringArray(value: unknown, path: string): string[] {
  return value === undefined ? [] : stringArray(value, path);
}

function unique(values: string[], path: string): void {
  if (new Set(values).size !== values.length) throw new Error(`${path} must not contain duplicates`);
}

function dateTime(value: unknown, path: string): void {
  const text = stringValue(value, path);
  if (Number.isNaN(Date.parse(text))) throw new Error(`${path} must be an ISO date-time`);
}

function validateSourceRef(value: unknown, path: string): void {
  const source = record(value, path);
  onlyKeys(source, ["uri", "media_type", "sha256", "version", "license", "captured_at"], path);
  stringValue(source.uri, `${path}.uri`);
  optionalString(source.media_type, `${path}.media_type`);
  optionalString(source.version, `${path}.version`);
  optionalString(source.license, `${path}.license`);
  if (source.sha256 !== undefined && source.sha256 !== null) {
    const digest = stringValue(source.sha256, `${path}.sha256`);
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error(`${path}.sha256 must be a lowercase 64-character hex digest`);
  }
  if (source.captured_at !== undefined) dateTime(source.captured_at, `${path}.captured_at`);
}

function validateSourceRefs(value: unknown, path: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  value.forEach((source, index) => validateSourceRef(source, `${path}[${index}]`));
}

function validateAccess(value: unknown, path: string): void {
  if (value === undefined) return;
  const access = record(value, path);
  onlyKeys(access, ["scope", "owner", "teams", "roles"], path);
  if (access.scope !== undefined && !["private", "project", "team", "public"].includes(String(access.scope))) {
    throw new Error(`${path}.scope is invalid`);
  }
  optionalString(access.owner, `${path}.owner`);
  if (access.teams !== undefined) stringArray(access.teams, `${path}.teams`);
  if (access.roles !== undefined) stringArray(access.roles, `${path}.roles`);
}

function validateRelation(value: unknown, path: string): void {
  const relation = record(value, path);
  onlyKeys(relation, ["predicate", "target_id", "provenance", "metadata"], path);
  stringValue(relation.predicate, `${path}.predicate`);
  stringValue(relation.target_id, `${path}.target_id`);
  validateSourceRefs(relation.provenance, `${path}.provenance`);
  if (relation.metadata !== undefined) record(relation.metadata, `${path}.metadata`);
}

function validateItem(value: unknown, path: string): KnowledgeItem {
  const item = record(value, path);
  onlyKeys(
    item,
    [
      "id",
      "kind",
      "modality",
      "schema_uri",
      "schema_version",
      "media_type",
      "content_hash",
      "payload",
      "artifact_ref",
      "text_surface",
      "provenance",
      "relations",
      "uncertainty",
      "metadata",
      "access",
      "revision",
      "supersedes",
      "created_at",
    ],
    path,
  );
  stringValue(item.id, `${path}.id`);
  if (!RESOURCE_KINDS.has(item.kind as KnowledgeItem["kind"])) throw new Error(`${path}.kind is invalid`);
  if (!MODALITIES.has(item.modality as KnowledgeModality)) throw new Error(`${path}.modality is invalid`);
  stringValue(item.schema_uri, `${path}.schema_uri`);
  if (item.schema_version !== undefined) stringValue(item.schema_version, `${path}.schema_version`);
  optionalString(item.media_type, `${path}.media_type`);
  const digest = stringValue(item.content_hash, `${path}.content_hash`);
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    throw new Error(`${path}.content_hash must be a lowercase 64-character hex digest`);
  }
  const hasPayload = item.payload !== undefined && item.payload !== null;
  const hasArtifact = item.artifact_ref !== undefined && item.artifact_ref !== null;
  if (!hasPayload && !hasArtifact) throw new Error(`${path} requires payload or artifact_ref`);
  optionalString(item.artifact_ref, `${path}.artifact_ref`);
  optionalString(item.text_surface, `${path}.text_surface`);
  validateSourceRefs(item.provenance, `${path}.provenance`);
  if (item.relations !== undefined) {
    if (!Array.isArray(item.relations)) throw new Error(`${path}.relations must be an array`);
    item.relations.forEach((relation, index) => validateRelation(relation, `${path}.relations[${index}]`));
  }
  if (item.uncertainty !== undefined && item.uncertainty !== null) record(item.uncertainty, `${path}.uncertainty`);
  if (item.metadata !== undefined) record(item.metadata, `${path}.metadata`);
  validateAccess(item.access, `${path}.access`);
  if (item.revision !== undefined) integerValue(item.revision, `${path}.revision`, 1);
  const supersedes = optionalStringArray(item.supersedes, `${path}.supersedes`);
  unique(supersedes, `${path}.supersedes`);
  if (item.created_at !== undefined) dateTime(item.created_at, `${path}.created_at`);
  return item as unknown as KnowledgeItem;
}

function validateAttempt(value: unknown, path: string): void {
  const attempt = record(value, path);
  onlyKeys(
    attempt,
    ["actor", "query", "tool_or_model", "status", "produced_item_ids", "receipt_ref", "created_at"],
    path,
  );
  stringValue(attempt.actor, `${path}.actor`);
  stringValue(attempt.query, `${path}.query`);
  optionalString(attempt.tool_or_model, `${path}.tool_or_model`);
  if (attempt.status !== undefined) stringValue(attempt.status, `${path}.status`);
  const produced = optionalStringArray(attempt.produced_item_ids, `${path}.produced_item_ids`);
  unique(produced, `${path}.produced_item_ids`);
  optionalString(attempt.receipt_ref, `${path}.receipt_ref`);
  if (attempt.created_at !== undefined) dateTime(attempt.created_at, `${path}.created_at`);
}

function validateGap(value: unknown, path: string): KnowledgeGap {
  const gap = record(value, path);
  onlyKeys(
    gap,
    [
      "id",
      "question",
      "required_schema",
      "acceptance_criteria",
      "status",
      "priority",
      "owner",
      "attempts",
      "resolved_by_item_ids",
      "created_at",
      "updated_at",
    ],
    path,
  );
  stringValue(gap.id, `${path}.id`);
  stringValue(gap.question, `${path}.question`);
  if (gap.required_schema !== undefined) record(gap.required_schema, `${path}.required_schema`);
  if (gap.acceptance_criteria !== undefined) stringArray(gap.acceptance_criteria, `${path}.acceptance_criteria`);
  const status = gap.status === undefined ? "open" : gap.status;
  if (!GAP_STATUSES.has(status as KnowledgeGapStatus)) throw new Error(`${path}.status is invalid`);
  if (gap.priority !== undefined) integerValue(gap.priority, `${path}.priority`, 0);
  if (typeof gap.priority === "number" && gap.priority > 100) throw new Error(`${path}.priority must be at most 100`);
  optionalString(gap.owner, `${path}.owner`);
  if (gap.attempts !== undefined) {
    if (!Array.isArray(gap.attempts)) throw new Error(`${path}.attempts must be an array`);
    gap.attempts.forEach((attempt, index) => validateAttempt(attempt, `${path}.attempts[${index}]`));
  }
  const resolved = optionalStringArray(gap.resolved_by_item_ids, `${path}.resolved_by_item_ids`);
  unique(resolved, `${path}.resolved_by_item_ids`);
  if (status === "resolved" && resolved.length === 0) throw new Error(`${path} is resolved without evidence items`);
  if (gap.created_at !== undefined) dateTime(gap.created_at, `${path}.created_at`);
  if (gap.updated_at !== undefined) dateTime(gap.updated_at, `${path}.updated_at`);
  return gap as unknown as KnowledgeGap;
}

function validatePolicy(value: unknown, path: string): void {
  if (value === undefined) return;
  const policy = record(value, path);
  onlyKeys(
    policy,
    ["required_item_ids", "required_gap_ids", "required_modalities", "max_item_loss_fraction", "allow_rendering_only"],
    path,
  );
  for (const key of ["required_item_ids", "required_gap_ids"] as const) {
    const values = optionalStringArray(policy[key], `${path}.${key}`);
    unique(values, `${path}.${key}`);
  }
  if (policy.required_modalities !== undefined) {
    if (!Array.isArray(policy.required_modalities)) throw new Error(`${path}.required_modalities must be an array`);
    for (const modality of policy.required_modalities) {
      if (!MODALITIES.has(modality as KnowledgeModality)) throw new Error(`${path}.required_modalities is invalid`);
    }
    unique(policy.required_modalities as string[], `${path}.required_modalities`);
  }
  if (policy.max_item_loss_fraction !== undefined) {
    numberValue(policy.max_item_loss_fraction, `${path}.max_item_loss_fraction`, 0, 1);
  }
  if (policy.allow_rendering_only !== undefined && typeof policy.allow_rendering_only !== "boolean") {
    throw new Error(`${path}.allow_rendering_only must be a boolean`);
  }
}

function validateContinuation(value: unknown, path: string): void {
  if (value === undefined || value === null) return;
  const continuation = record(value, path);
  onlyKeys(
    continuation,
    ["step", "state_refs", "pending_actions", "completed_action_ids", "idempotency_key", "resume_after"],
    path,
  );
  if (continuation.step !== undefined) integerValue(continuation.step, `${path}.step`, 0);
  if (continuation.state_refs !== undefined) stringArray(continuation.state_refs, `${path}.state_refs`);
  if (continuation.pending_actions !== undefined) {
    if (!Array.isArray(continuation.pending_actions)) throw new Error(`${path}.pending_actions must be an array`);
    continuation.pending_actions.forEach((action, index) => record(action, `${path}.pending_actions[${index}]`));
  }
  if (continuation.completed_action_ids !== undefined) {
    stringArray(continuation.completed_action_ids, `${path}.completed_action_ids`);
  }
  optionalString(continuation.idempotency_key, `${path}.idempotency_key`);
  if (continuation.resume_after !== undefined && continuation.resume_after !== null) {
    dateTime(continuation.resume_after, `${path}.resume_after`);
  }
}

const sealed = new WeakSet<object>();

function isSealed(value: unknown): boolean {
  return typeof value === "object" && value !== null && sealed.has(value);
}

export function isSealedKnowledge(value: unknown): boolean {
  return isSealed(value);
}

function freezeDeep<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) freezeDeep((value as Record<string, unknown>)[key]);
  return value;
}

function seal<T extends object>(value: T): T {
  sealed.add(freezeDeep(value));
  return value;
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameJson(value, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && sameJson(left[key], right[key]));
}

export function sealKnowledgeItem(value: unknown, path = "item"): KnowledgeItem {
  if (isSealed(value)) return value as KnowledgeItem;
  try {
    return seal(structuredClone(validateItem(value, path)));
  } catch (error) {
    if (error instanceof KnowledgeHandoffError) throw error;
    throw new KnowledgeHandoffError(error instanceof Error ? error.message : String(error), "invalid_bundle");
  }
}

export function sealKnowledgeBundle(value: unknown): KnowledgeBundle {
  if (isSealed(value)) return value as KnowledgeBundle;
  const bundle = validateKnowledgeBundle(value);

  for (const item of bundle.items ?? []) if (!isSealed(item)) seal(item);
  return seal(bundle);
}

export function validateKnowledgeBundle(value: unknown): KnowledgeBundle {

  if (isSealed(value)) return value as KnowledgeBundle;
  try {
    const bundle = record(value, "bundle");
    onlyKeys(
      bundle,
      [
        "id",
        "project_id",
        "task",
        "target_kind",
        "target_id",
        "revision",
        "items",
        "gaps",
        "constraints",
        "citations",
        "expected_output_schema",
        "token_budget",
        "byte_budget",
        "lineage",
        "required_capability_ids",
        "handoff_policy",
        "continuation",
        "renderings",
        "created_at",
        "schema_version",
      ],
      "bundle",
    );
    stringValue(bundle.id, "bundle.id");
    stringValue(bundle.project_id, "bundle.project_id");
    stringValue(bundle.task, "bundle.task");
    stringValue(bundle.target_kind, "bundle.target_kind");
    optionalString(bundle.target_id, "bundle.target_id");
    if (bundle.revision !== undefined) integerValue(bundle.revision, "bundle.revision", 1);
    if (!Array.isArray(bundle.items)) throw new Error("bundle.items must be an array");
    if (!Array.isArray(bundle.gaps)) throw new Error("bundle.gaps must be an array");
    const items = bundle.items.map((item, index) => (isSealed(item) ? (item as KnowledgeItem) : validateItem(item, `bundle.items[${index}]`)));
    const gaps = bundle.gaps.map((gap, index) => validateGap(gap, `bundle.gaps[${index}]`));
    const itemIds = items.map((item) => item.id);
    const gapIds = gaps.map((gap) => gap.id);
    unique(itemIds, "bundle item ids");
    unique(gapIds, "bundle gap ids");
    const itemSet = new Set(itemIds);
    for (const [index, gap] of gaps.entries()) {
      for (const itemId of gap.resolved_by_item_ids ?? []) {
        if (!itemSet.has(itemId)) throw new Error(`bundle.gaps[${index}] resolves with missing item ${itemId}`);
      }
    }
    if (bundle.constraints !== undefined) stringArray(bundle.constraints, "bundle.constraints");
    validateSourceRefs(bundle.citations, "bundle.citations");
    if (bundle.expected_output_schema !== undefined) record(bundle.expected_output_schema, "bundle.expected_output_schema");
    if (bundle.token_budget !== undefined && bundle.token_budget !== null) integerValue(bundle.token_budget, "bundle.token_budget", 0);
    if (bundle.byte_budget !== undefined && bundle.byte_budget !== null) integerValue(bundle.byte_budget, "bundle.byte_budget", 0);
    if (bundle.lineage !== undefined) stringArray(bundle.lineage, "bundle.lineage");
    if (bundle.required_capability_ids !== undefined) stringArray(bundle.required_capability_ids, "bundle.required_capability_ids");
    validatePolicy(bundle.handoff_policy, "bundle.handoff_policy");
    validateContinuation(bundle.continuation, "bundle.continuation");
    if (bundle.renderings !== undefined) record(bundle.renderings, "bundle.renderings");
    if (bundle.created_at !== undefined) dateTime(bundle.created_at, "bundle.created_at");
    if (bundle.schema_version !== KNOWLEDGE_EXCHANGE_SCHEMA_VERSION) {
      throw new Error(`bundle.schema_version must be ${KNOWLEDGE_EXCHANGE_SCHEMA_VERSION}`);
    }
    const policy = bundle.handoff_policy as HandoffPolicy | undefined;
    for (const itemId of policy?.required_item_ids ?? []) {
      if (!itemSet.has(itemId)) throw new Error(`bundle requires missing item ${itemId}`);
    }
    const gapSet = new Set(gapIds);
    for (const gapId of policy?.required_gap_ids ?? []) {
      if (!gapSet.has(gapId)) throw new Error(`bundle requires missing gap ${gapId}`);
    }
    const modalities = new Set(items.map((item) => item.modality));
    for (const modality of policy?.required_modalities ?? []) {
      if (!modalities.has(modality)) throw new Error(`bundle requires missing modality ${modality}`);
    }

    const given = bundle.items;
    const copy = structuredClone({ ...bundle, items: given.map((item) => (isSealed(item) ? null : item)) });
    copy.items = copy.items.map((item, index) => item ?? given[index]);
    return copy as unknown as KnowledgeBundle;
  } catch (error) {
    if (error instanceof KnowledgeHandoffError) throw error;
    throw new KnowledgeHandoffError(error instanceof Error ? error.message : String(error), "invalid_bundle");
  }
}

function validateGapUpdate(value: unknown, path: string): KnowledgeGapUpdate {
  const update = record(value, path);
  onlyKeys(update, ["gap_id", "status", "attempt", "resolved_by_item_ids"], path);
  stringValue(update.gap_id, `${path}.gap_id`);
  if (!GAP_STATUSES.has(update.status as KnowledgeGapStatus)) throw new Error(`${path}.status is invalid`);
  if (update.attempt !== undefined && update.attempt !== null) validateAttempt(update.attempt, `${path}.attempt`);
  const resolved = optionalStringArray(update.resolved_by_item_ids, `${path}.resolved_by_item_ids`);
  unique(resolved, `${path}.resolved_by_item_ids`);
  if (update.status === "resolved" && resolved.length === 0) throw new Error(`${path} is resolved without evidence items`);
  return update as unknown as KnowledgeGapUpdate;
}

export function validateKnowledgeDeltaProposal(bundleValue: unknown, proposalValue: unknown): KnowledgeDelta {
  return validateDeltaAgainstValidatedBundle(validateKnowledgeBundle(bundleValue), proposalValue);
}

function validateDeltaAgainstValidatedBundle(
  bundle: KnowledgeBundle,
  proposalValue: unknown,
  known?: { items: ReadonlySet<string>; gaps: ReadonlySet<string> },
): KnowledgeDelta {
  try {
    const proposal = record(proposalValue, "delta");
    onlyKeys(
      proposal,
      [
        "base_bundle_id",
        "base_revision",
        "produced_by",
        "model_version",
        "add_items",
        "add_gaps",
        "supersede_item_ids",
        "gap_updates",
        "provenance",
        "schema_version",
      ],
      "delta",
    );
    if (proposal.base_bundle_id !== bundle.id || proposal.base_revision !== (bundle.revision ?? 1)) {
      throw new Error("Knowledge delta targets a different bundle revision");
    }
    stringValue(proposal.produced_by, "delta.produced_by");
    optionalString(proposal.model_version, "delta.model_version");
    if (proposal.schema_version !== KNOWLEDGE_EXCHANGE_SCHEMA_VERSION) {
      throw new Error(`delta.schema_version must be ${KNOWLEDGE_EXCHANGE_SCHEMA_VERSION}`);
    }
    const additions = proposal.add_items === undefined ? [] : proposal.add_items;
    if (!Array.isArray(additions)) throw new Error("delta.add_items must be an array");
    const addItems = additions.map((item, index) => validateItem(item, `delta.add_items[${index}]`));
    const existingItems = known?.items ?? new Set((bundle.items ?? []).map((item) => item.id));
    const addedItemIds = addItems.map((item) => item.id);
    unique(addedItemIds, "delta added item ids");
    for (const itemId of addedItemIds) {
      if (existingItems.has(itemId)) throw new Error(`Knowledge item id collision: ${itemId}`);
    }
    const added = new Set(addedItemIds);
    const finalItems = { has: (itemId: string): boolean => existingItems.has(itemId) || added.has(itemId) };
    const gapAdditions = proposal.add_gaps === undefined ? [] : proposal.add_gaps;
    if (!Array.isArray(gapAdditions)) throw new Error("delta.add_gaps must be an array");
    const addGaps = gapAdditions.map((gap, index) => validateGap(gap, `delta.add_gaps[${index}]`));
    const existingGaps = known?.gaps ?? new Set((bundle.gaps ?? []).map((gap) => gap.id));
    const addedGapIds = addGaps.map((gap) => gap.id);
    unique(addedGapIds, "delta added gap ids");
    for (const gapId of addedGapIds) {
      if (existingGaps.has(gapId)) throw new Error(`Knowledge gap id collision: ${gapId}`);
    }
    for (const [index, gap] of addGaps.entries()) {
      for (const itemId of gap.resolved_by_item_ids ?? []) {
        if (!finalItems.has(itemId)) throw new Error(`delta.add_gaps[${index}] resolves with missing item ${itemId}`);
      }
    }
    const superseded = optionalStringArray(proposal.supersede_item_ids, "delta.supersede_item_ids");
    unique(superseded, "delta.supersede_item_ids");
    for (const itemId of superseded) {
      if (!existingItems.has(itemId)) throw new Error(`Knowledge delta supersedes unknown item: ${itemId}`);
    }
    const rawUpdates = proposal.gap_updates === undefined ? [] : proposal.gap_updates;
    if (!Array.isArray(rawUpdates)) throw new Error("delta.gap_updates must be an array");
    const updates = rawUpdates.map((update, index) => validateGapUpdate(update, `delta.gap_updates[${index}]`));
    unique(updates.map((update) => update.gap_id), "delta gap updates");
    for (const update of updates) {
      if (!existingGaps.has(update.gap_id)) throw new Error(`Knowledge delta updates unknown gap: ${update.gap_id}`);
      for (const itemId of update.resolved_by_item_ids ?? []) {
        if (!finalItems.has(itemId)) throw new Error(`Knowledge delta resolves with missing item: ${itemId}`);
      }
    }
    validateSourceRefs(proposal.provenance, "delta.provenance");
    return structuredClone(proposal) as unknown as KnowledgeDelta;
  } catch (error) {
    if (error instanceof KnowledgeHandoffError && error.code === "invalid_bundle") throw error;
    throw new KnowledgeHandoffError(error instanceof Error ? error.message : String(error), "invalid_delta");
  }
}

export async function validateKnowledgeDeltaHistory(
  storedItems: readonly KnowledgeItem[],
  proposalValues: readonly unknown[],
  yieldAfterDelta: () => Promise<void> = async () => {},

  unread: ReadonlySet<string> = new Set(),
): Promise<KnowledgeDelta[]> {
  return replayHistory(storedItems, [], proposalValues, yieldAfterDelta, unread);
}

export async function extendKnowledgeDeltaHistory(
  storedItems: readonly KnowledgeItem[],
  checked: readonly KnowledgeDelta[],
  proposalValues: readonly unknown[],
  yieldAfterDelta: () => Promise<void> = async () => {},

  unread: ReadonlySet<string> = new Set(),
): Promise<KnowledgeDelta[]> {
  return replayHistory(storedItems, checked, proposalValues, yieldAfterDelta, unread);
}

async function replayHistory(
  storedItems: readonly KnowledgeItem[],
  checked: readonly KnowledgeDelta[],
  proposalValues: readonly unknown[],
  yieldAfterDelta: () => Promise<void>,
  unread: ReadonlySet<string>,
): Promise<KnowledgeDelta[]> {
  for (const [index, delta] of checked.entries()) {
    if (!isSealed(delta)) {
      throw new KnowledgeHandoffError(`history delta ${index} was not checked here, so nothing can be checked after it`, "invalid_delta");
    }
  }
  const store = validateKnowledgeBundle({ id: "store", project_id: "store", task: "lineage", target_kind: "store",
    items: storedItems, gaps: [], schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION });
  const stored = new Map((store.items ?? []).map(item => [item.id, item]));
  const raws = proposalValues.map(value => record(value, "delta"));
  const before = new Set(checked.flatMap(delta => (delta.add_items ?? []).map(item => item.id)));
  const introduced = new Set(raws.flatMap(raw => Array.isArray(raw.add_items)
    ? raw.add_items.map(value => typeof value === "object" && value !== null ? String((value as Record<string, unknown>).id ?? "") : "") : []));

  const items = new Set([...stored.keys(), ...unread].filter(id => !introduced.has(id) || before.has(id)));
  let gaps: KnowledgeGap[] = [];
  const fold = (delta: KnowledgeDelta): void => {
    gaps = [...gaps, ...(delta.add_gaps ?? [])];
    for (const update of delta.gap_updates ?? []) {
      gaps = gaps.map(gap => gap.id === update.gap_id ? { ...gap, status: update.status } : gap);
    }
  };
  for (const delta of checked) fold(delta);
  const out: KnowledgeDelta[] = [];
  for (const [offset, raw] of raws.entries()) {
    const index = checked.length + offset;
    const baseId = String(raw.base_bundle_id ?? "store");

    try {
      stringValue(baseId, "bundle.id");
      for (const [gapIndex, value] of gaps.entries()) {
        const gap = validateGap(value, `bundle.gaps[${gapIndex}]`);
        for (const id of gap.resolved_by_item_ids ?? []) {
          if (!items.has(id)) throw new Error(`bundle.gaps[${gapIndex}] resolves with missing item ${id}`);
        }
      }
    } catch (error) {
      throw new KnowledgeHandoffError(error instanceof Error ? error.message : String(error), "invalid_bundle");
    }
    const base: KnowledgeBundle = { id: baseId, project_id: "store", task: "lineage",
      target_kind: "store", revision: index + 1, items: [], gaps, schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION };
    const delta = validateDeltaAgainstValidatedBundle(base, { ...raw, base_bundle_id: base.id, base_revision: index + 1 },
      { items, gaps: new Set(gaps.map(gap => gap.id)) });

    if (delta.add_items) {
      delta.add_items = delta.add_items.map(added => {
        const held = stored.get(added.id);
        return held !== undefined && sameJson(held, added) ? held : added;
      });
    }
    out.push(seal(delta));
    for (const added of delta.add_items ?? []) {
      if (stored.has(added.id) || unread.has(added.id)) items.add(added.id);
    }
    fold(delta);
    await yieldAfterDelta();
  }
  return out;
}

function rejectUnsupported(bundle: KnowledgeBundle, target: KnowledgeTarget): void {
  const capabilities = new Set(target.capabilityIds);
  for (const capability of bundle.required_capability_ids ?? []) {
    if (!capabilities.has(capability)) {
      throw new KnowledgeHandoffError(`Target ${target.id} lacks ${capability}`, "missing_capability");
    }
  }

  const itemIds = new Set((bundle.items ?? []).map((item) => item.id));
  for (const itemId of bundle.handoff_policy?.required_item_ids ?? []) {
    if (!itemIds.has(itemId)) {
      throw new KnowledgeHandoffError(`Required item ${itemId} is absent`, "missing_required_item");
    }
  }
  const gapIds = new Set((bundle.gaps ?? []).map((gap) => gap.id));
  for (const gapId of bundle.handoff_policy?.required_gap_ids ?? []) {
    if (!gapIds.has(gapId)) {
      throw new KnowledgeHandoffError(`Required gap ${gapId} is absent`, "missing_required_gap");
    }
  }

  const schemas = target.supportedSchemaUris && new Set(target.supportedSchemaUris);
  const modalities = target.supportedModalities && new Set(target.supportedModalities);
  for (const item of bundle.items ?? []) {
    if (schemas && !schemas.has(item.schema_uri)) {
      throw new KnowledgeHandoffError(`Target ${target.id} cannot consume ${item.schema_uri}`, "unsupported_schema");
    }
    if (modalities && !modalities.has(item.modality)) {
      throw new KnowledgeHandoffError(`Target ${target.id} cannot consume ${item.modality}`, "unsupported_modality");
    }
  }
}

export async function runKnowledgeHandoff(args: {
  runId: string;
  bundle: KnowledgeBundle;
  target: KnowledgeTarget;
  signal?: AbortSignal;
  onEvent?: (event: KnowledgeRunEvent) => void;
}): Promise<KnowledgeExecutionResult> {
  const revision = args.bundle.revision ?? 1;
  const emit = (state: KnowledgeRunState, details?: Record<string, unknown>) =>
    args.onEvent?.({
      runId: args.runId,
      state,
      bundleId: args.bundle.id,
      bundleRevision: revision,
      targetId: args.target.id,
      occurredAt: new Date().toISOString(),
      details,
    });

  emit("planned");
  try {
    const bundle = validateKnowledgeBundle(args.bundle);
    rejectUnsupported(bundle, args.target);
    emit("running");
    const result = await args.target.execute(structuredClone(bundle), args.signal);
    let delta: KnowledgeDelta;
    try {
      const resultRecord = record(result, "result");
      onlyKeys(resultRecord, ["delta", "result_refs", "continuation"], "result");
      delta = validateKnowledgeDeltaProposal(bundle, resultRecord.delta);
      if (resultRecord.result_refs !== undefined) stringArray(resultRecord.result_refs, "result.result_refs");
      validateContinuation(resultRecord.continuation, "result.continuation");
    } catch (error) {
      if (error instanceof KnowledgeHandoffError) throw error;
      throw new KnowledgeHandoffError(error instanceof Error ? error.message : String(error), "invalid_delta");
    }
    const validated = structuredClone(result) as KnowledgeExecutionResult;
    validated.delta = delta;
    emit("completed", { resultRefs: validated.result_refs ?? [] });
    return validated;
  } catch (error) {
    emit("failed", { error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}
