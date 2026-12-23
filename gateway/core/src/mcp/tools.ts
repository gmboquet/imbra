import type { Tool } from "../tools/types.js";
import { McpClient, type McpServerSpec } from "./client.js";
import { McpGuard } from "./guard.js";

export interface McpConnection {
  clients: McpClient[];
  tools: Tool[];

  failures: Array<{ name: string; error: string }>;
}

export interface McpRunConstraint {

  mustStayLocal?: boolean;
}

export async function connectMcpServers(
  servers: Record<string, McpServerSpec>,
  run: McpRunConstraint = {},
): Promise<McpConnection> {
  const clients: McpClient[] = [];
  const tools: Tool[] = [];
  const failures: Array<{ name: string; error: string }> = [];

  if (run.mustStayLocal === true) {
    for (const name of Object.keys(servers)) {
      failures.push({ name, error: "not started: this run must stay on this machine, and a tool server may reach beyond it" });
    }
    return { clients, tools, failures };
  }

  for (const [name, spec] of Object.entries(servers)) {
    const client = new McpClient(name, spec);
    try {
      await client.connect();
    } catch (e) {
      failures.push({ name, error: (e as Error).message });
      continue;
    }
    let defs;
    try {
      defs = await client.listTools();
    } catch (e) {
      failures.push({ name, error: `tools/list failed: ${(e as Error).message}` });
      client.close();
      continue;
    }
    clients.push(client);
    const guard = new McpGuard(name, spec.maxCalls ?? Infinity, spec.maxFailures ?? 3);
    for (const def of defs) {
      tools.push(mcpToolFromDef(name, def, client, guard, spec, run));
    }
  }
  return { clients, tools, failures };
}

export function mcpToolFromDef(
  server: string,
  def: { name: string; description?: string; inputSchema?: Record<string, unknown> },
  client: Pick<McpClient, "callTool"> & Partial<Pick<McpClient, "close">>,
  guard: McpGuard,
  spec: Pick<McpServerSpec, "timeoutMs" | "stopOnCancel"> = {},
  run: McpRunConstraint = {},
): Tool {
  const described = def.description ?? `MCP tool ${def.name} from server ${server}`;
  const said = described.trimEnd();
  return {
    name: `${server}__${def.name}`,
    description: run.mustStayLocal
      ? `${said}${/[.!?]$/.test(said) ? "" : "."} Not called in this run: this run must stay on this machine, and "${server}" is a tool server, which may send what it is given off it.`
      : described,
    parameters: def.inputSchema ?? { type: "object", properties: {} },
    mutating: true,
    async run(input, ctx) {
      if (ctx.signal?.aborted) return { output: "MCP call cancelled.", isError: true };
      if (run.mustStayLocal) return { output: staysHere(server), isError: true };
      const refusal = guard.check();
      if (refusal) return { output: refusal, isError: true };

      const approved = await ctx.approve({
        tool: `${server}__${def.name}`,
        summary: `MCP ${server}/${def.name}${argumentsOf(input)}`,
        ...(spec.stopOnCancel ? { detail: JSON.stringify(input, null, 2) } : {}),
        effects: ["external"],
      });
      if (!approved) return { output: "Denied by user.", isError: true };
      if (ctx.signal?.aborted) return { output: "MCP call cancelled.", isError: true };

      await ctx.pauseGate?.checkpoint(ctx.signal);
      if (ctx.signal?.aborted) return { output: "MCP call cancelled.", isError: true };
      guard.recordCall();
      let cancel: (() => void) | undefined;
      try {
        const call = client.callTool(def.name, input, spec.timeoutMs);
        const res = spec.stopOnCancel && ctx.signal
          ? await Promise.race([call, new Promise<never>((_resolve, reject) => {
              cancel = () => { client.close?.(); reject(new Error("MCP call cancelled; server stopped.")); };
              ctx.signal!.addEventListener("abort", cancel, { once: true });
              if (ctx.signal!.aborted) cancel();
            })])
          : await call;
        if (res.isError) guard.recordFailure();
        else guard.recordSuccess();
        return { output: res.text, isError: res.isError };
      } catch (e) {
        if (spec.stopOnCancel) client.close?.();
        guard.recordFailure();
        return { output: `MCP call failed: ${(e as Error).message}`, isError: true };
      } finally {
        if (cancel) ctx.signal?.removeEventListener("abort", cancel);
      }
    },
  };
}

function staysHere(server: string): string {
  return `Not called: this run must stay on this machine, and "${server}" is a tool server -- a separate program ` +
    "that may search the web or call remote services with what it is given, which nothing here can check. " +
    "Nothing was sent to it. None of its tools is called in this run; a run that need not stay on this machine may use them.";
}

function argumentsOf(input: Record<string, unknown>): string {
  const keys = Object.keys(input);
  if (keys.length === 0) return "";
  const line = JSON.stringify(input).replace(/\s+/g, " ");
  return ` ${line.length > 200 ? `${line.slice(0, 199)}…` : line}`;
}

export function closeMcp(clients: McpClient[]): void {
  for (const c of clients) c.close();
}
