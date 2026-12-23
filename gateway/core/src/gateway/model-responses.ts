import { isDeepStrictEqual } from "node:util";
import { safeProviderIdentity } from "../connections/provider.js";
import type { ArtifactRef, EventEnvelope } from "../contracts/index.js";
import type { PublicConnection } from "../connections/types.js";
import type { AdmittedModelTarget } from "../connections/model-targets.js";

export type ModelResponseStatus = "queued" | "running" | "completed" | "failed" | "stopped";
export interface ModelResponse {
  run_id: string;
  target_index: number;
  model: string;
  label: string;
  provider: string;
  model_connection: PublicConnection | null;
  status: ModelResponseStatus;
  error: { code: string; message: string } | null;
  output: ArtifactRef | null;
}
export interface ModelResponses {
  schema_version: "1.0.0";
  revision: number;
  created_at: string;
  parent_run_id: string;
  problem_id: string;
  command_id: string;
  execution_order: "sequential";
  status: "queued" | "running" | "completed" | "partial" | "failed" | "stopped";
  targets: ModelResponse[];
}

export function modelResponses(parent: string, problem: string, command: string, targets: readonly AdmittedModelTarget[], ids: readonly string[], createdAt = new Date().toISOString()): ModelResponses {
  return { schema_version: "1.0.0", revision: 0, created_at: createdAt, parent_run_id: parent, problem_id: problem, command_id: command,
    execution_order: "sequential", status: "queued", targets: targets.map((target, index) => ({
      run_id: ids[index]!, target_index: index, model: target.model, label: target.label, provider: safeProviderIdentity(target.providerConfig.id),
      model_connection: target.modelConnection ? structuredClone(target.modelConnection.snapshot) : null,
      status: "queued", error: null, output: null,
    })) };
}

export function modelResponsesStatus(targets: readonly ModelResponse[]): ModelResponses["status"] {
  if (targets.some(target => target.status === "running")) return "running";
  if (targets.some(target => target.status === "queued")) return targets.every(target => target.status === "queued") ? "queued" : "running";
  if (targets.every(target => target.status === "completed")) return "completed";
  if (targets.some(target => target.status === "completed")) return "partial";
  return targets.some(target => target.status === "failed") ? "failed" : "stopped";
}

export function restoredModelResponses(raw: unknown, childEvents: readonly EventEnvelope[] = []): ModelResponses | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as ModelResponses;
  if (value.schema_version !== "1.0.0" || value.execution_order !== "sequential" ||
    !Number.isSafeInteger(value.revision) || value.revision < 0 || typeof value.created_at !== "string" || !Number.isFinite(Date.parse(value.created_at)) ||
    ![value.parent_run_id, value.problem_id, value.command_id].every(id => typeof id === "string" && id.length > 0) ||
    !Array.isArray(value.targets) || value.targets.length < 2 || value.targets.length > 4 ||
    new Set(value.targets.map(target => target?.run_id)).size !== value.targets.length) return null;
  if (value.targets.some((target, index) => !target || target.run_id === value.parent_run_id ||
    ![target.run_id, target.model, target.label, target.provider].every(field => typeof field === "string" && field.length > 0) ||
    target.target_index !== index || !["queued", "running", "completed", "failed", "stopped"].includes(target.status))) return null;
  const result: ModelResponses = { schema_version: "1.0.0", revision: value.revision, created_at: value.created_at, parent_run_id: value.parent_run_id, problem_id: value.problem_id,
    command_id: value.command_id, execution_order: "sequential", status: "queued", targets: value.targets.map(target => ({
      run_id: target.run_id, target_index: target.target_index, model: target.model, label: target.label, provider: target.provider,
      model_connection: structuredClone(target.model_connection ?? null), status: target.status,
      error: target.error && typeof target.error.code === "string" && typeof target.error.message === "string"
        ? { code: target.error.code, message: target.error.message } : null, output: structuredClone(target.output ?? null),
    })) };
  const before = structuredClone(result.targets);
  for (const target of result.targets) {
    if (target.status === "running" || target.status === "queued") {
      target.status = "stopped";
      target.error = { code: "run_interrupted", message: "The gateway restarted before this response finished. Submit a new message to run it again." };
    }
  }
  for (const target of result.targets) {
    const mine = childEvents.filter(event => event.subject_id === target.run_id && event.causation_id === result.command_id &&
      event.payload["parent_run_id"] === result.parent_run_id);
    const output = mine.findLast(event => event.event_type === "assistant.completed")?.artifacts[0];
    if (output) target.output = structuredClone(output);
    const finished = mine.findLast(event => event.event_type === "run.finished");
    if (finished && ["done", "empty", "error", "aborted", "budget_exhausted", "step_limit"].includes(String(finished.payload["terminal"]))) {
      const terminal = finished.payload["terminal"];
      target.status = terminal === "done" ? "completed" : terminal === "aborted" ? "stopped" : "failed";
      target.error = target.status === "completed" ? null : {
        code: terminal === "aborted" ? "response_stopped" : terminal === "budget_exhausted" ? "model_budget_exhausted" : "model_response_failed",
        message: typeof finished.payload["message"] === "string" ? finished.payload["message"] : "This response did not finish successfully.",
      };
    }
  }
  result.status = modelResponsesStatus(result.targets);
  if (!isDeepStrictEqual(result.targets, before) || result.status !== value.status) result.revision += 1;
  return result;
}
