import type { ArtifactContent } from "./client.js";
import type {
  ApprovalRequest,
  ArtifactRef,
  EventEnvelope,
  EventPage,
  JsonValue,
  ResourceBudget,
  Result,
} from "@imbra/client-contracts";

export interface RenderPolicy {
  maxCharacters: number;
  maxEvents: number;
}

const DEFAULT_POLICY: RenderPolicy = { maxCharacters: 32_000, maxEvents: 1_000 };

const normalizePolicy = (value: Partial<RenderPolicy>): RenderPolicy => {
  const resolved = { ...DEFAULT_POLICY, ...value };
  if (
    !Number.isSafeInteger(resolved.maxCharacters) ||
    !Number.isSafeInteger(resolved.maxEvents) ||
    resolved.maxCharacters < 20 ||
    resolved.maxEvents <= 0
  ) {
    throw new RangeError("render limits must be positive safe integers");
  }
  return resolved;
};

const clean = (value: string): string =>
  value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "�");

/**
 * A context change, as one line.
 *
 * The daemon used to store a rendered multi-line block beside the structured change and this printed
 * it whole -- several lines of it inside a listing that gives one line per event. It stores only the
 * change now, so this says the part that belongs in a listing: how much moved, and how much of it.
 * The full account is what `imbra result` and the app's own view are for.
 */
const contextChange = (payload: EventEnvelope["payload"]): string | null => {
  const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const before = n(payload["tokens_before"]);
  const after = n(payload["tokens_after"]);
  const count = (key: string): number => (Array.isArray(payload[key]) ? (payload[key] as unknown[]).length : 0);
  const entered = count("entered");
  const left = count("left");
  if (before === after && entered === 0 && left === 0) return null;
  const delta = after - before;
  const moved = [entered > 0 ? `+${entered} in` : "", left > 0 ? `-${left} out` : ""].filter(Boolean).join(", ");
  return `context ${before} → ${after} tokens (${delta >= 0 ? "+" : ""}${delta})${moved ? ` · ${moved}` : ""}`;
};

const summary = (event: EventEnvelope): string => {
  if (event.event_type === "context_change") {
    const said = contextChange(event.payload);
    if (said !== null) return said;
  }
  const values = [event.payload.summary, event.payload.message, event.payload.status];
  const selected = values.find((value) => typeof value === "string" && value.trim());
  return typeof selected === "string" ? selected : event.event_type;
};

const bounded = (value: string, policy: RenderPolicy): string =>
  value.length <= policy.maxCharacters
    ? value
    : `${value.slice(0, Math.max(0, policy.maxCharacters - 20))}\n… output truncated …`;

export function renderEvent(event: EventEnvelope): string {
  const artifacts = event.artifacts.length
    ? ` artifacts=${event.artifacts.map((item) => item.artifact_id).join(",")}`
    : "";
  return clean(
    `[${event.sequence}] ${event.event_type} ${event.subject_id}@r${event.subject_revision}: ` +
      `${summary(event)}${artifacts}`,
  );
}

export function renderEventPage(
  page: EventPage,
  policy: Partial<RenderPolicy> = {},
): string {
  const limits = normalizePolicy(policy);
  const selected = page.events.slice(0, limits.maxEvents);
  const suffix = page.events.length > selected.length
    ? [`… ${page.events.length - selected.length} events omitted …`]
    : [];
  return bounded([...selected.map(renderEvent), ...suffix].join("\n"), limits);
}

export function renderResult(result: Result, policy: Partial<RenderPolicy> = {}): string {
  const limits = normalizePolicy(policy);
  const lines = [
    `status: ${result.status}`,
    `problem: ${result.problem_id}`,
    `run: ${result.run_id ?? "none"}`,
    `output: ${result.output?.artifact_id ?? "none"}`,
    ...(result.output ? [`sha256: ${result.output.content_sha256}`] : []),
    ...result.limitations.map((value) => `limitation: ${clean(value)}`),
    ...result.unresolved.map((value) => `unresolved: ${clean(value)}`),
    ...result.evidence.map((value) => `evidence: ${value.artifact_id} ${value.content_sha256}`),
  ];
  return bounded(clean(lines.join("\n")), limits);
}

export function renderArtifact(
  artifact: ArtifactRef | ArtifactContent,
  renderPolicy: Partial<RenderPolicy> = {},
): string {
  const limits = normalizePolicy(renderPolicy);
  return bounded(clean([
    `artifact: ${artifact.artifact_id}`,
    ...("schema_id" in artifact ? [`schema: ${artifact.schema_id}@${artifact.schema_version}`] : []),
    `media: ${artifact.media_type}`,
    ...("revision" in artifact ? [`revision: ${artifact.revision}`] : []),
    `size: ${artifact.size_bytes ?? "unknown"}`,
    `sha256: ${artifact.content_sha256}`,
    ...("text" in artifact && artifact.text !== null ? ["", artifact.text] : []),
  ].join("\n")), limits);
}

export function renderApproval(
  approval: ApprovalRequest,
  renderPolicy: Partial<RenderPolicy> = {},
): string {
  const limits = normalizePolicy(renderPolicy);
  return bounded(clean([
    `approval: ${approval.approval_id}`,
    `action: ${approval.action}`,
    `reason: ${approval.reason}`,
    `effects: ${approval.requested_authority.allowed_effects.join(",") || "none"}`,
    `expires: ${approval.expires_at}`,
    `rollback: ${approval.rollback ?? "none"}`,
  ].join("\n")), limits);
}

export function renderResources(
  resources: ResourceBudget,
  renderPolicy: Partial<RenderPolicy> = {},
): string {
  const limits = normalizePolicy(renderPolicy);
  return bounded([
    `wall_seconds: ${resources.wall_seconds}`,
    `cpu_seconds: ${resources.cpu_seconds}`,
    `accelerator_seconds: ${resources.accelerator_seconds}`,
    `memory_bytes: ${resources.memory_bytes}`,
    `storage_bytes: ${resources.storage_bytes}`,
    `network_bytes: ${resources.network_bytes}`,
    `tokens: ${resources.tokens}`,
    `cost: ${resources.cost}`,
    `child_depth: ${resources.child_depth}`,
  ].join("\n"), limits);
}

export function renderJSON(value: JsonValue, maxCharacters = 128_000): string {
  const json = JSON.stringify(value, null, 2).replace(
    /[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  if (json.length > normalizePolicy({ maxCharacters }).maxCharacters) {
    throw new RangeError("JSON output exceeds the display limit.");
  }
  return json;
}
