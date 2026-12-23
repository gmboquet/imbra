import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";

export interface McpServerSpec {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;

  timeoutMs?: number;

  maxCalls?: number;

  maxFailures?: number;

  stopOnCancel?: boolean;
}

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

const MAX_BUFFER = 32 * 1024 * 1024;

export class McpClient {
  private proc?: ChildProcessWithoutNullStreams;
  private buffer = "";
  private nextId = 1;
  private dead = false;
  private readonly pending = new Map<number, Pending>();

  constructor(
    readonly name: string,
    private readonly spec: McpServerSpec,
  ) {}

  async connect(timeoutMs = 15_000): Promise<void> {
    this.proc = spawn(this.spec.command, this.spec.args ?? [], {
      env: { ...process.env, ...this.spec.env },
      ...(this.spec.cwd ? { cwd: this.spec.cwd } : {}),
      stdio: ["pipe", "pipe", "pipe"],
      detached: this.spec.stopOnCancel === true && process.platform !== "win32",
    });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (d: string) => this.onData(d));
    this.proc.on("error", (err) => this.markDead(err instanceof Error ? err : new Error(String(err))));
    this.proc.on("exit", () => this.markDead(new Error(`MCP server "${this.name}" exited`)));

    try {
      await this.request(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "imbra-gateway", version: "0.0.1" },
        },
        timeoutMs,
      );
    } catch (e) {
      this.close();
      throw e;
    }
    this.notify("notifications/initialized", {});
  }

  private markDead(err: Error): void {
    if (this.dead) return;
    this.dead = true;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    try {
      if (this.spec.stopOnCancel && this.proc?.pid && process.platform !== "win32") {
        process.kill(-this.proc.pid, "SIGKILL");
      } else {
        this.proc?.kill();
      }
    } catch {

    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_BUFFER && !this.buffer.includes("\n")) {
      this.markDead(new Error(`MCP server "${this.name}" sent an oversized line`));
      return;
    }
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message ?? "MCP error"));
        else p.resolve(msg.result);
      }
    }
  }

  private send(payload: Record<string, unknown>): void {
    if (this.dead) throw new Error(`MCP server "${this.name}" is not available`);
    if (!this.proc) throw new Error("MCP client not connected");
    this.proc.stdin.write(JSON.stringify(payload) + "\n");
  }

  private request(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    if (this.dead) return Promise.reject(new Error(`MCP server "${this.name}" is not available`));
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request "${method}" timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  private notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  async listTools(): Promise<McpToolDef[]> {
    const result = (await this.request("tools/list", {})) as { tools?: McpToolDef[] };
    return result.tools ?? [];
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<{ text: string; isError: boolean }> {
    const result = (await this.request("tools/call", { name, arguments: args }, timeoutMs ?? 30_000)) as {
      content?: Array<{ type: string; text?: string }>;
      isError?: boolean;
    };
    const text = (result.content ?? [])
      .map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type}]`))
      .join("\n");
    return { text: text || "(no output)", isError: Boolean(result.isError) };
  }

  close(): void {
    this.markDead(new Error(`MCP server "${this.name}" closed`));
  }
}
