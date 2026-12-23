import { spawn } from "node:child_process";

export function hostProcess(command: string, args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv; input?: Buffer | string; timeout: number; maxBytes?: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const grouped = process.platform !== "win32";
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, detached: grouped, stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = []; let size = 0, stderr = "", settled = false;
    const settle = (error?: Error, output?: Buffer) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (error) reject(error); else resolve(output!);
    };
    const stop = (message: string) => {
      try { if (grouped && child.pid) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch {   }
      child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
      settle(new Error(message));
    };
    const timer = setTimeout(() => stop("Host operation timed out."), options.timeout);
    child.on("error", e => settle(e));
    child.stdout.on("data", (b: Buffer) => { size += b.length; if (size > (options.maxBytes ?? 32 * 1024 * 1024)) stop("Host output exceeds the supported limit."); else chunks.push(b); });
    child.stderr.on("data", b => { stderr = (stderr + b.toString()).slice(-2000); });
    child.stdin.on("error", () => {});
    child.on("close", code => settle(code === 0 ? undefined : new Error(`Host operation failed: ${stderr}`), Buffer.concat(chunks)));
    child.stdin.end(options.input);
  });
}
