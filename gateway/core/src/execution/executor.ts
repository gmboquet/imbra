import { spawn } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { builtinTools, ToolRegistry } from "../tools/index.js";
import { DRIVER } from "../tools/python.js";
import { mediaTypeOf } from "../tools/produced-files.js";
import type { Tool, ToolResult } from "../tools/types.js";
import { availability, EXECUTION_PROTOCOL, type ExecutionProfile, type ExecutionSelection } from "./profiles.js";
import { WORKER } from "./worker.js";
import { WorkerConnection } from "./worker-connection.js";
import type { GitProject } from "./git-project.js";
import { identity, mergeConflicts, validateDelta, validateSnapshot, type ExecutionSeed, type WorkspaceFile, type WorkspaceSnapshot } from "./workspace.js";

const quote = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;
const safeEnv = (): NodeJS.ProcessEnv => ({ PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin", LANG: "en_US.UTF-8" });
export type Launch = { command: string; args: string[]; workspace: string };

export function executionLaunch(p: ExecutionProfile, workspace: string, id: string, platform = process.platform): Launch {
  const python = p.python ?? (p.kind === "native" && !p.engine && platform === "darwin"
    ? ["/Library/Developer/CommandLineTools/usr/bin/python3", "/Applications/Xcode.app/Contents/Developer/usr/bin/python3"].find(existsSync) ?? "python3" : "python3");
  const code = [python, "-I", "-u", "-c", WORKER];
  if (p.engine === "bridge") return { command: p.runner![0]!, args: p.runner!.slice(1), workspace: "/workspace" };
  if (p.engine === "ssh") {
    const remoteRoot = `${p.remoteRoot!.replace(/\/$/, "")}/${id}`;
    const isolated = executionLaunch({ ...p, kind: "native", engine: undefined }, remoteRoot, id, "linux");
    const bootstrap = `import os,sys,json,subprocess,shutil\nr=sys.stdin.buffer.read()\np=${JSON.stringify(remoteRoot)}\nif json.loads(r).get('operation')=='dispose':\n shutil.rmtree(p,ignore_errors=True); print(json.dumps({'output':'disposed'}))\nelse:\n os.makedirs(p,mode=0o700,exist_ok=True)\n sys.exit(subprocess.run(${JSON.stringify([isolated.command, ...isolated.args])},input=r).returncode)`;
    return { command: "ssh", args: ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=10", "--", p.host!, ["/usr/bin/env", "-i", "PATH=/usr/bin:/bin", python, "-I", "-c", bootstrap].map(quote).join(" ")], workspace: "/workspace" };
  }
  if (p.kind === "container") {
    if (p.engine === "apptainer") return { command: "apptainer", args: ["exec", "--containall", "--cleanenv", "--no-home", "--no-mount", "hostfs,cwd", ...(!p.network ? ["--net", "--network", "none"] : []),
      "--bind", `${workspace}:/workspace:rw`, "--pwd", "/workspace", p.image!, ...code], workspace: "/workspace" };
    return { command: p.engine!, args: ["run", "--rm", "--name", id, ...(p.engine === "podman" ? ["--userns=keep-id"] : []), "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=128", "--memory", `${p.memoryMB ?? 512}m`, "--cpus", String(p.cpus ?? 1),
      "--network", p.network ? "bridge" : "none", "--user", `${userInfo().uid}:${userInfo().gid}`, "--tmpfs", "/tmp:rw,nosuid,nodev,size=64m", "--mount", `type=bind,src=${workspace},dst=/workspace`, "--workdir", "/workspace", "-i", p.image!, ...code], workspace: "/workspace" };
  }
  if (p.kind !== "native") throw new Error("No isolated executor for this profile.");
  if (platform === "darwin") {
    const policy = `(version 1) (deny default)
      (allow process-fork process-exec sysctl-read)
      (allow signal (target same-sandbox))
      (allow file-read-metadata)
      (allow file-read* (literal "/") (subpath "/System") (subpath "/usr/bin") (subpath "/usr/sbin")
        (subpath "/usr/lib") (subpath "/usr/libexec") (subpath "/usr/share") (subpath "/bin") (subpath "/sbin")
        (subpath "/Library/Developer/CommandLineTools") (subpath "/Library/Apple")
        (subpath "/Applications/Xcode.app/Contents/Developer/usr")
        (subpath "/Applications/Xcode.app/Contents/Developer/Library")
        (literal "/Applications/Xcode.app/Contents/Developer")
        (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/opt")
        (subpath "/opt/homebrew/lib/node_modules/npm")
        (literal "/opt/homebrew/etc/openssl@3/openssl.cnf")
        (literal "/private/etc/ssl/openssl.cnf")
        (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")
        (literal "/private/etc/apache2/mime.types") (literal "/etc/apache2/mime.types")
        (literal "/private/etc/mime.types") (literal "/etc/mime.types")
        (literal "/private/etc/localtime") (subpath ${JSON.stringify(workspace)}))
      (allow file-write* (subpath ${JSON.stringify(workspace)}) (literal "/dev/null"))
      ${p.network ? `(allow network*)
      (allow file-read* (literal "/private/etc/resolv.conf") (literal "/private/etc/hosts")
        (literal "/private/etc/services") (literal "/private/etc/protocols")
        (literal "/private/etc/ssl/cert.pem") (literal "/opt/homebrew/etc/openssl@3/cert.pem")
        (literal "/opt/homebrew/etc/ca-certificates/cert.pem"))
      (allow mach-lookup (global-name "com.apple.system.opendirectoryd") (global-name "com.apple.mDNSResponder"))` : ""}`;
    return { command: "/usr/bin/sandbox-exec", args: ["-p", policy, ...code], workspace };
  }
  if (platform !== "linux") throw new Error("Native isolation is unavailable on this host.");
  return { command: "bwrap", args: ["--unshare-all", "--die-with-parent", "--new-session", ...(p.network ? ["--share-net"] : []),
    "--ro-bind", "/usr", "/usr", "--ro-bind", "/bin", "/bin", "--ro-bind-try", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--bind", workspace, "/workspace", "--chdir", "/workspace", "--clearenv", "--setenv", "PATH", "/usr/bin:/bin", ...code], workspace: "/workspace" };
}

export function invoke(launch: Launch, payload: unknown, timeout: number, signal?: AbortSignal): Promise<string> {
  return new Promise((accept, reject) => {
    if (signal?.aborted) { reject(new Error("Execution cancelled.")); return; }
    const child = spawn(launch.command, launch.args, { cwd: tmpdir(), env: safeEnv(), stdio: ["pipe", "pipe", "pipe"], detached: true });
    const buffers: Buffer[] = []; let size = 0, stderr = "", failure: Error | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = (message: string): void => {
      failure ??= new Error(message);
      if (child.pid) {
        try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill("SIGTERM"); }
        killTimer ??= setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); } }, 300);
      }
    };
    const abort = (): void => stop("Execution cancelled.");
    const timer = setTimeout(() => stop("Execution timed out."), timeout);
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => { size += chunk.length; if (size > 24 * 1024 * 1024) stop("Executor output exceeded 24 MiB."); else buffers.push(chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-2000); });
    child.stdin.on("error", () => undefined);
    child.on("error", error => { failure = error; });
    child.on("close", code => {
      clearTimeout(timer); signal?.removeEventListener("abort", abort);
      if (killTimer) clearTimeout(killTimer);
      if (failure || code !== 0) reject(failure ?? new Error(`Executor failed (${code}): ${stderr}`));
      else accept(Buffer.concat(buffers).toString("utf8"));
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

export async function createExecutor(selection: ExecutionSelection, inputPaths: readonly string[] = [], seed?: ExecutionSeed, project?: GitProject, persistent = false) {
  const p = selection.profile, status = availability(p);
  if (!status.available || p.kind === "host") throw new Error(status.reason);
  const id = `imbra-${randomUUID()}`;
  const persistentPath = persistent && project ? join(project.directory, "workspace") : undefined;
  if (persistentPath && ["ssh", "bridge"].includes(p.engine ?? "")) throw new Error("This executor has no durable project workspace protocol. Choose native or a local container profile.");
  if (persistentPath) await mkdir(persistentPath, { recursive: true, mode: 0o700 });
  const workspace = await realpath(persistentPath ?? await mkdtemp(join(tmpdir(), `${id}-`)));
  const exported = await mkdtemp(join(tmpdir(), "imbra-exports-"));
  const inputs: Array<{ name: string; base64: string }> = structuredClone(seed?.inputs ?? []);
  if (seed && inputPaths.length) throw new Error("A child receives staged inputs only.");
  let total = 0;
  let launch: Launch | undefined;
  let connection: WorkerConnection | undefined;
  const remoteCleanup = async (): Promise<void> => {
    if (!launch) return;
    if (p.engine === "bridge" || p.engine === "ssh") await invoke(launch, { protocol: EXECUTION_PROTOCOL, session_id: id, operation: "dispose" }, 10000);
    if (p.engine === "docker" || p.engine === "podman") await invoke({ ...launch, args: ["rm", "-f", id] }, {}, 10000).catch(() => undefined);
  };
  try {
    for (const [index, source] of inputPaths.entries()) {
      if (index >= 32) throw new Error("An isolated question accepts at most 32 input files.");
      const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > 8 * 1024 * 1024 || total + stat.size > 32 * 1024 * 1024) throw new Error("Isolated inputs must be regular files, at most 8 MiB each and 32 MiB total.");
        const buffer = Buffer.alloc(stat.size + 1); const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        if (bytesRead > stat.size) throw new Error("Input changed while staging.");
        inputs.push({ name: `${index + 1}-${basename(source).replace(/[^A-Za-z0-9._-]/g, "_")}`, base64: buffer.subarray(0, bytesRead).toString("base64") }); total += bytesRead;
      } finally { await file.close(); }
    }
    launch = executionLaunch(p, workspace, id);
    if (!["ssh", "bridge"].includes(p.engine ?? "")) connection = new WorkerConnection(launch);
    const timeout = Math.min(300, p.timeoutSeconds ?? 30);
    const call = async (tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> => {
      const request = { protocol: EXECUTION_PROTOCOL, session_id: id, operation: "execute", worker: WORKER,
        workspace: launch!.workspace, tool, input, inputs, python_driver: DRIVER, timeout, job_timeout: Math.min(3600, p.jobTimeoutSeconds ?? 900),
        limits: { network: p.network === true, memoryMB: p.memoryMB ?? 512, cpus: p.cpus ?? 1 } };
      const result: unknown = JSON.parse(await (connection ? connection.call(request, (timeout + 15) * 1000, signal) : invoke(launch!, request, (timeout + 15) * 1000, signal)));
      if (!result || typeof result !== "object" || Array.isArray(result) || typeof (result as Record<string, unknown>).output !== "string") throw new Error("Invalid executor response.");
      return result as Record<string, unknown>;
    };
    const probe = await call("probe", {});
    if (probe.protocol !== EXECUTION_PROTOCOL || probe.isError) throw new Error("The selected executor failed its startup probe.");
    const snapshot = async (since?: WorkspaceFile[], signal?: AbortSignal): Promise<WorkspaceSnapshot> => {
      const response = await call("snapshot", since ? { since } : { manifestOnly: true }, signal);
      if (response.isError) throw new Error(String(response.output));
      const result = validateSnapshot(response);
      if (since) validateDelta(since, result);
      return result;
    };
    const supportsDelegation = probe.workspaceDeltas === 1;
    if (seed && !supportsDelegation) throw new Error("Executor does not support workspace delegation.");
    const initial = supportsDelegation ? (await snapshot()).manifest : [];
    const apply = async (expected: WorkspaceFile[], delta: WorkspaceSnapshot, signal?: AbortSignal): Promise<void> => {
      validateSnapshot(delta);
      const response = await call("apply", { expected, changes: delta.changes }, signal);
      if (response.isError) throw new Error(String(response.output));
    };
    const statePath = project ? join(project.directory, "workspace-state.json") : undefined;
    const priorState = persistentPath && statePath ? JSON.parse(await readFile(statePath, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return "null"; throw e; })) : null;
    if (priorState && priorState.profile !== selection.revision) throw new Error("Persistent workspace execution profile changed. Export or explicitly reset its environment before changing isolation.");

    if (persistentPath && statePath && !priorState) await writeFile(statePath, JSON.stringify({ schema: "imbra.workspace/1", profile: selection.revision, accepted: [] }), { flag: "wx", mode: 0o600 });
    if (seed && priorState) {

      const base = priorState.accepted as WorkspaceFile[];
      const current = new Map(seed.snapshot.manifest.map(f => [f.path, f]));
      const previous = new Map(base.map(f => [f.path, f]));
      const changes = seed.snapshot.changes.filter(c => identity(current.get(c.path)) !== identity(previous.get(c.path)));
      for (const f of base) if (!current.has(f.path)) changes.push({ path: f.path, mode: f.mode, base64: null });
      const delta = { manifest: seed.snapshot.manifest, changes };
      const conflicts = mergeConflicts(base, initial, delta);
      if (conflicts.length) throw new Error(`Persistent workspace conflicts with project changes: ${conflicts.join(", ")}. Existing work is retained.`);
      await apply(initial, delta);
      if (seed.repository) { const imported = await call("git_seed", { ...seed.repository, refresh: true }); if (imported.isError) throw new Error(String(imported.output)); }
    } else if (seed) {
      const parent = new Map(seed.initial.map(f => [f.path, f]));
      if (initial.length !== parent.size || initial.some(f => identity(f) !== identity(parent.get(f.path)))) throw new Error("Child workspace baseline differs from its parent's baseline.");
      validateDelta(initial, seed.snapshot);
      await apply(initial, seed.snapshot);
      if (seed.repository) { const imported = await call("git_seed", seed.repository); if (imported.isError) throw new Error(String(imported.output)); }
    }
    const saveAccepted = async (accepted: WorkspaceFile[]): Promise<void> => { if (persistentPath && statePath) await writeFile(statePath, JSON.stringify({ schema: "imbra.workspace/1", profile: selection.revision, accepted }), { mode: 0o600 }); };
    if (seed) await saveAccepted(seed.snapshot.manifest);
    const jobTools: Tool[] = connection && probe.terminalJobs === 1 ? [
      { name: "start_job", mutating: true, description: "Start a long-running shell command in the persistent workspace. Returns a job_id and incremental output; poll_job checks completion, send_job_input sends stdin, stop_job cancels it. Jobs survive tool calls but stop at session disposal. Use .venv for dependencies. This is a pipe session, not a PTY.", parameters: { type: "object", properties: { command: { type: "string" }, timeout_seconds: { type: "integer", minimum: 1, maximum: Math.min(3600, p.jobTimeoutSeconds ?? 900) } }, required: ["command"], additionalProperties: false }, run: async () => ({ output: "" }) },
      ...["poll_job", "send_job_input", "stop_job"].map(name => ({ name, mutating: name !== "poll_job", description: `${name} for a job started in this workspace. Cursor is a byte offset. Output loss is explicit. wait_ms is at most 10000. Inspect state and exit_code; running does not mean passed.`, parameters: { type: "object", properties: { job_id: { type: "string" }, cursor: { type: "integer", minimum: 0 }, wait_ms: { type: "integer", minimum: 0, maximum: 10000 }, ...(name === "send_job_input" ? { text: { type: "string" }, eof: { type: "boolean" } } : {}) }, required: ["job_id"], additionalProperties: false }, run: async () => ({ output: "" }) } as Tool)),
      { name: "list_jobs", description: "List current and retained job states. Jobs from a stopped session are interrupted, not running or successful.", parameters: { type: "object", properties: {}, additionalProperties: false }, run: async () => ({ output: "" }) },
    ] : [];
    const tools = new ToolRegistry([...builtinTools.filter(t => ["read", "write", "edit", "ls", "glob", "grep", "bash", "python"].includes(t.name)), ...jobTools].map(original => ({
      ...original,
      description: `${jobTools.includes(original) ? original.description : original.name} inside ${p.label}. Paths are relative to workspace root ${probe.workspace}. ${original.name === "read" ? "Reads up to 1000 lines by default (2000 maximum), bounded to 32,000 characters, with a continuation offset. For large files use grep to locate the target, then read with offset and limit. Repeating the same path returns the same page." : "Keep outputs focused; long results are explicitly shortened."} ${original.name === "bash" && jobTools.length ? "For installs, builds, servers or commands that need longer than the synchronous timeout, use start_job and poll_job." : ""}`,
      async run(input, ctx): Promise<ToolResult> {
        if (original.mutating || ["bash", "python"].includes(original.name)) {
          if (!await ctx.approve({ tool: original.name, summary: `${original.name} in ${p.label}`, effects: ["write"], detail: JSON.stringify(input).slice(0, 4000) })) return { output: "Declined.", isError: true };
        }
        try {
          const result = await call(original.name, input, ctx.signal);
          const files = []; let bytes = 0;
          if (Array.isArray(result.files)) for (const raw of result.files.slice(0, 12)) {
            if (!raw || typeof raw.name !== "string" || typeof raw.base64 !== "string" || raw.base64.length > 12 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw.base64)) throw new Error("Invalid exported file.");
            const data = Buffer.from(raw.base64, "base64"); bytes += data.length;
            if (data.length > 8 * 1024 * 1024 || bytes > 16 * 1024 * 1024) throw new Error("Export limit exceeded.");
            const label = basename(raw.name).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 180) || "output";
            const path = join(exported, `${randomUUID()}-${label}`);
            await writeFile(path, data, { flag: "wx", mode: 0o600 });
            files.push({ path, label, bytes: data.length, mediaType: mediaTypeOf(label) ?? "application/octet-stream" });
          }
          return { output: (result.job_id ? JSON.stringify(result) : String(result.output)).slice(0, 60000), isError: result.isError === true, ...(files.length ? { files } : {}) };
        } catch (error) { return { output: `Execution failed in ${p.label}: ${(error as Error).message}`, isError: true }; }
      },
    })));
    return { tools, workspace, persistent: !!persistentPath, saveAccepted, logicalWorkspace: typeof probe.workspace === "string" ? probe.workspace : launch.workspace, supportsDelegation, inputs: inputs.map(i => `inputs/${i.name}`), snapshot,
      async stopJobs(): Promise<void> {
        if (!connection || probe.terminalJobs !== 1) return;
        const result = await call("list_jobs", {});
        for (const job of JSON.parse(String(result.output))) if (job.state === "running") {
          const stopped = await call("stop_job", { job_id: job.job_id });
          if (stopped.isError) throw new Error(String(stopped.output));
        }
      },
      async refreshRepository(): Promise<void> {
        if (!project) return;
        const accepted = await project.snapshot();
        const result = await call("git_seed", { ...await project.seed(accepted.manifest), refresh: true });
        if (result.isError) throw new Error(String(result.output));
        await saveAccepted(accepted.manifest);
      },
      async forkSeed(signal?: AbortSignal): Promise<ExecutionSeed> {
        if (!supportsDelegation) throw new Error("Executor does not support workspace delegation.");
        const forkInitial = persistentPath ? [] : initial;
        const current = await snapshot(forkInitial, signal);
        return { initial: forkInitial, snapshot: current, inputs: structuredClone(inputs), ...(project ? { repository: await project.seed(current.manifest) } : seed?.repository ? { repository: seed.repository } : {}) };
      },
      async merge(base: WorkspaceFile[], delta: WorkspaceSnapshot, signal?: AbortSignal): Promise<NonNullable<ToolResult["files"]>> {
        const current = (await snapshot(undefined, signal)).manifest;
        validateDelta(base, validateSnapshot(delta));
        const conflicts = mergeConflicts(base, current, delta);
        if (conflicts.length) throw new Error(`Conflicting specialist changes: ${conflicts.join(", ")}`);
        await apply(current, delta, signal);
        const files: NonNullable<ToolResult["files"]> = [];
        for (const change of delta.changes.filter(c => c.path.startsWith("outputs/") && c.base64 !== null).slice(0, 12)) {
          const data = Buffer.from(change.base64!, "base64");
          const label = basename(change.path).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 180) || "output";
          const path = join(exported, `${randomUUID()}-${label}`);
          await writeFile(path, data, { flag: "wx", mode: 0o600 });
          files.push({ path, label, bytes: data.length, mediaType: mediaTypeOf(label) ?? "application/octet-stream" });
        }
        return files;
      },
      async dispose(): Promise<void> {

        try { await connection?.close(); await remoteCleanup(); }
        finally { if (!persistentPath) await rm(workspace, { recursive: true, force: true }); await rm(exported, { recursive: true, force: true }); }
      },
    };
  } catch (error) { await connection?.close(); await remoteCleanup().catch(() => undefined); if (!persistentPath) await rm(workspace, { recursive: true, force: true }); await rm(exported, { recursive: true, force: true }); throw error; }
}

export type Executor = Awaited<ReturnType<typeof createExecutor>>;
