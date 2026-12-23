import type {
  ApprovalDecision,
  ApprovalRequestEnvelope,
  ArtifactRef,
  ClientSession,
  EventPage,
  Problem,
  Program,
  Result,
} from "../contracts/index.js";

export interface WorkState {
  work_id: string;
  node_id: string;
  status: string;
  progress: number;
  worker: string;
}

export interface ExecutionState {
  run_id: string;
  revision: number;
  status: string;
  work: WorkState[];
}

export interface KnowledgeClaim {
  claim_id: string;
  statement: string;
  state: string;
  confidence: number;
  evidence_ids: string[];

  modality?: string;

  artifact_ref?: string | null;
  media_type?: string | null;

  content_hash?: string | null;

  basis?: string | null;

  described_by?: string | null;

  recognized_by?: string | null;

  source?: string | null;

  source_path?: string | null;

  citation?: import("../agent/locator.js").Citation | null;

  limits?: string | null;

  recorded_at?: string | null;

  found_by?: "meaning";
}

export interface KnowledgeGap {
  gap_id: string;
  statement: string;
  state: string;
}

export interface KnowledgeView {
  snapshot_id: string;
  claims: KnowledgeClaim[];
  gaps: KnowledgeGap[];

  total_claims?: number;
}

export interface WorkbenchDocument {
  schema_version: "1.0.0";
  fixture_id?: string;
  session: ClientSession;
  problem: Problem;
  program: Program;
  execution: ExecutionState;
  event_page: EventPage;
  result: Result;
  knowledge: KnowledgeView;
  approvals: ApprovalRequestEnvelope[];
  artifacts: ArtifactRef[];
}

export interface CommandReceipt {
  command_id: string;
  idempotency_key?: string;
  state: string;
  revision: number;
}

export interface ApprovalReceipt {
  decision_id: string;
  approval_id: string;
  state: ApprovalDecision["state"];
  revision: number;
}

export interface ArtifactChunkReceipt {
  upload_id: string;
  artifact_id: string;
  accepted_offset: number;
  next_offset: number;
  complete: boolean;
}
