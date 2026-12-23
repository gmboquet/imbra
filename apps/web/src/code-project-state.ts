import { t } from "./i18n.js";

export interface GitHubRepository {
  repository: string; url: string; private: boolean; defaultBranch: string; commit: string;
  canPush: boolean; archived: boolean; sizeKiB: number;
}
export interface GitHubConnection extends GitHubRepository { schema: "imbra.github-connection/1"; importedAt: string }
export interface GitHubStatus {
  schema: "imbra.github-status/1"; connection: GitHubConnection; remote: GitHubRepository; remoteChanged: boolean;
  comparison: { head: string; paths: string[]; patch: string; truncated: boolean }; publication: "local-only" | "published"; publications?: unknown[];
}
export interface RecoveryTask {
  id: string; persona: string; task: string; needs: string[]; advice: string[]; recoverFrom: string[]; replaces: string[];
  recoverPartial: boolean; contextFiles: string[]; produces: string[]; size?: "small" | "medium" | "large"; check?: string; checkRevision?: string; tokenBudget?: number;
}
export interface RecoveryOutcome {
  id: string; ok: boolean; text: string; status: "completed" | "partial" | "failed" | "skipped" | "recovered" | "interrupted";
  observed?: { fileCount: number; paths: string[]; truncated: boolean; artifacts: { path: string; state: "missing" | "created" | "modified" | "unchanged" }[] };
  changes?: string[]; candidateId?: string; recoveredBy?: string; advisory?: boolean;
  check?: { command: string; passed: boolean; output?: string; revision?: { originalCommand: string; reason: string } };
  git?: RecoveryGit;
}
export interface RecoveryGit { taskId: string; base: string; candidate: string; branch: string; previous: string;
  status: "integrated" | "conflict" | "stale" | "held"; integrated?: string; paths: string[]; conflicts: string[] }
export interface RecoveryCandidate { id: string; taskId: string; reason: string; paths: string[]; git?: RecoveryGit }
export interface ProjectCoordination {
  schema: "imbra.coordination/1"; updatedAt: string; tasks: RecoveryTask[]; outcomes: RecoveryOutcome[]; candidates: RecoveryCandidate[];
}
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 4096): v is string => typeof v === "string" && v.length <= max;
const nonempty = (v: unknown, max = 4096): v is string => str(v, max) && v.length > 0;
const list = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length <= max && v.every(x => nonempty(x));
const integer = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const sha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);
const date = (v: unknown): v is string => nonempty(v, 100) && Number.isFinite(Date.parse(v));
const invalid = (): never => { throw new Error(t("teamrun.invalidProjectState")); };
function gitReceipt(v: unknown): RecoveryGit {
  if (!obj(v) || !["taskId", "base", "candidate", "branch", "previous"].every(k => str(v[k])) ||
      !["integrated", "conflict", "stale", "held"].includes(String(v["status"])) || !list(v["paths"], 10000) || !list(v["conflicts"], 10000) ||
      (v["integrated"] !== undefined && !nonempty(v["integrated"]))) return invalid();
  return { taskId: String(v["taskId"]), base: String(v["base"]), candidate: String(v["candidate"]), branch: String(v["branch"]), previous: String(v["previous"]),
    status: v["status"] as RecoveryGit["status"], paths: v["paths"], conflicts: v["conflicts"], ...(v["integrated"] === undefined ? {} : { integrated: String(v["integrated"]) }) };
}

/** No credentials, arbitrary hosts or URL parameters reach the host's authenticated client. */
export function githubRepositoryInput(raw: string): string {
  const repository = raw.trim().replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "").replace(/\.git$/, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(repository) || [".", ".."].includes(repository.split("/")[1]!)) throw new Error(t("teamrun.githubInputInvalid"));
  return repository;
}
function repository(v: unknown): GitHubRepository {
  if (!obj(v) || !nonempty(v["repository"], 140) || githubRepositoryInput(v["repository"]) !== v["repository"] ||
      v["url"] !== `https://github.com/${v["repository"]}` || !nonempty(v["defaultBranch"], 1024) || !sha(v["commit"]) ||
      !["private", "canPush", "archived"].every(k => typeof v[k] === "boolean") || !integer(v["sizeKiB"])) return invalid();
  return { repository: v["repository"], url: String(v["url"]), defaultBranch: v["defaultBranch"], commit: v["commit"],
    private: v["private"] as boolean, canPush: v["canPush"] as boolean, archived: v["archived"] as boolean, sizeKiB: v["sizeKiB"] };
}
export function readGitHubInspection(v: unknown): GitHubRepository {
  if (!obj(v) || v["schema_version"] !== "imbra.code-projects/1") return invalid();
  return repository(v["github"]);
}
export function readGitHubConnection(v: unknown): GitHubConnection {
  if (!obj(v) || v["schema"] !== "imbra.github-connection/1" || !date(v["importedAt"])) return invalid();
  return { ...repository(v), schema: "imbra.github-connection/1", importedAt: v["importedAt"] };
}
export function readGitHubStatus(v: unknown, expected: GitHubConnection): GitHubStatus {
  if (!obj(v) || v["schema_version"] !== "imbra.code-projects/1" || v["schema"] !== "imbra.github-status/1" || !["local-only", "published"].includes(String(v["publication"]))) return invalid();
  if ((v["publications"] !== undefined || v["publication"] === "published") && (!Array.isArray(v["publications"]) || v["publications"].length > 100)) return invalid();
  const connection = readGitHubConnection(v["connection"]), remote = repository(v["remote"]), comparison = v["comparison"];
  if (connection.repository !== expected.repository || connection.commit !== expected.commit || connection.importedAt !== expected.importedAt ||
      remote.repository !== connection.repository || typeof v["remoteChanged"] !== "boolean" || v["remoteChanged"] !== (remote.commit !== connection.commit) ||
      !obj(comparison) || !sha(comparison["head"]) || !list(comparison["paths"], 10000) || !str(comparison["patch"], 200000) || typeof comparison["truncated"] !== "boolean") return invalid();
  return { schema: "imbra.github-status/1", connection, remote, remoteChanged: v["remoteChanged"], publication: v["publication"] as "local-only" | "published", ...(v["publications"] === undefined ? {} : { publications: v["publications"] as unknown[] }),
    comparison: { head: comparison["head"], paths: comparison["paths"], patch: comparison["patch"], truncated: comparison["truncated"] } };
}
export function readProjectCoordination(v: unknown): ProjectCoordination {
  if (!obj(v) || v["schema"] !== "imbra.coordination/1" || !date(v["updatedAt"]) ||
      !Array.isArray(v["tasks"]) || v["tasks"].length > 256 || !Array.isArray(v["outcomes"]) || v["outcomes"].length > 256 ||
      !Array.isArray(v["candidates"]) || v["candidates"].length > 32) return invalid();
  const tasks: RecoveryTask[] = v["tasks"].map(raw => {
    if (!obj(raw) || !nonempty(raw["id"], 64) || !/^[a-zA-Z0-9_-]+$/.test(raw["id"]) || !str(raw["task"], 20000) || !nonempty(raw["persona"], 200) ||
        !["needs", "advice", "recoverFrom", "replaces", "contextFiles", "produces"].every(k => list(raw[k], 32)) || typeof raw["recoverPartial"] !== "boolean" ||
        (raw["size"] !== undefined && !["small", "medium", "large"].includes(String(raw["size"]))) ||
        (raw["check"] !== undefined && !nonempty(raw["check"], 4000)) ||
        (raw["checkRevision"] !== undefined && (!nonempty(raw["checkRevision"], 500) || !raw["check"])) || (raw["tokenBudget"] !== undefined && (!integer(raw["tokenBudget"]) || raw["tokenBudget"] <= 0))) return invalid();
    return { id: raw["id"], persona: raw["persona"], task: raw["task"], needs: raw["needs"] as string[], advice: raw["advice"] as string[],
      recoverFrom: raw["recoverFrom"] as string[], replaces: raw["replaces"] as string[], contextFiles: raw["contextFiles"] as string[], produces: raw["produces"] as string[],
      recoverPartial: raw["recoverPartial"], ...(raw["size"] === undefined ? {} : { size: raw["size"] as "small" | "medium" | "large" }),
      ...(raw["check"] === undefined ? {} : { check: raw["check"] as string }),
      ...(raw["checkRevision"] === undefined ? {} : { checkRevision: raw["checkRevision"] as string }), ...(raw["tokenBudget"] === undefined ? {} : { tokenBudget: raw["tokenBudget"] as number }) };
  });
  const ids = new Set(tasks.map(task => task.id));
  if (ids.size !== tasks.length) return invalid();
  const outcomes: RecoveryOutcome[] = v["outcomes"].map(raw => {
    if (!obj(raw) || !nonempty(raw["id"], 64) || !ids.has(raw["id"]) || typeof raw["ok"] !== "boolean" || !str(raw["text"], 5000) ||
        !["completed", "partial", "failed", "skipped", "recovered", "interrupted"].includes(String(raw["status"])) ||
        (raw["changes"] !== undefined && !list(raw["changes"], 10000)) || (raw["candidateId"] !== undefined && !nonempty(raw["candidateId"], 100)) ||
        (raw["recoveredBy"] !== undefined && (!nonempty(raw["recoveredBy"], 64) || !ids.has(raw["recoveredBy"]))) ||
        (raw["advisory"] !== undefined && typeof raw["advisory"] !== "boolean")) return invalid();
    const o: RecoveryOutcome = { id: raw["id"], ok: raw["ok"], text: raw["text"], status: raw["status"] as RecoveryOutcome["status"] };
    if (raw["check"] !== undefined) {
      const check = raw["check"];
      if (!obj(check) || !nonempty(check["command"], 20000) || typeof check["passed"] !== "boolean" ||
          (check["output"] !== undefined && !str(check["output"], 20000))) return invalid();
      o.check = { command: check["command"], passed: check["passed"], ...(check["output"] === undefined ? {} : { output: check["output"] }) };
      if (check["revision"] !== undefined) {
        const revision = check["revision"];
        if (!obj(revision) || !nonempty(revision["originalCommand"], 20000) || !revision["originalCommand"].trim() ||
            !nonempty(revision["reason"], 500) || !revision["reason"].trim()) return invalid();
        o.check.revision = { originalCommand: revision["originalCommand"], reason: revision["reason"] };
      }
    }
    if (raw["observed"] !== undefined) {
      const observed = raw["observed"];
      if (!obj(observed) || !integer(observed["fileCount"]) || !list(observed["paths"], 80) || typeof observed["truncated"] !== "boolean" ||
          !Array.isArray(observed["artifacts"]) || observed["artifacts"].length > 32) return invalid();
      const artifacts = observed["artifacts"].map(a => {
        if (!obj(a) || !nonempty(a["path"]) || !["missing", "created", "modified", "unchanged"].includes(String(a["state"]))) return invalid();
        return { path: a["path"], state: a["state"] as "missing" | "created" | "modified" | "unchanged" };
      });
      o.observed = { fileCount: observed["fileCount"], paths: observed["paths"], truncated: observed["truncated"], artifacts };
    }
    if (raw["changes"] !== undefined) o.changes = raw["changes"] as string[];
    if (raw["candidateId"] !== undefined) o.candidateId = raw["candidateId"] as string;
    if (raw["recoveredBy"] !== undefined) o.recoveredBy = raw["recoveredBy"] as string;
    if (raw["advisory"] !== undefined) o.advisory = raw["advisory"] as boolean;
    if (raw["git"] !== undefined) o.git = gitReceipt(raw["git"]);
    return o;
  });
  if (new Set(outcomes.map(o => o.id)).size !== outcomes.length) return invalid();
  const candidates = v["candidates"].map(raw => {
    if (!obj(raw) || !nonempty(raw["id"], 100) || !nonempty(raw["taskId"], 64) || !ids.has(raw["taskId"]) || !str(raw["reason"], 20000) || !list(raw["paths"], 10000)) return invalid();
    return { id: raw["id"], taskId: raw["taskId"], reason: raw["reason"], paths: raw["paths"], ...(raw["git"] === undefined ? {} : { git: gitReceipt(raw["git"]) }) };
  });
  if (new Set(candidates.map(c => c.id)).size !== candidates.length) return invalid();
  return { schema: "imbra.coordination/1", updatedAt: v["updatedAt"], tasks, outcomes, candidates };
}

/** Recovery never rewrites the original attempt's failure into a passing check. */
export function recoveryGroup(outcome: RecoveryOutcome | undefined, outcomes: readonly RecoveryOutcome[]): "unresolved" | "recovered" | "completed" {
  if (outcome?.status === "recovered" && !outcome.ok && outcome.recoveredBy && outcomes.some(o => o.id === outcome.recoveredBy && o.status === "completed" && o.ok && o.check?.passed)) return "recovered";
  if (outcome?.status === "completed" && outcome.ok && outcome.check?.passed !== false) return "completed";
  return "unresolved";
}
