import { McpClient, type McpServerSpec } from "../mcp/client.js";
import type { ConnectionStore } from "./store.js";
import { ConnectionError, type ConnectionCredentials, type ConnectionOperationResult, type ConnectionRecord } from "./types.js";
import { parseToolArguments, parseToolEnvironment } from "./tool-arguments.js";

export function toolServerName(record: ConnectionRecord, taken: ReadonlySet<string> = new Set()): string {
  const base = record.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "tool";
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  return name;
}

export function mcpSpecFor(record: ConnectionRecord, credentials: ConnectionCredentials): McpServerSpec {
  const args = typeof record.options["args"] === "string" ? parseToolArguments(record.options["args"]) : [];
  const cwd = typeof record.options["cwd"] === "string" && record.options["cwd"] ? record.options["cwd"] : undefined;
  const env = parseToolEnvironment(credentials["env"]);
  return { command: record.endpoint, ...(args.length ? { args } : {}), ...(cwd ? { cwd } : {}), ...(Object.keys(env).length ? { env } : {}) };
}

export function toolSecrets(credentials: ConnectionCredentials): ConnectionCredentials {
  let env: Record<string, string>;
  try { env = parseToolEnvironment(credentials["env"]); } catch { return {}; }
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => value.length >= 8 || (value !== "" && /key|secret|token|password|credential|auth/i.test(name))));
}

export async function managedToolServers(store: ConnectionStore, configured: Iterable<string> = []): Promise<Record<string, McpServerSpec>> {
  const taken = new Set(configured);
  const servers: Record<string, McpServerSpec> = {};
  for (const { record, credentials } of await store.enabledOf("tool").catch(() => [])) {
    if (record.protocol !== "mcp-stdio") continue;
    const name = toolServerName(record, taken);
    taken.add(name);
    try {
      servers[name] = mcpSpecFor(record, credentials);
    } catch {

    }
  }
  return servers;
}

export async function runToolOperation(record: ConnectionRecord, credentials: ConnectionCredentials, operation: "test" | "list",
  options: { limit: number; connect?: (name: string, spec: McpServerSpec) => McpClient }): Promise<ConnectionOperationResult> {
  let spec: McpServerSpec;
  try {
    spec = mcpSpecFor(record, credentials);
  } catch (error) {
    throw error instanceof ConnectionError ? error : new ConnectionError(422, "invalid_connection", "This tool server's settings cannot be read.");
  }
  const client = options.connect?.(record.label, spec) ?? new McpClient(record.label, spec);
  try {
    await client.connect();
    const tools = await client.listTools();
    if (operation === "test") {
      return { summary: `Started and listed ${tools.length} tool${tools.length === 1 ? "" : "s"}. Each call a session makes asks first.` };
    }
    return {
      summary: tools.length ? `This server offers ${tools.length} tool${tools.length === 1 ? "" : "s"}.` : "This server started and offers no tools.",
      items: tools.slice(0, options.limit).map((tool) => ({ id: tool.name, label: tool.name, ...(tool.description ? { text: tool.description } : {}) })),
      truncated: tools.length > options.limit,
    };
  } catch (error) {
    if (error instanceof ConnectionError) throw error;
    let said = error instanceof Error ? error.message : String(error);
    for (const secret of Object.values(toolSecrets(credentials))) said = said.split(secret).join("[redacted]");
    throw new ConnectionError(502, "tool_server_failed", /ENOENT/.test(said)
      ? `The command ${record.endpoint} was not found on this machine.`
      : `The tool server did not start or answer: ${said.slice(0, 300)}`);
  } finally {
    client.close();
  }
}
