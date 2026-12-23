import { createHash } from "node:crypto";

export interface WorkspaceFile { path: string; hash: string; mode: number }
export interface WorkspaceChange { path: string; base64: string | null; mode: number }
export interface WorkspaceSnapshot { manifest: WorkspaceFile[]; changes: WorkspaceChange[] }
export interface ExecutionSeed {
  initial: WorkspaceFile[];
  snapshot: WorkspaceSnapshot;
  inputs: Array<{ name: string; base64: string }>;
  repository?: { commit: string; ref: string; base64: string };
}
export const identity = (file?: WorkspaceFile): string => file ? `${file.hash}:${file.mode}` : "absent";
export function safeWorkspacePath(path: unknown): path is string {
  return typeof path === "string" && path.length <= 500 && !path.includes("\\") && !path.includes("\0") &&
    path.split("/").every(p => p !== "" && p !== "." && p !== ".." && p !== ".git") &&
    ![".git", "inputs", ".imbra-control"].includes(path.split("/")[0]!);
}
export function validateSnapshot(raw: unknown): WorkspaceSnapshot {
  if (!raw || typeof raw !== "object") throw new Error("Invalid workspace snapshot.");
  const s = raw as WorkspaceSnapshot;
  if (!Array.isArray(s.manifest) || !Array.isArray(s.changes) || s.manifest.length > 20000 || s.changes.length > 2000) throw new Error("Workspace snapshot limit exceeded.");
  const seen = new Map<string, WorkspaceFile>();
  for (const f of s.manifest) {
    if (!safeWorkspacePath(f.path) || seen.has(f.path) || !/^[a-f0-9]{64}$/.test(f.hash) || ![420, 493].includes(f.mode)) throw new Error("Invalid workspace manifest.");
    seen.set(f.path, f);
  }
  let total = 0; const paths = new Set<string>();
  for (const c of s.changes) {
    if (!safeWorkspacePath(c.path) || paths.has(c.path) || ![420, 493].includes(c.mode)) throw new Error("Invalid workspace change.");
    paths.add(c.path);
    if (c.base64 === null) { if (seen.has(c.path)) throw new Error("Deleted file is present in manifest."); continue; }
    if (typeof c.base64 !== "string" || c.base64.length > 12 * 1024 * 1024) throw new Error("Workspace file exceeds 8 MiB.");
    const data = Buffer.from(c.base64, "base64"); total += data.length;
    if (data.toString("base64") !== c.base64 || data.length > 8 * 1024 * 1024 || total > 16 * 1024 * 1024 ||
        identity(seen.get(c.path)) !== `${createHash("sha256").update(data).digest("hex")}:${c.mode}`) throw new Error("Workspace change failed integrity check.");
  }
  return structuredClone(s);
}

export function mergeConflicts(base: WorkspaceFile[], current: WorkspaceFile[], delta: WorkspaceSnapshot): string[] {
  const b = new Map(base.map(f => [f.path, f])), c = new Map(current.map(f => [f.path, f])), d = new Map(delta.manifest.map(f => [f.path, f]));
  return delta.changes.filter(f => identity(c.get(f.path)) !== identity(b.get(f.path)) && identity(c.get(f.path)) !== identity(d.get(f.path))).map(f => f.path);
}

export function validateDelta(base: WorkspaceFile[], delta: WorkspaceSnapshot): void {
  const before = new Map(base.map(f => [f.path, f])), after = new Map(delta.manifest.map(f => [f.path, f]));
  const expected = new Set([...before.keys(), ...after.keys()].filter(p => identity(before.get(p)) !== identity(after.get(p))));
  if (expected.size !== delta.changes.length || delta.changes.some(c => !expected.has(c.path))) throw new Error("Workspace delta does not match its manifest.");
}

export function overlaySeed(seed: ExecutionSeed, delta: WorkspaceSnapshot): ExecutionSeed {
  validateSnapshot(delta);
  const initial = new Map(seed.initial.map(f => [f.path, f]));
  const manifest = new Map(seed.snapshot.manifest.map(f => [f.path, f]));
  const after = new Map(delta.manifest.map(f => [f.path, f]));
  const changes = new Map(seed.snapshot.changes.map(c => [c.path, c]));
  for (const change of delta.changes) {
    if (change.base64 === null) manifest.delete(change.path); else manifest.set(change.path, after.get(change.path)!);
    if (identity(initial.get(change.path)) === identity(manifest.get(change.path))) changes.delete(change.path);
    else changes.set(change.path, change);
  }
  const result = { ...structuredClone(seed), snapshot: { manifest: [...manifest.values()], changes: [...changes.values()] } };
  validateDelta(seed.initial, validateSnapshot(result.snapshot));
  return result;
}

export function snapshotSince(snapshot: WorkspaceSnapshot, since: WorkspaceFile[]): WorkspaceSnapshot {
  const prior = new Map(since.map(f => [f.path, f])), after = new Map(snapshot.manifest.map(f => [f.path, f]));
  const bytes = new Map(snapshot.changes.map(f => [f.path, f]));
  const changes = [...new Set([...prior.keys(), ...after.keys()])].filter(path => identity(prior.get(path)) !== identity(after.get(path))).map(path => {
    if (!after.has(path)) return { path, base64: null, mode: 420 };
    const change = bytes.get(path); if (!change || change.base64 === null) throw new Error("Snapshot lacks bytes needed for rollback."); return change;
  });
  const delta = validateSnapshot({ manifest: snapshot.manifest, changes }); validateDelta(since, delta); return delta;
}
