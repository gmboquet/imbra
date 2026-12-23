export const CLIENT_PROTOCOL_VERSION = "1.0.0" as const;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };
export type Extensions = Record<`${string}:${string}`, JsonValue>;

export type Effect = "pure" | "read" | "write" | "external" | "privileged";
export type ResultStatus =
  | "satisfied"
  | "partial"
  | "unsupported"
  | "insufficient"
  | "conflicted"
  | "not_identifiable"
  | "budget_exhausted"
  | "failed"
  | "cancelled";

export interface Authority {
  principals: string[];
  readable_scopes: string[];
  writable_scopes: string[];
  allowed_effects: Effect[];
  approvals: string[];
}

export interface ResourceBudget {
  wall_seconds: number;
  cpu_seconds: number;
  accelerator_seconds: number;
  memory_bytes: number;
  storage_bytes: number;
  network_bytes: number;
  tokens: number;
  cost: number;
  child_depth: number;
}

export interface ArtifactRef {
  artifact_id: string;
  schema_id: string;
  schema_version: string;
  content_sha256: string;
  media_type: string;
  revision: number;
  size_bytes: number | null;
}

export interface ClientSession {
  schema_version: typeof CLIENT_PROTOCOL_VERSION;
  session_id: string;
  principal_id: string;
  created_at: string;
  expires_at: string;
  authority: Authority;
  event_cursor: string | null;
  extensions: Extensions;
}

export interface CommandEnvelope<T extends JsonObject = JsonObject> {
  schema_version: typeof CLIENT_PROTOCOL_VERSION;
  command_id: string;
  client_request_id: string;
  idempotency_key: string;
  command_type: string;
  target_id: string;
  scope: string;
  payload: T;
  authority: Authority;
  issued_at: string;
  deadline: string;
  expected_revision: number | null;
  extensions: Extensions;
}

export interface EventEnvelope<T extends JsonObject = JsonObject> {
  schema_version: typeof CLIENT_PROTOCOL_VERSION;
  event_id: string;
  stream_id: string;
  sequence: number;
  event_type: string;
  subject_id: string;
  subject_revision: number;
  occurred_at: string;
  payload: T;
  artifacts: ArtifactRef[];
  causation_id: string | null;
  correlation_id: string | null;
  extensions: Extensions;
}

export interface EventPage {
  schema_version: typeof CLIENT_PROTOCOL_VERSION;
  events: EventEnvelope[];
  next_cursor: string;
  has_more: boolean;
}

export interface ArtifactUpload {
  schema_version: typeof CLIENT_PROTOCOL_VERSION;
  upload_id: string;
  artifact: ArtifactRef;
  offset: number;
  length: number;
  total_length: number;
  chunk_sha256: string;
  idempotency_key: string;
  expires_at: string;
}

export interface ApprovalRequest {
  schema_version: typeof CLIENT_PROTOCOL_VERSION;
  approval_id: string;
  command_id: string;
  requested_authority: Authority;
  action: string;
  reason: string;
  expires_at: string;
  evidence: ArtifactRef[];
  rollback: string | null;
}

export type ApprovalState = "approved" | "denied" | "narrowed";

export interface ApprovalDecision {
  schema_version: typeof CLIENT_PROTOCOL_VERSION;
  decision_id: string;
  approval_id: string;
  principal_id: string;
  state: ApprovalState;
  decided_at: string;
  effective_authority: Authority;
  reason: string | null;
}

export type KnowledgeOperation = "add" | "amend" | "retract" | "review";

export interface KnowledgeMutation {
  mutation_id: string;
  operation: KnowledgeOperation;
  subject_id: string;
  expected_revision: number | null;
  payload: JsonObject;
  evidence: ArtifactRef[];
}

export interface KnowledgeSyncRequest {
  schema_version: typeof CLIENT_PROTOCOL_VERSION;
  sync_id: string;
  client_request_id: string;
  idempotency_key: string;
  snapshot_id: string;
  event_cursor: string | null;
  mutations: KnowledgeMutation[];
  authority: Authority;
}

export interface CapabilityRef {
  capability_id: string;
  version: string;
  input_schema: string;
  output_schema: string;
  effects: Effect[];
  verifier: string | null;
}

export interface Problem {
  schema_version: typeof CLIENT_PROTOCOL_VERSION;
  problem_id: string;
  objective: string;
  output_schema: string;
  acceptance: JsonObject;
  evidence: string[];
  inputs: ArtifactRef[];
  authority: Authority;
  budget: ResourceBudget;
  parent_problem_id: string | null;
  extensions: Extensions;
}

export interface ProgramNode {
  node_id: string;
  operation: string;
  capability: CapabilityRef | null;
  dependencies: string[];
  input_refs: string[];
  child_problem: Problem | null;
  terminal: boolean;
}

export interface Program {
  schema_version: typeof CLIENT_PROTOCOL_VERSION;
  program_id: string;
  problem_id: string;
  nodes: ProgramNode[];
  architecture_epoch: string;
  revision: number;
  parent_program_sha256: string | null;
}

export interface Result {
  schema_version: typeof CLIENT_PROTOCOL_VERSION;
  problem_id: string;
  status: ResultStatus;
  output: ArtifactRef | null;
  evidence: ArtifactRef[];
  limitations: string[];
  unresolved: string[];
  run_id: string | null;
}
