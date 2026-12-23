import { hostProcess } from "./host-process.js";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { mergeConflicts, safeWorkspacePath, validateDelta, validateSnapshot, type WorkspaceFile, type WorkspaceSnapshot } from "./workspace.js";
import { githubBranch, githubEnvironment, githubRepository, type GitHubRepository } from "./github.js";

const ZERO = "0".repeat(40);
const digest = (manifest: WorkspaceFile[]) => createHash("sha256").update(JSON.stringify([...manifest].sort((a, b) => a.path.localeCompare(b.path)))).digest("hex");
export interface GitIntegrationReceipt {
  taskId: string; base: string; candidate: string; branch: string; previous: string;
  status: "integrated" | "conflict" | "stale" | "held"; integrated?: string; paths: string[]; conflicts: string[];
}
export class GitIntegrationConflict extends Error {
  constructor(readonly receipt: GitIntegrationReceipt) { super(`Git integration ${receipt.status}: ${receipt.conflicts.join(", ") || "project head changed"}. Candidate retained on ${receipt.branch}.`); }
}

export class GitProject {
  private readonly revisions = new Map<string, string>();
  private pending: Promise<unknown> = Promise.resolve();
  private constructor(readonly directory: string, readonly title: string) {}
  get repository(): string { return join(this.directory, "repository.git"); }
  private env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return { PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", HOME: this.directory, LANG: "C.UTF-8", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Workspace Integration", GIT_AUTHOR_EMAIL: "workspace@localhost", GIT_COMMITTER_NAME: "Workspace Integration", GIT_COMMITTER_EMAIL: "workspace@localhost", ...extra };
  }
  private command(args: string[], input?: Buffer | string, extra: NodeJS.ProcessEnv = {}, timeout = 10000): Promise<Buffer> {
    return hostProcess("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", "-c", "core.attributesFile=/dev/null", ...args], { cwd: this.directory, env: this.env(extra), input, timeout });
  }

  private git(args: string[], input?: Buffer | string, env?: NodeJS.ProcessEnv): Promise<Buffer> { return this.command(["--git-dir", this.repository, ...args], input, env); }
  private async head(): Promise<string> { return (await this.git(["rev-parse", "refs/heads/main"])).toString().trim(); }
  async revision(): Promise<string> { return this.head(); }

  async pushGitHub(repository: string, branch: string, head: string, expected: string | null): Promise<void> {
    githubRepository(repository); githubBranch(branch);
    if (!/^[a-f0-9]{40}$/.test(head) || (expected !== null && !/^[a-f0-9]{40}$/.test(expected))) throw new Error("Invalid publication revision.");
    if (await this.head() !== head) throw new Error("Local project changed after review.");
    if (expected) try { await this.git(["merge-base", "--is-ancestor", expected, head]); }
    catch { throw new Error("Publication would replace remote history; reconcile the branch first."); }
    try {
      await this.command(["--git-dir", this.repository, "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "push", "--porcelain", "--no-verify", `--force-with-lease=refs/heads/${branch}:${expected ?? ""}`, `https://github.com/${repository}.git`, `${head}:refs/heads/${branch}`], undefined, githubEnvironment(), 30000);
    } catch { throw new Error("GitHub push failed or its response was lost. Reconcile this publication before retrying; the branch may already exist."); }
  }
  async diffFrom(commit: string): Promise<{ head: string; paths: string[]; patch: string; truncated: boolean }> {
    if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Invalid comparison commit.");
    const head = await this.head();
    const paths = (await this.git(["diff", "--name-only", "-z", commit, head, "--"])).toString().split("\0").filter(Boolean);
    const patch = (await this.git(["diff", "--no-ext-diff", "--no-textconv", "--binary", commit, head, "--"])).toString();
    return { head, paths, patch: patch.slice(0, 200000), truncated: patch.length > 200000 };
  }
  async acquire(): Promise<() => Promise<void>> {
    const path = join(this.directory, "active-run.json"), record = JSON.stringify({ id: randomUUID(), pid: process.pid, startedAt: new Date().toISOString() });
    const claim = () => writeFile(path, record, { flag: "wx", mode: 0o600 });
    try { await claim(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const lock = join(this.directory, "lease-recovery.lock");
      await writeFile(lock, "recovery", { flag: "wx", mode: 0o600 }).catch(() => { throw new Error("Project lease recovery is already in progress."); });
      try {
        const prior = await readFile(path, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return ""; throw e; });
        if (prior) {
          const owner = JSON.parse(prior);
          if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0 || typeof owner.id !== "string") throw new Error("Project lease has invalid owner metadata; inspect it before retrying.");
          let dead = false;
          try { process.kill(owner.pid, 0); } catch (e) { dead = (e as NodeJS.ErrnoException).code === "ESRCH"; }
          if (!dead) throw new Error("Project already has an active run lease; inspect its owner before retrying.");
          if (await readFile(path, "utf8") !== prior) throw new Error("Project lease owner changed during recovery.");
          await rm(path);
        }
        await claim();
      } finally { await rm(lock, { force: true }); }
    }
    return async () => { if (await readFile(path, "utf8").catch(() => "") === record) await rm(path); };
  }
  static async create(directory: string, title: string): Promise<GitProject> {
    if (!title.trim() || title.length > 200) throw new Error("Provide a project title of 1–200 characters.");
    directory = resolve(directory); await mkdir(directory); directory = await realpath(directory);
    const project = new GitProject(directory, title);
    await project.command(["init", "--bare", "--object-format=sha1", "--initial-branch=main", project.repository]);
    await mkdir(join(directory, "indexes"));
    const tree = (await project.git(["mktree"], "")).toString().trim();
    const commit = (await project.git(["commit-tree", tree], "Initialize project\n")).toString().trim();
    await project.git(["update-ref", "refs/heads/main", commit, ZERO]);
    await writeFile(join(directory, "project.json"), JSON.stringify({ schema: "imbra.git-project/1", title, id: randomUUID() }, null, 2), { mode: 0o600, flag: "wx" });
    project.revisions.set(digest([]), commit); return project;
  }
  static async open(directory: string): Promise<GitProject> {
    directory = await realpath(directory); const metadata = JSON.parse(await readFile(join(directory, "project.json"), "utf8"));
    if (metadata.schema !== "imbra.git-project/1" || typeof metadata.title !== "string") throw new Error("This is not an admitted Git project.");
    const project = new GitProject(directory, metadata.title); await project.snapshot(); return project;
  }

  async importLocal(repository: string, commit: string): Promise<void> {
    if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Local import needs a pinned commit.");
    repository = await realpath(repository);
    if ((await this.command(["-C", repository, "rev-parse", "--is-shallow-repository"])).toString().trim() === "true") throw new Error("Local import needs complete history for its bounded Git bundle; fetch the missing history before importing.");
    const previous = await this.head();
    if ((await this.snapshot()).manifest.length || (await this.git(["rev-list", "--count", previous])).toString().trim() !== "1") throw new Error("Local import requires a new empty project.");
    await this.command(["--git-dir", this.repository, "-c", "protocol.allow=never", "-c", "protocol.file.allow=always", "fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", repository, commit]);
    const snapshot = await this.snapshot(commit);
    await this.seed(snapshot.manifest);
    await this.git(["update-ref", "refs/heads/main", commit, previous]);
  }

  async importGitHub(remote: GitHubRepository): Promise<void> {
    const repository = githubRepository(remote.repository);
    if (!/^[a-f0-9]{40}$/.test(remote.commit) || remote.sizeKiB > 32768) throw new Error("GitHub import requires a repository of at most 32 MiB and a pinned commit.");
    const previous = await this.head();
    if ((await this.snapshot()).manifest.length || (await this.git(["rev-list", "--count", previous])).toString().trim() !== "1") throw new Error("GitHub import requires a new empty project.");
    try {
      await this.command(["--git-dir", this.repository, "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", `https://github.com/${repository}.git`, remote.commit], undefined, githubEnvironment(), 30000);
    } catch { throw new Error("GitHub fetch failed. Check repository access, size and connectivity."); }
    const snapshot = await this.snapshot(remote.commit);
    if (snapshot.changes.some(f => f.base64 && Buffer.from(f.base64, "base64").subarray(0, 100).toString().startsWith("version https://git-lfs.github.com/spec/v1"))) throw new Error("Git LFS objects require a separate import; pointer-only projects are not admitted.");
    await this.seed(snapshot.manifest);
    await this.git(["update-ref", "refs/heads/main", remote.commit, previous]);
  }
  async snapshot(revision?: string): Promise<WorkspaceSnapshot> {
    const commit = revision ?? await this.head(); if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Invalid Git revision.");
    const records = (await this.git(["ls-tree", "-r", "-z", commit])).toString().split("\0").filter(Boolean);
    const manifest: WorkspaceFile[] = [], changes: WorkspaceSnapshot["changes"] = []; let total = 0;
    const entries = records.map(record => {
      const match = /^(100644|100755) blob ([a-f0-9]{40})\t([\s\S]+)$/.exec(record);
      if (!match || !safeWorkspacePath(match[3])) throw new Error("Repository contains an unsupported path or file type.");
      return match;
    });
    if (entries.length > 2000) throw new Error("Project snapshot exceeds the bounded transfer limit.");

    const blobs = entries.length ? await this.git(["cat-file", "--batch"], entries.map(m => m[2]).join("\n") + "\n") : Buffer.alloc(0);
    let offset = 0;
    for (const match of entries) {
      const end = blobs.indexOf(10, offset), header = blobs.subarray(offset, end).toString();
      const fields = /^([a-f0-9]{40}) blob (\d+)$/.exec(header);
      if (end < offset || !fields || fields[1] !== match[2]) throw new Error("Invalid Git object response.");
      const size = Number(fields[2]); offset = end + 1;
      if (!Number.isSafeInteger(size) || offset + size >= blobs.length || blobs[offset + size] !== 10) throw new Error("Incomplete Git object response.");
      const data = blobs.subarray(offset, offset + size); offset += size + 1; total += data.length;
      if (data.length > 8 * 1024 * 1024 || total > 16 * 1024 * 1024 || manifest.length >= 2000) throw new Error("Project snapshot exceeds the bounded transfer limit.");
      const mode = match[1] === "100755" ? 493 : 420, path = match[3]!;
      manifest.push({ path, hash: createHash("sha256").update(data).digest("hex"), mode }); changes.push({ path, mode, base64: data.toString("base64") });
    }
    this.revisions.set(digest(manifest), commit); return validateSnapshot({ manifest, changes });
  }
  private async tree(base: string, delta: WorkspaceSnapshot): Promise<string> {
    const index = join(this.directory, "indexes", randomUUID()); const env = { GIT_INDEX_FILE: index };
    try {
      await this.git(["read-tree", base], undefined, env); const entries: string[] = [];
      for (const change of delta.changes) {
        if (change.base64 === null) entries.push(`0 ${ZERO}\t${change.path}\0`);
        else {
          const blob = (await this.git(["hash-object", "-w", "--stdin"], Buffer.from(change.base64, "base64"))).toString().trim();
          entries.push(`${change.mode === 493 ? "100755" : "100644"} ${blob}\t${change.path}\0`);
        }
      }
      await this.git(["update-index", "-z", "--index-info"], entries.join(""), env);
      return (await this.git(["write-tree"], undefined, env)).toString().trim();
    } finally { await rm(index, { force: true }); await rm(index + ".lock", { force: true }); }
  }
  integrate(base: WorkspaceFile[], delta: WorkspaceSnapshot, taskId: string, expectedCurrent?: WorkspaceFile[], signal?: AbortSignal): Promise<GitIntegrationReceipt> {
    const operation = this.pending.then(() => this.integrateOne(base, delta, taskId, false, expectedCurrent, signal));
    this.pending = operation.catch(() => undefined); return operation;
  }
  retain(base: WorkspaceFile[], delta: WorkspaceSnapshot, taskId: string): Promise<GitIntegrationReceipt> {
    const operation = this.pending.then(() => this.integrateOne(base, delta, taskId, true));
    this.pending = operation.catch(() => undefined); return operation;
  }
  private async integrateOne(base: WorkspaceFile[], delta: WorkspaceSnapshot, taskId: string, held: boolean, expectedCurrent?: WorkspaceFile[], signal?: AbortSignal): Promise<GitIntegrationReceipt> {
    if (signal?.aborted) throw new Error("Git integration cancelled.");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) throw new Error("Invalid Git task identity.");
    validateDelta(base, validateSnapshot(delta));
    const baseCommit = this.revisions.get(digest(base)); if (!baseCommit) throw new Error("The task baseline is not a known project revision.");
    const previous = await this.head(), current = await this.snapshot(previous);
    if (expectedCurrent && digest(expectedCurrent) !== digest(current.manifest)) throw new Error("Project revision changed outside this run; reload before integration.");
    const tree = await this.tree(baseCommit, delta);
    const candidate = (await this.git(["commit-tree", tree, "-p", baseCommit], `Task ${taskId}\n\nBase-manifest: ${digest(base)}\n`)).toString().trim();
    const branch = `refs/heads/tasks/${taskId}-${randomUUID()}`; await this.git(["update-ref", branch, candidate, ZERO]);
    const conflicts = mergeConflicts(base, current.manifest, delta);
    const receipt: GitIntegrationReceipt = { taskId, base: baseCommit, candidate, branch, previous, status: held ? "held" : conflicts.length ? "conflict" : "integrated", paths: delta.changes.map(c => c.path), conflicts };
    if (signal?.aborted) receipt.status = "held";
    if (receipt.status === "integrated") {
      const mergedTree = await this.tree(previous, delta);
      const integrated = previous === baseCommit ? candidate : (await this.git(["commit-tree", mergedTree, "-p", previous, "-p", candidate], `Integrate task ${taskId}\n`)).toString().trim();
      try { await this.git(["update-ref", "refs/heads/main", integrated, previous]); receipt.integrated = integrated; }
      catch { receipt.status = "stale"; }
    }
    try {
      if (receipt.integrated) await this.snapshot(receipt.integrated);
      await appendFile(join(this.directory, "integrations.jsonl"), JSON.stringify(receipt) + "\n", { mode: 0o600 });
    } catch (error) {

      if (receipt.integrated) await this.git(["update-ref", "refs/heads/main", previous, receipt.integrated]);
      throw error;
    }
    if (held) return receipt;
    if (receipt.status !== "integrated") throw new GitIntegrationConflict(receipt);
    return receipt;
  }
  async history(): Promise<string> { return (await this.git(["log", "--all", "--graph", "--format=%h %s", "-100"])).toString(); }
  async seed(manifest: WorkspaceFile[]): Promise<{ commit: string; ref: string; base64: string }> {
    const commit = this.revisions.get(digest(manifest)); if (!commit) throw new Error("Unknown Git snapshot for specialist fork.");
    const ref = `refs/heads/forks/${randomUUID()}`, path = join(this.directory, "indexes", `${randomUUID()}.bundle`);
    await this.git(["update-ref", ref, commit, ZERO]);
    try {
      await this.git(["bundle", "create", path, ref]); const data = await readFile(path);
      if (data.length > 8 * 1024 * 1024) throw new Error("Git history bundle exceeds 8 MiB.");
      return { commit, ref, base64: data.toString("base64") };
    } finally { await this.git(["update-ref", "-d", ref, commit]); await rm(path, { force: true }); }
  }
  async exportCheckout(destination: string): Promise<void> {
    destination = resolve(destination);

    await mkdir(destination);
    await this.command(["clone", "--no-hardlinks", "--no-checkout", this.repository, destination]);
    await this.command(["-C", destination, "config", "core.hooksPath", "/dev/null"]);
    await this.command(["-C", destination, "checkout", "main"]);
  }
}
