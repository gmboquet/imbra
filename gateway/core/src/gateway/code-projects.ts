import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentConfig } from "../config.js";
import { GitProject } from "../execution/git-project.js";
import { readCoordination } from "../execution/coordination-state.js";
import { GitHubClient, githubRepository, type GitHubRepository } from "../execution/github.js";
import { GitHubPublication } from "../execution/github-publication.js";

export const publicTeamProvider = (id: string): string => "configured-" + createHash("sha256").update(id).digest("hex");

export interface CodeProjectRecord { project_id: string; title: string; created_at: string }
export interface TeamExecution {
  protocol: "imbra.team/1";
  mode: "single" | "same-model" | "heterogeneous";
  token_budget: number;
  project_id?: string;
  bindings?: Record<string, { provider: string; model: string }>;
}
export function readTeamExecution(raw: unknown, config: AgentConfig): TeamExecution | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid team execution settings.");
  const t = raw as Record<string, unknown>;
  if (Object.keys(t).some(k => !["protocol", "mode", "token_budget", "project_id", "bindings"].includes(k)) || t.protocol !== "imbra.team/1" || !["single", "same-model", "heterogeneous"].includes(String(t.mode))) throw new Error("Unsupported team execution settings.");
  if (!Number.isSafeInteger(t.token_budget) || Number(t.token_budget) < 1000 || Number(t.token_budget) > 2000000) throw new Error("Team token budget must be an integer from 1000 to 2000000.");
  if (t.project_id !== undefined && (typeof t.project_id !== "string" || !/^[a-f0-9-]{36}$/.test(t.project_id))) throw new Error("Choose an existing code project.");
  let bindings: TeamExecution["bindings"];
  if (t.bindings !== undefined) {
    if (t.mode !== "heterogeneous" || !t.bindings || typeof t.bindings !== "object" || Array.isArray(t.bindings)) throw new Error("Role bindings require heterogeneous mode.");
    bindings = {};
    for (const [role, value] of Object.entries(t.bindings)) {
      if (!["coder", "tester", "reviewer"].includes(role) || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid specialist binding.");
      const b = value as Record<string, unknown>;
      if (Object.keys(b).some(k => !["provider", "model"].includes(k)) || typeof b.provider !== "string" || !config.providers.some(p => p.id === b.provider || publicTeamProvider(p.id) === b.provider) || typeof b.model !== "string" || !b.model.trim() || b.model.length > 200) throw new Error("Choose a configured provider and model for each specialist.");
      if (config.providers.some(p => p.apiKey && String(b.model).includes(p.apiKey))) throw new Error("The model identity cannot be safely published.");
      bindings[role] = { provider: config.providers.find(p => p.id === b.provider || publicTeamProvider(p.id) === b.provider)!.id, model: b.model };
    }
  }
  if (t.mode === "heterogeneous" && !Object.keys(bindings ?? {}).length) throw new Error("Heterogeneous mode requires explicit specialist model bindings.");
  return { protocol: "imbra.team/1", mode: t.mode as TeamExecution["mode"], token_budget: Number(t.token_budget), ...(t.project_id ? { project_id: String(t.project_id) } : {}), ...(bindings ? { bindings } : {}) };
}

export class CodeProjects {
  constructor(private readonly root: string, private readonly github = new GitHubClient()) {}
  private directory(id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid code project identity.");
    return join(this.root, id);
  }
  async create(title: string): Promise<CodeProjectRecord> {
    if (typeof title !== "string" || !title.trim() || title.length > 200) throw new Error("Provide a project title of 1–200 characters.");
    await mkdir(this.root, { recursive: true });
    const record = { project_id: randomUUID(), title: title.trim(), created_at: new Date().toISOString() };
    const path = this.directory(record.project_id); await GitProject.create(path, record.title);
    await writeFile(join(path, "record.json"), JSON.stringify(record, null, 2), { flag: "wx", mode: 0o600 });
    return record;
  }
  async list(): Promise<CodeProjectRecord[]> {
    const dirs = await readdir(this.root, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return []; throw e; });
    const records = await Promise.all(dirs.filter(d => d.isDirectory() && /^[a-f0-9-]{36}$/.test(d.name)).map(d => this.record(d.name)));
    return records.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  async record(id: string): Promise<CodeProjectRecord> {
    const r = JSON.parse(await readFile(join(this.directory(id), "record.json"), "utf8")) as CodeProjectRecord;
    if (r.project_id !== id || typeof r.title !== "string" || typeof r.created_at !== "string") throw new Error("Code project metadata is invalid.");
    return r;
  }
  async open(id: string): Promise<GitProject> { await this.record(id); return GitProject.open(this.directory(id)); }
  async inspectGitHub(repository: string): Promise<GitHubRepository> { return this.github.inspect(repository); }
  async importGitHub(repository: string, expectedCommit: string): Promise<CodeProjectRecord> {
    githubRepository(repository);
    if (!/^[a-f0-9]{40}$/.test(expectedCommit)) throw new Error("Inspect the GitHub repository and supply its expected_commit first.");
    const remote = await this.github.inspect(repository);
    if (remote.commit !== expectedCommit) throw new Error("GitHub branch changed since inspection. Refresh its commit before importing.");
    await mkdir(this.root, { recursive: true });
    const record = { project_id: randomUUID(), title: remote.repository, created_at: new Date().toISOString() };
    const staging = join(this.root, `.import-${record.project_id}`);
    try {
      const project = await GitProject.create(staging, record.title);
      await project.importGitHub(remote);
      await writeFile(join(staging, "github.json"), JSON.stringify({ schema: "imbra.github-connection/1", ...remote, importedAt: record.created_at }, null, 2), { mode: 0o600, flag: "wx" });
      await writeFile(join(staging, "record.json"), JSON.stringify(record, null, 2), { mode: 0o600, flag: "wx" });
      await rename(staging, this.directory(record.project_id));
      return record;
    } catch (e) { await rm(staging, { recursive: true, force: true }); throw e; }
  }
  async githubConnection(id: string): Promise<(GitHubRepository & { schema: string; importedAt: string }) | null> {
    await this.record(id);
    const text = await readFile(join(this.directory(id), "github.json"), "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return ""; throw e; });
    if (!text) return null;
    const remote = JSON.parse(text);
    if (remote.schema !== "imbra.github-connection/1" || githubRepository(remote.repository) !== remote.repository || !/^[a-f0-9]{40}$/.test(remote.commit)) throw new Error("Invalid GitHub connection metadata.");
    return remote;
  }
  async githubStatus(id: string) {
    const connection = await this.githubConnection(id);
    if (!connection) throw new Error("This project has no GitHub connection.");
    const remote = await this.github.inspect(connection.repository), project = await this.open(id);
    const publications = await new GitHubPublication(project, connection, this.github).list();
    return { schema: "imbra.github-status/1", connection, remote, remoteChanged: remote.commit !== connection.commit,
      comparison: await project.diffFrom(connection.commit), publication: publications.some(p => p.state === "published") ? "published" : "local-only", publications };
  }
  private async publisher(id: string): Promise<GitHubPublication> {
    const connection = await this.githubConnection(id);
    if (!connection) throw new Error("This project has no GitHub connection.");
    return new GitHubPublication(await this.open(id), connection, this.github);
  }
  async prepareGitHubPublication(id: string, input: { branch: string; title: string; body: string }) { return (await this.publisher(id)).prepare(input); }
  async publishGitHubPublication(id: string, reviewId: string) { return (await this.publisher(id)).publish(reviewId); }
  async githubPublications(id: string) { return (await this.publisher(id)).list(); }
  async inspect(id: string) {
    const project = await this.record(id), git = await this.open(id);
    const text = await readFile(join(this.directory(id), "integrations.jsonl"), "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return ""; throw e; });
    const state = await readCoordination(git.directory);
    const runs = await readFile(join(git.directory, "coding-runs.jsonl"), "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return ""; throw e; });
    return { project, github: await this.githubConnection(id), history: await git.history(), integrations: text.trim() ? text.trim().split("\n").slice(-100).map(line => JSON.parse(line)) : [],
      coding_runs: runs.trim() ? runs.trim().split("\n").slice(-100).map(line => JSON.parse(line)) : [],
      coordination: state ? { schema: state.schema, updatedAt: state.updatedAt, tasks: state.tasks, outcomes: state.outcomes, candidates: state.candidates.map(c => ({ id: c.id, taskId: c.taskId, reason: c.reason, paths: c.delta.changes.map(f => f.path), git: c.git })) } : null };
  }
}
