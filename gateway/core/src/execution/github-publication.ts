import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GitHubClient, githubBranch, githubRepository, type GitHubPullRequest, type GitHubRepository } from "./github.js";
import { GitProject } from "./git-project.js";
import { safeWorkspacePath } from "./workspace.js";

export interface PublicationReview {
  schema: "imbra.github-publication/1";
  id: string; repository: string; branch: string; base: string; head: string; expectedBase: string; expectedBranch: string | null;
  title: string; body: string; paths: string[]; patch: string; createdAt: string;
  state: "prepared" | "publishing" | "uncertain" | "published";
  pullRequest?: GitHubPullRequest;
}

export class GitHubPublication {
  constructor(private readonly project: GitProject, private readonly connection: GitHubRepository, private readonly github: GitHubClient) {}
  private get directory(): string { return join(this.project.directory, "publications"); }
  private path(id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid publication review identity.");
    return join(this.directory, `${id}.json`);
  }
  private async save(record: PublicationReview): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const path = this.path(record.id), temp = `${path}.${randomUUID()}.tmp`;
    try { await writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: "wx" }); await rename(temp, path); }
    finally { await rm(temp, { force: true }); }
  }
  async read(id: string): Promise<PublicationReview> {
    const record = JSON.parse(await readFile(this.path(id), "utf8")) as PublicationReview;
    if (record.schema !== "imbra.github-publication/1" || record.id !== id || record.repository !== this.connection.repository ||
        ![record.head, record.expectedBase].every(s => /^[a-f0-9]{40}$/.test(s)) || (record.expectedBranch !== null && !/^[a-f0-9]{40}$/.test(record.expectedBranch)) ||
        !["prepared", "publishing", "uncertain", "published"].includes(record.state) || !Array.isArray(record.paths) || typeof record.patch !== "string" || record.patch.length > 200000 ||
        typeof record.title !== "string" || !record.title.trim() || record.title.length > 200 || typeof record.body !== "string" || record.body.length > 20000 || !Number.isFinite(Date.parse(record.createdAt))) throw new Error("Invalid publication review record.");
    githubRepository(record.repository); githubBranch(record.branch); githubBranch(record.base);
    if (record.branch === record.base || record.base !== this.connection.defaultBranch) throw new Error("Publication must target a feature branch, never the default branch.");
    if (record.paths.some(p => typeof p !== "string" || !safeWorkspacePath(p))) throw new Error("Invalid publication paths.");
    if (record.state === "published" && (!record.pullRequest || !Number.isSafeInteger(record.pullRequest.number) || record.pullRequest.number <= 0 || record.pullRequest.head !== record.head || record.pullRequest.base !== record.base || record.pullRequest.url !== `https://github.com/${record.repository}/pull/${record.pullRequest.number}` || typeof record.pullRequest.draft !== "boolean")) throw new Error("Invalid published pull-request receipt.");
    return record;
  }
  async list(): Promise<PublicationReview[]> {
    const files = await readdir(this.directory).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return []; throw e; });
    return Promise.all(files.filter(f => /^[a-f0-9-]{36}\.json$/.test(f)).map(f => this.read(f.slice(0, -5))));
  }
  async prepare(input: { branch: string; title: string; body: string }): Promise<PublicationReview> {
    const branch = githubBranch(input.branch);
    if (branch === this.connection.defaultBranch) throw new Error("Choose a feature branch; the default branch cannot be published directly.");
    if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 200 || typeof input.body !== "string" || input.body.length > 20000) throw new Error("Provide a title up to 200 characters and a body up to 20000 characters.");
    const release = await this.project.acquire();
    try {
      const remote = await this.github.inspect(this.connection.repository);
      if (remote.archived || !remote.canPush) throw new Error("This GitHub repository is not writable.");
      if (remote.commit !== this.connection.commit || remote.defaultBranch !== this.connection.defaultBranch) throw new Error("The remote base changed; reconcile or reimport before publication.");
      const comparison = await this.project.diffFrom(this.connection.commit);
      if (!comparison.paths.length) throw new Error("There are no accepted local changes to publish.");
      if (comparison.truncated) throw new Error("This diff exceeds the review limit; split the change before publication.");
      const records = await this.list();
      if (records.length >= 100) throw new Error("Publication history limit reached; existing receipts are preserved.");
      const expectedBranch = await this.github.branch(remote.repository, branch);
      if (expectedBranch && !records.some(r => r.branch === branch && r.head === expectedBranch && r.state === "published")) throw new Error("That branch is not a recorded publication from this project, or it moved remotely. Choose a new branch or reconcile it.");
      const record: PublicationReview = { schema: "imbra.github-publication/1", id: randomUUID(), repository: remote.repository, branch, base: remote.defaultBranch,
        head: comparison.head, expectedBase: remote.commit, expectedBranch, title: input.title.trim(), body: input.body, paths: comparison.paths, patch: comparison.patch, createdAt: new Date().toISOString(), state: "prepared" };
      await this.save(record); return record;
    } finally { await release(); }
  }
  async publish(id: string): Promise<PublicationReview> {
    const release = await this.project.acquire();
    let record: PublicationReview | undefined;
    try {
      record = await this.read(id);
      if (record.state === "published") return record;

      if (record.state !== "prepared" && await this.github.branch(record.repository, record.branch) === record.head) {
        const existing = await this.github.existingPullRequest(record.repository, record.branch, record.base, record.head);
        if (existing) { record.pullRequest = existing; record.state = "published"; await this.save(record); return record; }
      }

      if (record.state === "prepared" && Date.now() - Date.parse(record.createdAt) > 24 * 60 * 60 * 1000) throw new Error("Publication review expired; review the current diff again.");
      if (await this.project.revision() !== record.head) throw new Error("Local project changed after review; prepare a new review.");
      const remote = await this.github.inspect(record.repository);
      if (remote.archived || !remote.canPush || remote.commit !== record.expectedBase || remote.defaultBranch !== record.base) throw new Error("GitHub access or base changed after review; reconcile before publication.");
      const branch = await this.github.branch(record.repository, record.branch);
      const alreadyPushed = record.state !== "prepared" && branch === record.head;
      if (!alreadyPushed && branch !== record.expectedBranch) throw new Error("The feature branch changed after review; no history was replaced.");
      record.state = "publishing"; await this.save(record);
      if (!alreadyPushed) await this.project.pushGitHub(record.repository, record.branch, record.head, record.expectedBranch);
      if (await this.github.branch(record.repository, record.branch) !== record.head) throw new Error("Published branch verification failed; reconcile the remote outcome.");
      record.pullRequest = await this.github.draftPullRequest(record.repository, record.branch, record.base, record.head, record.title, record.body);
      record.state = "published"; await this.save(record); return record;
    } catch (error) {
      if (record?.state === "publishing") { record.state = "uncertain"; await this.save(record); }
      throw error;
    } finally { await release(); }
  }
}
