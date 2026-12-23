import { canonicalJsonValue } from "./canonical.js";
import type { ArtifactRef, Extensions } from "./models.js";
import { ContractDecodeError } from "./decode.js";
import { validate } from "./schema-validation.js";
import { WORKSPACE_SCHEMA } from "./workspace-schema.js";
import type { LibraryTypes } from "./library.js";
import type { ChatTypes } from "./chat.js";

export interface WorkspaceDocument { schema_version: "1.0.0"; extensions: Extensions; }
export interface ResourceLimit { unit: string; ceiling: number; renewable: boolean; }
export interface ResourceBalanceLine extends ResourceLimit { reserved: number; spent: number; available: number; }
export interface ResourceBalance { account: string; revision: number; resources: Record<string, ResourceBalanceLine>; }
export interface WorkspacePolicy extends WorkspaceDocument {
  principal: string; account: ResourceBalance; max_active: number; max_outstanding: number;
  can_manage: boolean; can_dispatch: boolean;
}
export interface ProjectCreate extends WorkspaceDocument {
  id: string; title: string; limits: Record<string, ResourceLimit>; max_active: number; max_outstanding: number;
}
export interface ProjectSummary {
  id: string; title: string; revision: number; state: "initializing" | "active" | "cancelling" | "cancelled";
  max_active: number; max_outstanding: number;
}
export interface ProjectList extends WorkspaceDocument { items: ProjectSummary[]; next_cursor: string | null; }
export interface ProjectDetail extends WorkspaceDocument {
  project: ProjectSummary; counts: Record<string, number>; balance: ResourceBalance; parent_balance: ResourceBalance;
}
export interface ProjectTask {
  sequence: number; id: string; title: string; milestone: string; due: string | null; assignee: string | null;
  state: "queued" | "dispatching" | "submitted" | "budget_blocked" | "completed" | "failed" | "cancelled" | "blocked";
  error: string | null; result: string | null;
}
export interface ProjectTaskPage extends WorkspaceDocument { items: ProjectTask[]; next_cursor: number | null; }
export interface ProjectChange {
  revision: number; request: string; digest: string; detail: Record<string, unknown>;
}
export interface ProjectChangePage extends WorkspaceDocument { items: ProjectChange[]; next_cursor: number | null; }
export interface WorkspaceRevision extends WorkspaceDocument { revision: number; }
export interface WorkspacePulse extends WorkspaceDocument { after: number; remaining_cancellations: number; }
export interface WorkspaceDispatch extends WorkspaceDocument { outcomes: Record<string, string>; }
export interface PlanMilestone { id: string; title: string; due: string | null; }
export interface PlannedTask {
  id: string; title: string; instructions: string; kind: "ai" | "human"; assignee: string | null;
  dependencies: string[]; milestone: string | null; due: string | null; resources: Record<string, number>;
}
export interface ProjectPlanDocument extends WorkspaceDocument {
  objective: string; strategy: string; criteria: string[]; milestones: PlanMilestone[]; tasks: PlannedTask[]; sources: ArtifactRef[];
}
export interface ProjectPlanSnapshot extends WorkspaceDocument {
  project: string; revision: number; digest: string | null; author: string | null; plan: ProjectPlanDocument | null;
}
export interface ProjectProgramRequest extends WorkspaceDocument {
  request: string; expected_revision: number; plan_revision: number; programs: Record<string, ArtifactRef>;
}
export interface ProjectProgramResult extends WorkspaceDocument {
  project: string; revision: number; plan_revision: number; tasks: Record<string, string>;
}
export interface ProjectResultRequest extends WorkspaceDocument { task: string; }
export interface ProjectResultPreviewRequest extends ProjectResultRequest { role: "output" | "evidence"; index: number; }
export interface ProjectResult extends WorkspaceDocument {
  project: string; task: string;
  status: "satisfied" | "partial" | "unsupported" | "insufficient" | "conflicted" | "not_identifiable" | "budget_exhausted" | "failed" | "cancelled";
  output: ArtifactRef | null; evidence: ArtifactRef[]; limitations: string[]; unresolved: string[];
}
export interface ProjectResultPreview extends ProjectResultPreviewRequest {
  project: string; artifact: ArtifactRef; format: "text" | "json" | "image" | "binary" | "large"; content: string | null;
}
export interface HumanTaskRecord {
  project: string; plan_revision: number; task: string; actor: string; note: string;
  evidence: ArtifactRef[]; completed_at: string; receipt: ArtifactRef;
}
export interface HumanTaskCompletion extends HumanTaskRecord, WorkspaceDocument {}
export interface HumanTaskRequest extends WorkspaceDocument {
  plan_revision: number; task: string; request: string; note: string; evidence: ArtifactRef[];
}
export interface HumanTaskPage extends WorkspaceDocument {
  project: string; plan_revision: number; items: Array<{ task: string; completion: HumanTaskRecord | null; waiting_for: string[]; can_complete: boolean }>;
  next_cursor: number | null;
}

export interface WorkspaceTypes extends LibraryTypes, ChatTypes {
  workspace_policy: WorkspacePolicy; project_create: ProjectCreate; project_list: ProjectList;
  project_detail: ProjectDetail; task_page: ProjectTaskPage; change_page: ProjectChangePage;
  revision_result: WorkspaceRevision; pulse_result: WorkspacePulse; dispatch_result: WorkspaceDispatch;
  plan_document: ProjectPlanDocument; plan_snapshot: ProjectPlanSnapshot;
  program_request: ProjectProgramRequest; program_result: ProjectProgramResult;
  result_request: ProjectResultRequest; result_preview_request: ProjectResultPreviewRequest;
  task_result: ProjectResult; result_preview: ProjectResultPreview;
  human_completion_request: HumanTaskRequest; human_completion: HumanTaskCompletion; human_task_page: HumanTaskPage;
}

/** Every response crosses the same released schema before the UI can use it. */
export function decodeWorkspace<K extends keyof WorkspaceTypes>(value: unknown, definition: K): WorkspaceTypes[K] {
  const normalized = canonicalJsonValue(value, "workspace document");
  const errors = validate(normalized, {
    schemaFile: "workspace.schema.json", pointer: `#/$defs/${definition}`,
    store: { load: (filename) => {
      if (filename !== "workspace.schema.json") throw new ContractDecodeError("Unsupported workspace schema reference");
      return WORKSPACE_SCHEMA;
    } },
  });
  if (errors.length) throw new ContractDecodeError(errors.slice(0, 10).join("; "));
  return normalized as unknown as WorkspaceTypes[K];
}
