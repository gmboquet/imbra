import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import type { Launch } from "./executor.js";

export class WorkerConnection {
  private child?: ChildProcessWithoutNullStreams;
  private pending?: { resolve(value: string): void; reject(error: Error): void };
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private failure?: Error;
  constructor(private readonly launch: Launch) {}
  private start(): void {
    if (this.child) return;
    if (this.stopped) throw new Error("Workspace worker is closed.");
    this.failure = undefined;
    const child = spawn(this.launch.command, this.launch.args, { cwd: tmpdir(),
      env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin", LANG: "en_US.UTF-8" },
      stdio: ["pipe", "pipe", "pipe"], detached: true });
    this.child = child;
    let size = 0, stderr = "";
    const lines = createInterface({ input: child.stdout });
    child.stdout.on("data", (data: Buffer) => { size += data.length; if (size > 24 * 1024 * 1024) this.fail(new Error("Executor response exceeds 24 MiB.")); });
    lines.on("line", line => { size = 0; if (this.failure) return; const pending = this.pending; this.pending = undefined; pending?.resolve(line); });
    child.stderr.on("data", (data: Buffer) => { stderr = (stderr + data.toString()).slice(-2000); });
    child.stdin.on("error", () => undefined);
    child.on("error", error => this.fail(error));
    child.on("close", code => {
      lines.close();
      if (this.child === child) { this.child = undefined; const pending = this.pending; this.pending = undefined; pending?.reject(this.failure ?? new Error(`Isolated worker stopped (${code}): ${stderr}`)); }
    });
  }
  private fail(error: Error): void {
    this.failure ??= error;
    const child = this.child;
    if (child?.pid) {
      try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill("SIGTERM"); }

      const timer = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); } }, 3000);
      child.once("close", () => clearTimeout(timer)); timer.unref();
    }
  }
  call(payload: unknown, timeout: number, signal?: AbortSignal): Promise<string> {
    const operation = this.queue.then(async () => {
      if (signal?.aborted) throw new Error("Execution cancelled.");
      this.start();
      return new Promise<string>((resolve, reject) => {
        const abort = () => this.fail(new Error("Execution cancelled."));
        const timer = setTimeout(() => this.fail(new Error("Execution timed out.")), timeout);
        const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
        this.pending = { resolve: value => { cleanup(); resolve(value); }, reject: error => { cleanup(); reject(error); } };
        signal?.addEventListener("abort", abort, { once: true });
        this.child!.stdin.write(JSON.stringify(payload) + "\n");
      });
    });
    this.queue = operation.catch(() => undefined);
    return operation;
  }
  async close(): Promise<void> {
    this.stopped = true;
    const child = this.child;
    if (!child) return;
    await new Promise<void>(resolve => { child.once("close", () => resolve()); this.fail(new Error("Workspace closed.")); });
  }
}
