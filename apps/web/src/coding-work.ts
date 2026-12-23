import type { CodeProjectDetail } from "./team-execution.js";

type Checkpoint = CodeProjectDetail["integrations"][number];
export interface CodingCheck { command: string; passed: boolean; output: string; before: string; after: string; elapsedMs: number; observedAt: string }
export interface CodingRun {
  schema: "imbra.coding-run/1"; id: string; status: "checked" | "partial" | "unchanged";
  terminal: string; base: string; head: string; paths: string[]; checks: CodingCheck[]; checkpoints: Checkpoint[];
  summary: string; startedAt: string; finishedAt: string; independentAcceptance: "not_evaluated";
}
export interface JobObservation {
  key: string; job_id: string; command: string; state: "running" | "exited" | "interrupted" | "cancelled" | "timed_out";
  exit_code: number | null; started: number; timeout_seconds: number; total_bytes: number;
  output?: string; next_cursor?: number; output_lost?: boolean; outputObservedAt?: string;
  eventId: string; streamId: string; sequence: number; observedAt: string;
}
export interface CodingActivity {
  result?: CodingRun | { unavailable: true }; projectId?: string;
  resultEvent?: { streamId: string; sequence: number };
  jobs: JobObservation[]; jobsUnavailable?: boolean; ended?: boolean;
}
interface Event { event_type: string; subject_id: string | null; payload: Record<string, unknown>; event_id: string; stream_id: string; sequence: number; occurred_at: string }
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const string = (v: unknown, max = 4096, blank = false): v is string => typeof v === "string" && v.length <= max && (blank || !!v.trim());
const uint = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const date = (v: unknown): v is string => string(v, 64) && Number.isFinite(Date.parse(v));
const hash = (v: unknown, size: number): v is string => typeof v === "string" && new RegExp(`^[a-f0-9]{${size}}$`).test(v);
const paths = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 20000 && v.every(p => string(p));
const invalid = (): never => { throw new Error("Unsupported coding receipt"); };

/** Optional runtime records never grant acceptance or change execution settings. */
export function readCodingRun(v: unknown): CodingRun {
  if (!object(v) || v["schema"] !== "imbra.coding-run/1" || !string(v["id"]) ||
      !["checked", "partial", "unchanged"].includes(String(v["status"])) ||
      !["done", "aborted", "error", "step_limit", "empty", "budget_exhausted"].includes(String(v["terminal"])) ||
      !hash(v["base"], 40) || !hash(v["head"], 40) || !paths(v["paths"]) || !string(v["summary"], 2000, true) ||
      !date(v["startedAt"]) || !date(v["finishedAt"]) || Date.parse(v["finishedAt"]) < Date.parse(v["startedAt"]) ||
      v["independentAcceptance"] !== "not_evaluated" || !Array.isArray(v["checks"]) || v["checks"].length > 1000 ||
      !Array.isArray(v["checkpoints"]) || v["checkpoints"].length > 1000) return invalid();
  const checks = v["checks"].map(c => {
    if (!object(c) || !string(c["command"], 4000) || typeof c["passed"] !== "boolean" || !string(c["output"], 16000, true) ||
        !hash(c["before"], 64) || !hash(c["after"], 64) || !uint(c["elapsedMs"]) || !date(c["observedAt"]) ||
        (c["passed"] && c["before"] !== c["after"])) return invalid();
    return { command: c["command"], passed: c["passed"], output: c["output"], before: c["before"], after: c["after"], elapsedMs: c["elapsedMs"], observedAt: c["observedAt"] };
  });
  const checkpoints = v["checkpoints"].map(c => {
    if (!object(c) || !string(c["taskId"]) || !string(c["branch"]) || !["base", "candidate", "previous"].every(k => hash(c[k], 40)) ||
        !["integrated", "conflict", "stale", "held"].includes(String(c["status"])) || !paths(c["paths"]) || !paths(c["conflicts"]) ||
        (c["integrated"] !== undefined && !hash(c["integrated"], 40))) return invalid();
    return { taskId: c["taskId"], base: String(c["base"]), candidate: String(c["candidate"]), previous: String(c["previous"]), branch: c["branch"],
      status: c["status"] as Checkpoint["status"], paths: c["paths"], conflicts: c["conflicts"], ...(c["integrated"] === undefined ? {} : { integrated: String(c["integrated"]) }) };
  });
  if (v["status"] === "checked" && (!v["paths"].length || !checks.at(-1)?.passed || v["terminal"] !== "done")) return invalid();
  if (v["status"] === "unchanged" && v["paths"].length) return invalid();
  return { schema: "imbra.coding-run/1", id: v["id"], status: v["status"] as CodingRun["status"], terminal: String(v["terminal"]),
    base: v["base"], head: v["head"], paths: v["paths"], summary: v["summary"], startedAt: v["startedAt"], finishedAt: v["finishedAt"],
    independentAcceptance: "not_evaluated", checks, checkpoints };
}
export function readCodingRuns(raw: unknown): CodingRun[] | null {
  if (raw === undefined) return null;
  if (!Array.isArray(raw) || raw.length > 100) return invalid();
  const rows = raw.map(readCodingRun);
  if (new Set(rows.map(r => r.id)).size !== rows.length) return invalid();
  return rows;
}

export function readJob(v: unknown, event: Event, scope = "primary"): JobObservation {
  if (!object(v) || !hash(v["job_id"], 32) || !string(v["command"], 20000) ||
      !["running", "exited", "interrupted", "cancelled", "timed_out"].includes(String(v["state"])) ||
      !(v["exit_code"] === null || (typeof v["exit_code"] === "number" && Number.isSafeInteger(v["exit_code"]))) ||
      typeof v["started"] !== "number" || !Number.isFinite(v["started"]) || v["started"] <= 0 ||
      typeof v["timeout_seconds"] !== "number" || !Number.isFinite(v["timeout_seconds"]) || v["timeout_seconds"] < 1 || v["timeout_seconds"] > 3600 || !uint(v["total_bytes"]) ||
      (v["state"] === "running" && v["exit_code"] !== null) || (v["state"] === "exited" && v["exit_code"] === null)) return invalid();
  if (v["output"] !== undefined && (!string(v["output"], 24000, true) || !uint(v["next_cursor"]) || v["next_cursor"] > v["total_bytes"] || typeof v["output_lost"] !== "boolean")) return invalid();
  return { key: `${scope}/${v["job_id"]}`, job_id: v["job_id"], command: v["command"], state: v["state"] as JobObservation["state"], exit_code: v["exit_code"],
    started: v["started"], timeout_seconds: v["timeout_seconds"], total_bytes: v["total_bytes"],
    ...(v["output"] === undefined ? {} : { output: v["output"], next_cursor: Number(v["next_cursor"]), output_lost: Boolean(v["output_lost"]), outputObservedAt: event.occurred_at }),
    eventId: event.event_id, streamId: event.stream_id, sequence: event.sequence, observedAt: event.occurred_at };
}
const JOB_TOOLS = new Set(["start_job", "poll_job", "send_job_input", "stop_job", "list_jobs"]);
export function codingActivityByRun(events: readonly Event[]): Map<string, CodingActivity> {
  const result = new Map<string, CodingActivity>();
  for (const event of events) {
    if (!event.subject_id) continue;
    const state = result.get(event.subject_id) ?? { jobs: [] };
    const wrapped = event.event_type === "delegation_event" && object(event.payload["event"]) ? event.payload["event"] : null;
    const payload = wrapped ?? event.payload, type = wrapped ? payload["type"] : event.event_type;
    if (event.event_type === "project.coding_result") {
      const incoming: CodingActivity = { jobs: [], resultEvent: { streamId: event.stream_id, sequence: event.sequence } };
      try { incoming.result = readCodingRun(payload); } catch { incoming.result = { unavailable: true }; }
      if (string(payload["project_id"])) incoming.projectId = payload["project_id"];
      result.set(event.subject_id, mergeCodingActivity(state, incoming)!);
    } else if (type === "tool_result" && JOB_TOOLS.has(String(payload["name"]))) {
      try {
        if (payload["isError"] === true || !string(payload["output"], 60000)) throw Error();
        const raw: unknown = JSON.parse(payload["output"]);
        const values = payload["name"] === "list_jobs" ? raw : [raw];
        if (!Array.isArray(values) || values.length > 100) throw Error();
        const scope = wrapped ? String(event.payload["id"] ?? event.event_id) : "primary";
        result.set(event.subject_id, mergeCodingActivity(state, { jobs: values.map(v => readJob(v, event, scope)) })!);
      } catch { result.set(event.subject_id, { ...state, jobsUnavailable: true }); }
    } else if (event.event_type === "run.finished" || event.event_type === "run.failed" || event.event_type === "run.cancelled") {
      result.set(event.subject_id, { ...state, ended: true });
    }
  }
  return result;
}

/** Local archives are untrusted too; malformed optional records must not break the chat. */
export function readCodingActivity(raw: unknown): CodingActivity | undefined {
  if (raw === undefined) return undefined;
  if (!object(raw)) return { jobs: [], jobsUnavailable: true };
  const result: CodingActivity = { jobs: [] };
  if (raw["result"] !== undefined) { try { result.result = readCodingRun(raw["result"]); } catch { result.result = { unavailable: true }; } }
  if (string(raw["projectId"])) result.projectId = raw["projectId"];
  const source = raw["resultEvent"];
  if (object(source) && string(source["streamId"]) && uint(source["sequence"])) result.resultEvent = { streamId: source["streamId"], sequence: source["sequence"] };
  if (raw["ended"] === true) result.ended = true;
  if (raw["jobsUnavailable"] === true) result.jobsUnavailable = true;
  if (!Array.isArray(raw["jobs"]) || raw["jobs"].length > 100) { result.jobsUnavailable = true; return result; }
  for (const j of raw["jobs"]) {
    try {
      if (!object(j) || !string(j["key"]) || !string(j["eventId"]) || !string(j["streamId"]) || !uint(j["sequence"]) || !date(j["observedAt"]) ||
          !j["key"].endsWith(`/${j["job_id"]}`)) throw Error();
      const job = readJob(j, { event_type: "tool_result", subject_id: null, payload: {}, event_id: j["eventId"], stream_id: j["streamId"], sequence: j["sequence"], occurred_at: j["observedAt"] }, j["key"].slice(0, j["key"].lastIndexOf("/")));
      if (job.output !== undefined && date(j["outputObservedAt"])) job.outputObservedAt = j["outputObservedAt"];
      result.jobs.push(job);
    } catch { result.jobsUnavailable = true; }
  }
  return result;
}

/** An older replay cannot turn a finished job back into a live one or erase its receipt. */
export function mergeCodingActivity(previous?: CodingActivity, next?: CodingActivity): CodingActivity | undefined {
  const held = readCodingActivity(previous), incoming = readCodingActivity(next);
  if (!incoming) return held;
  if (!held) return incoming;
  const jobs = new Map(held.jobs.map(j => [j.key, j]));
  for (const j of incoming.jobs) {
    const old = jobs.get(j.key);
    if (!old || (old.streamId === j.streamId && j.sequence > old.sequence)) jobs.set(j.key,
      old?.output !== undefined && j.output === undefined ? { ...j, output: old.output, next_cursor: old.next_cursor!, output_lost: old.output_lost!, outputObservedAt: old.outputObservedAt! } : j);
  }
  const oldEvent = held.resultEvent, newEvent = incoming.resultEvent;
  const newer = incoming.result && (!held.result || !oldEvent || (newEvent && oldEvent.streamId === newEvent.streamId && newEvent.sequence > oldEvent.sequence));
  return { ...held, ...(newer ? { result: incoming.result!, resultEvent: incoming.resultEvent!, ...(incoming.projectId ? { projectId: incoming.projectId } : {}) } : {}),
    jobs: [...jobs.values()].slice(-100), ...(held.jobsUnavailable || incoming.jobsUnavailable ? { jobsUnavailable: true } : {}),
    ...(held.ended || incoming.ended ? { ended: true } : {}) };
}
