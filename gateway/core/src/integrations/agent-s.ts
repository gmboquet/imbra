import type { McpServerSpec } from "../mcp/client.js";

export function agentSServer(python: string): McpServerSpec {
  if (!python.trim()) throw new Error("Agent S requires an explicit Python interpreter.");
  return {
    command: python,
    args: ["-m", "imbra.ops.computer_use.agent_s_mcp"],
    timeoutMs: 30_000,
    maxCalls: 100,
    maxFailures: 1,
    stopOnCancel: true,
  };
}

export function agentSServers(env: NodeJS.ProcessEnv = process.env): Record<string, McpServerSpec> {
  const python = env.IMBRA_GATEWAY_AGENT_S_PYTHON;
  return python ? { agent_s: agentSServer(python) } : {};
}
