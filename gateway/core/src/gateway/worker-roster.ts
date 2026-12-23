import type { EventEnvelope } from "../contracts/models.js";

export interface WorkerRecord {
  id: string;
  persona: string;
  model: string;
  task: string;
  state: "running" | "paused" | "done" | "failed" | "stopped";
  activity: string;
  parent?: string;
  started_at: string;
  finished_at?: string;
}

export class WorkerRoster {
  private rows = new Map<string, WorkerRecord>();
  private sequences = new Map<string, number>();
  private closed = false;
  private tasks = new Map<string, string>();

  apply(event: Pick<EventEnvelope, "event_type" | "payload" | "sequence" | "occurred_at">): boolean {
    const visit = (type: string, payload: Record<string, unknown>, parent?: string): boolean => {
      if (type === "delegation_plan" && Array.isArray(payload["nodes"])) {
        for (const node of payload["nodes"]) if (node && typeof node === "object" && typeof node.taskId === "string" && typeof node.task === "string") {
          this.tasks.set(`${parent ?? ""}/${node.taskId}`, node.task);
        }
        return false;
      }
      const id = typeof payload["id"] === "string" ? payload["id"] : "";
      if (type === "delegation_event") {
        const nested = payload["event"];
        if (!nested || typeof nested !== "object" || Array.isArray(nested)) return false;
        const child = nested as Record<string, unknown>;
        const childType = String(child["type"] ?? "");
        if (childType.startsWith("delegation_")) return visit(childType, child, id);
        const row = this.rows.get(id);
        if (!row || !["running", "paused"].includes(row.state) || event.sequence <= (this.sequences.get(id) ?? 0)) return false;
        let activity: string | undefined;
        if (childType === "tool_call") activity = String(child["name"] ?? "Tool");
        if (["step", "tool_result", "resumed"].includes(childType)) activity = "Thinking";
        if (childType === "paused") activity = "Paused between steps";
        if (!activity) return false;
        row.activity = activity;
        row.state = childType === "paused" ? "paused" : "running";
        this.sequences.set(id, event.sequence);
        return true;
      }
      if (type === "delegation_start" && id && !this.closed) {
        if (event.sequence <= (this.sequences.get(id) ?? 0)) return false;
        this.rows.set(id, { id, persona: String(payload["persona"] ?? "Worker"), model: String(payload["model"] ?? "Unknown model"),
          task: (this.tasks.get(`${parent ?? ""}/${payload["taskId"]}`) ?? String(payload["task"] ?? "")).split("\n")[0]!.slice(0, 240), state: "running", activity: "Thinking",
          started_at: event.occurred_at, ...(parent ? { parent } : {}) });
        this.sequences.set(id, event.sequence);
        return true;
      }
      if (type === "delegation_end" && id) {
        const row = this.rows.get(id);
        if (!row || event.sequence <= (this.sequences.get(id) ?? 0) || row.state === "stopped") return false;
        row.state = payload["isError"] === true ? "failed" : "done";
        row.activity = row.state === "failed" ? String(payload["error"] ?? "Failed").slice(0, 180) : "Finished · output awaits review";
        row.finished_at = event.occurred_at;
        this.sequences.set(id, event.sequence);
        return true;
      }
      if (type === "run.stopped" || type === "run.finished") {
        this.closed = true;
        for (const row of this.rows.values()) if (["running", "paused"].includes(row.state)) {
          row.state = type === "run.stopped" ? "stopped" : "failed";
          row.activity = type === "run.stopped" ? "Stop requested" : "Run ended without a worker completion";
          row.finished_at = event.occurred_at;
        }
        return this.rows.size > 0;
      }
      return false;
    };
    return visit(event.event_type, event.payload);
  }

  snapshot(): WorkerRecord[] { return [...this.rows.values()].map(row => ({ ...row })); }
}

export function workersFromEvents(events: readonly EventEnvelope[]): WorkerRecord[] {
  const roster = new WorkerRoster();
  for (const event of [...events].sort((a, b) => a.sequence - b.sequence)) roster.apply(event);
  return roster.snapshot();
}
