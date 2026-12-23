import type { ExecutionCatalog, ExecutionRequest } from "./execution-environment.js";
import type { ModelCatalog } from "./model-catalog.js";
import { t } from "./i18n.js";

export type TeamMode = "single" | "same-model" | "heterogeneous";
export const TEAM_ROLES = ["coder", "tester", "reviewer"] as const;
export type TeamRole = typeof TEAM_ROLES[number];
export interface RoleBinding { provider: string; model: string }
export interface TeamExecution {
  protocol: "imbra.team/1"; mode: TeamMode; token_budget: number; project_id?: string;
  bindings?: Partial<Record<TeamRole, RoleBinding>>;
}
export interface CodeProject { project_id: string; title: string; created_at: string }
export interface TeamCapability {
  protocol: "imbra.team/1"; modes: TeamMode[]; default_mode: "single"; default_token_budget: number;
  min_tokens: number; max_tokens: number; requires_isolated_environment: true; managed_bindings: false;
  providers: { provider: string; label: string; models: string[]; local: boolean }[];
}
export interface CodeProjects { schema_version: "imbra.code-projects/1"; projects: CodeProject[]; team_execution: TeamCapability }
export interface CodeProjectDetail {
  schema_version: "imbra.code-projects/1"; project: CodeProject; history: string;
  /** Optional additions are decoded separately; malformed extras must not hide valid Git history. */
  github?: unknown; coordination?: unknown; coding_runs?: unknown;
  integrations: { taskId: string; base: string; candidate: string; branch: string; previous: string;
    status: "integrated" | "conflict" | "stale" | "held"; integrated?: string; paths: string[]; conflicts: string[] }[];
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 4096;
const positive = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 10000 && v.every(text);
function project(v: unknown): CodeProject {
  if (!object(v) || !text(v["project_id"]) || !text(v["title"]) || !text(v["created_at"]) || !Number.isFinite(Date.parse(v["created_at"]))) throw new Error(t("teamrun.invalidProjects"));
  return { project_id: v["project_id"], title: v["title"], created_at: v["created_at"] };
}
export function readCreatedProject(v: unknown): CodeProject {
  if (!object(v) || v["schema_version"] !== "imbra.code-projects/1") throw new Error(t("teamrun.invalidProjects"));
  return project(v["project"]);
}
export function readCodeProjects(v: unknown): CodeProjects {
  if (!object(v) || v["schema_version"] !== "imbra.code-projects/1" || !Array.isArray(v["projects"]) || v["projects"].length > 10000 || !object(v["team_execution"])) throw new Error(t("teamrun.unavailable"));
  const c = v["team_execution"];
  if (c["protocol"] !== "imbra.team/1" || c["default_mode"] !== "single" || c["requires_isolated_environment"] !== true || c["managed_bindings"] !== false ||
      !positive(c["default_token_budget"]) || !positive(c["min_tokens"]) || !positive(c["max_tokens"]) || c["min_tokens"] > c["max_tokens"] || c["default_token_budget"] < c["min_tokens"] || c["default_token_budget"] > c["max_tokens"] ||
      !strings(c["modes"]) || !c["modes"].includes("single") || c["modes"].some(m => !["single", "same-model", "heterogeneous"].includes(m)) || !Array.isArray(c["providers"])) throw new Error(t("teamrun.unavailable"));
  const providers = c["providers"].map(p => {
    if (!object(p) || !text(p["provider"]) || !text(p["label"]) || !strings(p["models"]) || typeof p["local"] !== "boolean") throw new Error(t("teamrun.invalidProjects"));
    return { provider: p["provider"], label: p["label"], models: p["models"], local: p["local"] };
  });
  const projects = v["projects"].map(project);
  if (new Set(projects.map(p => p.project_id)).size !== projects.length || new Set(providers.map(p => p.provider)).size !== providers.length) throw new Error(t("teamrun.invalidProjects"));
  return { schema_version: "imbra.code-projects/1", projects, team_execution: { protocol: "imbra.team/1", modes: c["modes"] as TeamMode[],
    default_mode: "single", default_token_budget: c["default_token_budget"], min_tokens: c["min_tokens"], max_tokens: c["max_tokens"],
    requires_isolated_environment: true, managed_bindings: false, providers } };
}
export function readCodeProjectDetail(v: unknown, id: string): CodeProjectDetail {
  const p = readCreatedProject(v);
  if (p.project_id !== id || !object(v) || typeof v["history"] !== "string" || v["history"].length > 2_000_000 || !Array.isArray(v["integrations"]) || v["integrations"].length > 100) throw new Error(t("teamrun.invalidProjects"));
  const integrations = v["integrations"].map(r => {
    if (!object(r) || !["taskId", "base", "candidate", "branch", "previous"].every(k => typeof r[k] === "string") ||
        !["integrated", "conflict", "stale", "held"].includes(String(r["status"])) || !strings(r["paths"]) || !strings(r["conflicts"]) ||
        (r["integrated"] !== undefined && !text(r["integrated"]))) throw new Error(t("teamrun.invalidProjects"));
    return { taskId: String(r["taskId"]), base: String(r["base"]), candidate: String(r["candidate"]), branch: String(r["branch"]), previous: String(r["previous"]),
      status: r["status"] as CodeProjectDetail["integrations"][number]["status"], paths: r["paths"], conflicts: r["conflicts"],
      ...(r["integrated"] === undefined ? {} : { integrated: String(r["integrated"]) }) };
  });
  return { schema_version: "imbra.code-projects/1", project: p, history: v["history"], integrations,
    ...(v["coding_runs"] === undefined ? {} : { coding_runs: v["coding_runs"] }),
    ...(v["github"] === undefined ? {} : { github: v["github"] }), ...(v["coordination"] === undefined ? {} : { coordination: v["coordination"] }) };
}

export function bindingChoices(capability: TeamCapability, catalog: ModelCatalog | null): (RoleBinding & { label: string })[] {
  const rows = new Map<string, RoleBinding & { label: string }>();
  for (const p of capability.providers) {
    const models = new Set([...p.models, ...(catalog?.models.filter(m => m.origin === "configured_provider" && m.source.id === p.provider &&
      m.capabilities.tools !== false && m.available_actions.some(a => a.operation === "chat")).flatMap(m => m.model ? [m.model] : []) ?? [])]);
    const sourceLabel = p.label === p.provider || /^configured-[a-f0-9]+$/i.test(p.label)
      ? (p.local ? t("teamrun.localProvider") : t("teamrun.remoteProvider")) : p.label;
    for (const model of models) rows.set(JSON.stringify([p.provider, model]), { provider: p.provider, model, label: `${model} · ${sourceLabel}` });
  }
  const choices = [...rows.values()];
  return choices.map(c => choices.some(other => other.provider !== c.provider && other.label === c.label)
    ? { ...c, label: `${c.label} · ${c.provider.replace(/^configured-/, "").slice(0, 8)}` } : c);
}

/** Called again at submission; a stale editor cannot widen an execution environment. */
export function readTeamExecution(raw: unknown, cap: CodeProjects | null, environment: ExecutionRequest, catalog: ExecutionCatalog | null,
  models: ModelCatalog | null = null): TeamExecution {
  if (!cap) throw new Error(t("teamrun.unavailable"));
  if (!object(raw) || raw["protocol"] !== "imbra.team/1" || !cap.team_execution.modes.includes(raw["mode"] as TeamMode) ||
      !positive(raw["token_budget"]) || raw["token_budget"] < cap.team_execution.min_tokens || raw["token_budget"] > cap.team_execution.max_tokens ||
      Object.keys(raw).some(k => !["protocol", "mode", "token_budget", "project_id", "bindings"].includes(k))) throw new Error(t("teamrun.invalidSelection"));
  const profile = catalog?.profiles.find(p => p.id === environment.profile && p.revision === environment.revision);
  if (environment.protocol !== catalog?.protocol || !profile?.available || profile.kind === "host") throw new Error(t("teamrun.isolationRequired"));
  if (raw["project_id"] !== undefined && !cap.projects.some(p => p.project_id === raw["project_id"])) throw new Error(t("teamrun.projectUnavailable"));
  const result: TeamExecution = { protocol: "imbra.team/1", mode: raw["mode"] as TeamMode, token_budget: raw["token_budget"],
    ...(raw["project_id"] === undefined ? {} : { project_id: String(raw["project_id"]) }) };
  if (raw["mode"] === "heterogeneous") {
    const choices = bindingChoices(cap.team_execution, models), bindings = raw["bindings"];
    if (!object(bindings) || Object.keys(bindings).some(k => !TEAM_ROLES.includes(k as TeamRole))) throw new Error(t("teamrun.chooseRoles"));
    const values: Partial<Record<TeamRole, RoleBinding>> = {};
    for (const role of TEAM_ROLES) {
      const b = bindings[role];
      if (!object(b) || Object.keys(b).some(k => !["provider", "model"].includes(k)) || !choices.some(c => c.provider === b["provider"] && c.model === b["model"])) throw new Error(t("teamrun.chooseRoles"));
      values[role] = { provider: String(b["provider"]), model: String(b["model"]) };
    }
    if (new Set(Object.values(values).map(b => JSON.stringify(b))).size < 2) throw new Error(t("teamrun.twoModels"));
    result.bindings = values;
  } else if (raw["bindings"] !== undefined) throw new Error(t("teamrun.invalidSelection"));
  return result;
}

/** Do not silently discard an @recipient, comparison, image operation or routing instruction. */
export function validateTeamRouting(form: FormData, team: TeamExecution, managed: boolean): void {
  if (["persona", "agent_id", "model_targets", "model_operation"].some(k => form.has(k))) throw new Error(t("teamrun.incompatible"));
  if (team.project_id && form.has("attachments")) throw new Error(t("teamrun.projectAttachments"));
  if (form.has("route")) throw new Error(t("teamrun.primaryRequired"));
  if (team.mode === "heterogeneous" && managed) throw new Error(t("teamrun.configuredPrimary"));
}
