import { randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { safeWorkspacePath, validateDelta, validateSnapshot, type WorkspaceFile, type WorkspaceSnapshot } from "./workspace.js";
import type { GitIntegrationReceipt } from "./git-project.js";

export interface Task { id: string; model?: string; persona: string; task: string; needs: string[]; advice: string[]; recoverFrom: string[]; replaces: string[]; recoverPartial: boolean; contextFiles: string[]; produces: string[]; size?: "small" | "medium" | "large"; check?: string; checkRevision?: string; tokenBudget?: number }
export interface Evidence { fileCount: number; paths: string[]; truncated: boolean; artifacts: Array<{ path: string; state: "missing" | "created" | "modified" | "unchanged" }> }
export interface Outcome { id: string; ok: boolean; text: string; observed?: Evidence; changes?: string[]; candidateId?: string; recoveredBy?: string; advisory?: boolean; git?: GitIntegrationReceipt; check?: { command: string; passed: boolean; output?: string; revision?: { originalCommand: string; reason: string } }; status: "completed" | "partial" | "failed" | "skipped" | "recovered" | "interrupted" }
export interface Candidate { id: string; taskId: string; base: WorkspaceFile[]; delta: WorkspaceSnapshot; reason: string; git?: GitIntegrationReceipt }
export interface CoordinationState { schema: "imbra.coordination/1"; tasks: Task[]; outcomes: Outcome[]; candidates: Candidate[]; updatedAt: string }
const limit = 64 * 1024 * 1024;

export async function readCoordination(directory: string): Promise<CoordinationState | undefined> {
  const path = join(directory, "coordination.json");
  try {
    if ((await stat(path)).size > limit) throw new Error("Coordination state exceeds 64 MiB.");
    const state = JSON.parse(await readFile(path, "utf8")) as CoordinationState;
    if (state.schema !== "imbra.coordination/1" || !Array.isArray(state.tasks) || !Array.isArray(state.outcomes) || !Array.isArray(state.candidates) || state.tasks.length > 256 || state.outcomes.length > 256 || state.candidates.length > 32) throw new Error("Invalid coordination state.");
    const ids = new Set<string>();
    for (const t of state.tasks) {
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(t.id) || ids.has(t.id) || typeof t.task !== "string" || t.task.length > 20000 || typeof t.persona !== "string" || (t.model !== undefined && (typeof t.model !== "string" || !t.model || t.model.length > 1024))) throw new Error("Invalid persisted task.");
      if (typeof t.recoverPartial !== "boolean" || (t.size !== undefined && !["small", "medium", "large"].includes(t.size)) || (t.check !== undefined && (typeof t.check !== "string" || !t.check.trim() || t.check.length > 4000)) || (t.checkRevision !== undefined && (typeof t.checkRevision !== "string" || !t.checkRevision.trim() || t.checkRevision.length > 500 || !t.check))) throw new Error("Invalid persisted task policy.");
      ids.add(t.id);
      for (const k of ["needs", "advice", "recoverFrom", "replaces", "produces", "contextFiles"] as const) if (!Array.isArray(t[k]) || t[k].length > 32 || t[k].some(v => typeof v !== "string")) throw new Error("Invalid persisted task references.");
      if ([...t.produces, ...t.contextFiles].some(p => !safeWorkspacePath(p))) throw new Error("Invalid persisted task path.");
    }
    const seen = new Set<string>();
    for (const o of state.outcomes) {
      if (!ids.has(o.id) || seen.has(o.id) || typeof o.ok !== "boolean" || typeof o.text !== "string" || o.text.length > 5000 || !["completed", "partial", "failed", "skipped", "recovered", "interrupted"].includes(o.status)) throw new Error("Invalid persisted outcome.");
      seen.add(o.id);
      if (o.recoveredBy && !ids.has(o.recoveredBy)) throw new Error("Invalid replacement relationship.");
      if (o.check?.revision && (typeof o.check.revision.originalCommand !== "string" || !o.check.revision.originalCommand.trim() || typeof o.check.revision.reason !== "string" || !o.check.revision.reason.trim() || o.check.revision.reason.length > 500)) throw new Error("Invalid verifier revision receipt.");
    }
    const candidates = new Set<string>();
    for (const c of state.candidates) {
      if (!/^[a-f0-9-]{36}$/.test(c.id) || candidates.has(c.id) || !ids.has(c.taskId) || typeof c.reason !== "string") throw new Error("Invalid persisted candidate.");
      candidates.add(c.id); validateSnapshot({ manifest: c.base, changes: [] }); validateSnapshot(c.delta); validateDelta(c.base, c.delta);
    }
    return state;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

export async function writeCoordination(directory: string, state: CoordinationState): Promise<void> {
  const data = JSON.stringify(state);
  if (Buffer.byteLength(data) > limit || state.tasks.length > 256 || state.candidates.length > 32) throw new Error("Coordination retention limit reached; preserved prior ledger.");
  const path = join(directory, "coordination.json"), temp = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temp, data, { mode: 0o600, flag: "wx" }); await rename(temp, path); }
  finally { await rm(temp, { force: true }); }
}

export function evidence(base: WorkspaceFile[], current: WorkspaceFile[], paths: string[]): Evidence {
  const before = new Map(base.map(f => [f.path, f])), after = new Map(current.map(f => [f.path, f]));
  const ordered = [...new Set([...paths.filter(p => after.has(p)), ...current.map(f => f.path).sort()])];
  return { fileCount: current.length, paths: ordered.slice(0, 80), truncated: ordered.length > 80,
    artifacts: paths.map(path => ({ path, state: !after.has(path) ? "missing" : !before.has(path) ? "created" : before.get(path)!.hash === after.get(path)!.hash && before.get(path)!.mode === after.get(path)!.mode ? "unchanged" : "modified" })) };
}
