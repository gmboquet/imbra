import type { EventEnvelope, ApprovalRequest } from "@imbra/client-contracts";
import type { LiveRun } from "./run-control.js";

export interface ComputerState {
  status: "idle" | "observing" | "approval" | "executing" | "proposed" | "executed" | "failed" | "reported";
  application: string | null;
  action: string;
  instruction: string;
  observedAt: string | null;
  live: LiveRun | null;
}
const isComputer = (name: unknown) => typeof name === "string" && /^agent[_-]s__(propose|execute)$/.test(name);
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
export function computerState(events: readonly EventEnvelope[], approvals: readonly ApprovalRequest[], live: LiveRun | null): ComputerState {
  const state: ComputerState = { status: "idle", application: null, action: "", instruction: "", observedAt: null, live: null };
  // Only the active run can control this computer. Old chat events never become a live indicator.
  if (!live) return state;
  for (const e of [...events].sort((a,b) => a.sequence-b.sequence)) {
    if (e.subject_id !== live.runId || !isComputer(e.payload["name"])) continue;
    const p = e.payload, input = object(p["input"]);
    state.live = live;
    if (e.event_type === "tool_call") {
      state.status = String(p["name"]).endsWith("__propose") ? "observing" : "executing";
      if (String(p["name"]).endsWith("__propose")) state.action = "";
      if (typeof input["instruction"] === "string") state.instruction = input["instruction"];
      if (typeof input["action"] === "string") state.action = input["action"];
    } else if (e.event_type === "tool_result") {
      let result: Record<string, unknown> = {};
      try { result = object(JSON.parse(String(p["output"] ?? ""))); } catch { /* failed/older output is not a receipt */ }
      state.status = p["isError"] === true || result["status"] === "error" ? "failed"
        : result["status"] === "proposed" ? "proposed" : result["status"] === "executed" ? "executed" : "reported";
      if (Object.hasOwn(result, "application_id")) {
        state.application = typeof result["application_id"] === "string" ? result["application_id"] : null;
        state.observedAt = e.occurred_at;
      }
      if (typeof result["action"] === "string") state.action = result["action"];
    }
  }
  if (approvals.some(a => a.command_id === live.runId && /agent[_-]s\//.test(a.action + " " + a.reason))) {
    state.live = live; state.status = "approval";
  }
  return state;
}
