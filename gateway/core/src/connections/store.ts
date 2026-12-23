import { chmod, mkdir, open, rename, rm, lstat } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { withDirectoryLock } from "../gateway/directory-lock.js";
import { CONNECTION_PROTOCOLS } from "./protocols.js";
import { validateComputeConnection } from "./compute-adapters.js";
import { validateSearchConnection } from "./search-engines.js";
import { validateHubConnection } from "./hub-token.js";
import { ConnectionError, type ConnectionCategory, type ConnectionRecord, type ConnectionCredentials, type ConnectionCheck, type PublicConnection, type ModelCapabilities } from "./types.js";
import { parseToolArguments, parseToolEnvironment } from "./tool-arguments.js";

interface Stored { record: ConnectionRecord; credentials: ConnectionCredentials; last_check: ConnectionCheck | null }
interface Document { version: 1; connections: Stored[]; tombstones: Record<string, number> }
const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const bad = (message: string): never => { throw new ConnectionError(422, "invalid_connection", message); };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
export function connectionId(value: unknown): string {
  if (typeof value !== "string" || !ID.test(value)) return bad("Connection ID must start with a lowercase letter and contain at most 64 lowercase letters, digits, underscores or hyphens.");
  return value;
}
function text(value: unknown, name: string, max: number, empty = false): string {
  if (typeof value !== "string" || value.length > max || (!empty && !value.trim()) || /[\u0000-\u001f\u007f]/.test(value)) return bad(`${name} is invalid.`);
  return value.trim();
}

function lines(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || value.length > max || !value.trim() || /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return bad(`${name} is invalid.`);
  return value.trim();
}
export function expectedRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return bad("expected_revision must be a non-negative integer.");
  return value;
}
export function validateConnectionFields(input: Record<string, unknown>, id: string): Omit<ConnectionRecord, "revision" | "created_at" | "updated_at"> {
  if (!object(input)) bad("Connection settings must be an object.");
  const fields = ["connection_id", "expected_revision", "label", "category", "protocol", "endpoint", "local", "enabled", "auth_type", "allow_insecure_http", "model", "capabilities", "options", "credentials"];
  if (Object.keys(input).some(key => !fields.includes(key))) bad("Unsupported connection field. Send only editable fields.");
  if (input.connection_id !== undefined && input.connection_id !== id) bad("Connection ID does not match the route.");
  const protocol = CONNECTION_PROTOCOLS.find(p => p.protocol === input.protocol && p.category === input.category);
  if (!protocol) return bad("Unsupported connection protocol or category.");
  if (typeof input.local !== "boolean" || typeof input.enabled !== "boolean") bad("local and enabled must be booleans.");
  if (!["none", "api_key", "access_key"].includes(String(input.auth_type))) bad("Choose a supported authentication type.");
  if (input.allow_insecure_http !== undefined && typeof input.allow_insecure_http !== "boolean") bad("allow_insecure_http must be a boolean.");
  const options = input.options ?? {};
  if (!object(options) || Object.keys(options).some(key => !protocol.option_fields.includes(key))) bad("Unsupported connection option.");
  const checkedOptions = Object.fromEntries(Object.entries(options).map(([key, value]) => [key, text(value, key, ["path", "args", "cwd"].includes(key) ? 2048 : 256, protocol.protocol === "mcp-stdio")]));
  let endpoint = text(input.endpoint, "Endpoint", 2048);
  if (protocol.protocol === "mcp-stdio") {

    if (!(isAbsolute(endpoint) || /^[A-Za-z0-9._+-]+$/.test(endpoint))) bad("The command is a program's name or its full path; put its arguments under Arguments.");
    if (input.local !== true || input.allow_insecure_http === true) bad("A tool server runs on this machine.");
    if (checkedOptions.cwd && !isAbsolute(checkedOptions.cwd)) bad("The working folder must be a full path.");
    if (checkedOptions.args) parseToolArguments(checkedOptions.args);
  } else if (protocol.protocol === "local-knowledge") {
    if (endpoint !== "workspace" || input.local !== true || input.auth_type !== "none") bad("The local knowledge endpoint is workspace and requires no credential.");
    if (checkedOptions.path && !isAbsolute(checkedOptions.path)) bad("Choose an absolute local knowledge-store directory.");
  } else {
    let url: URL;
    try { url = new URL(endpoint); } catch { return bad("Endpoint must be an HTTP or HTTPS URL."); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) bad("Endpoint must not contain credentials, a query or a fragment.");
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (input.local && !loopback) bad("Local means this machine: use a loopback endpoint. LAN servers are remote connections.");
    const ip = url.hostname.split(".").map(Number);
    const privateLan = (ip.length === 4 && ip.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
      (ip[0] === 10 || (ip[0] === 172 && ip[1]! >= 16 && ip[1]! <= 31) || (ip[0] === 192 && ip[1] === 168))) || /^\[f[cd][0-9a-f]{2}:/i.test(url.hostname);
    if (input.allow_insecure_http === true && !privateLan) bad("HTTP credential consent is restricted to literal private LAN addresses.");
    if (url.protocol !== "https:" && !loopback && input.auth_type !== "none" && !(privateLan && input.allow_insecure_http === true)) bad("Remote credentials require HTTPS, or explicit HTTP consent for this private LAN address.");
    endpoint = url.toString().replace(/\/$/, "");
  }
  if (protocol.category !== "compute" && input.auth_type === "access_key") bad("This protocol does not support access-key authentication.");
  if (protocol.protocol === "anthropic" && input.auth_type !== "api_key") bad("Anthropic requires API-key authentication.");
  let capabilities: ModelCapabilities | null = null;
  let model: string | null = null;
  if (protocol.category === "model") {
    model = text(input.model, "Model", 256);
    const c = input.capabilities;
    if (!object(c) || Object.keys(c).some(key => !["input_modalities", "output_modalities", "tools", "embeddings", "context_window"].includes(key))) return bad("Model capabilities are required.");
    const modalities = (value: unknown, allowed: string[], empty = false): string[] => {
      if (!Array.isArray(value) || (!empty && value.length === 0) || value.some(item => typeof item !== "string" || !allowed.includes(item)) || new Set(value).size !== value.length) return bad("Choose supported, unique model modalities.");
      return value;
    };
    const inputs = modalities(c.input_modalities, ["text", "image", "audio", "video"]);
    const outputs = modalities(c.output_modalities, ["text", "image", "audio"], c.embeddings === true);
    if (typeof c.tools !== "boolean" || typeof c.embeddings !== "boolean") bad("tools and embeddings must be booleans.");
    if (c.context_window !== null && (typeof c.context_window !== "number" || !Number.isSafeInteger(c.context_window) || c.context_window < 1 || c.context_window > 100_000_000)) bad("context_window must be null or a positive integer.");
    capabilities = { input_modalities: inputs as ModelCapabilities["input_modalities"], output_modalities: outputs as ModelCapabilities["output_modalities"], tools: c.tools as boolean, embeddings: c.embeddings as boolean, context_window: c.context_window as number | null };
  } else if (input.model != null || input.capabilities != null) bad("Model fields apply only to model connections.");
  if (protocol.protocol === "chroma" && (!checkedOptions.tenant || !checkedOptions.database)) bad("Chroma requires tenant and database options.");
  const record = { connection_id: id, label: text(input.label, "Label", 120), category: protocol.category, protocol: protocol.protocol, endpoint, local: input.local as boolean, enabled: input.enabled as boolean, auth_type: input.auth_type as ConnectionRecord["auth_type"], allow_insecure_http: input.allow_insecure_http === true, model, capabilities, options: checkedOptions };
  if (record.category === "compute") validateComputeConnection({ ...record, revision: 1, created_at: "", updated_at: "" });
  if (record.category === "search") validateSearchConnection(record);
  if (record.category === "hub") validateHubConnection(record);
  return record;
}

function credentialFields(record: ConnectionRecord): string[] {
  const fields = CONNECTION_PROTOCOLS.find(p => p.protocol === record.protocol)!.credential_fields;
  return record.auth_type === "none" ? [] : fields.length === 0 && record.auth_type === "api_key" ? ["api_key"] : fields;
}
function hasCredential(value: unknown, credentials: ConnectionCredentials): boolean {
  if (typeof value === "string") return Object.values(credentials).some(secret => !!secret && value.includes(secret));
  if (Array.isArray(value)) return value.some(item => hasCredential(item, credentials));
  return !!value && typeof value === "object" && Object.values(value).some(item => hasCredential(item, credentials));
}
export function publicConnection(stored: Stored): PublicConnection {
  const fields = credentialFields(stored.record);
  return { ...structuredClone(stored.record), origin: "managed", read_only: false,
    credential_status: fields.length === 0 ? "not_required" : fields.every(field => !!stored.credentials[field]) ? "configured" : "missing",
    credential_fields: Object.keys(stored.credentials), last_check: structuredClone(stored.last_check) };
}

export class ConnectionStore {
  readonly path: string;
  constructor(readonly cwd: string) { this.path = join(cwd, ".imbra-gateway", "daemon", "private", "connections.json"); }
  private async parents(create: boolean): Promise<void> {
    let path = this.cwd;
    for (const part of [".imbra-gateway", "daemon", "private"]) {
      path = join(path, part);
      if (create) await mkdir(path, { recursive: false, mode: 0o700 }).catch(error => { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; });
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new ConnectionError(503, "connections_unavailable", "Private connection storage must use regular workspace directories.");
    }
  }
  private async read(): Promise<Document> {
    try {
      await this.parents(false);
      const info = await lstat(this.path);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || (info.mode & 0o077) !== 0) throw new Error("unsafe credential file");
      const file = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const held = JSON.parse(await file.readFile("utf8")) as Document;
        if (held.version !== 1 || !Array.isArray(held.connections) || !object(held.tombstones)) throw new Error("invalid document");
        const seen = new Set<string>();
        for (const s of held.connections) {
          if (!object(s) || !object(s.record) || !object(s.credentials)) throw new Error("invalid row");
          const id = connectionId(s.record.connection_id);
          if (seen.has(id)) throw new Error("duplicate row"); seen.add(id);
          const { revision, created_at, updated_at, ...fields } = s.record;
          validateConnectionFields(fields, id);
          if (!Number.isSafeInteger(revision) || revision < 1 || typeof created_at !== "string" || typeof updated_at !== "string") throw new Error("invalid revision");
          this.credentials(s.record, s.credentials);
          if (hasCredential(s.record, s.credentials)) throw new Error("credential in public fields");
        }
        return held;
      } finally { await file.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, connections: [], tombstones: {} };
      throw new ConnectionError(503, "connections_unavailable", "Connection settings cannot be read safely. Existing unrelated workspace features remain available.");
    }
  }

  checkCredentials(record: ConnectionRecord, value: unknown): ConnectionCredentials { return this.credentials(record, value); }
  private credentials(record: ConnectionRecord, value: unknown): ConnectionCredentials {
    if (!object(value)) return bad("credentials must be an object, null, or omitted.");
    const protocol = CONNECTION_PROTOCOLS.find(p => p.protocol === record.protocol)!;
    const allowed = record.auth_type === "none" ? [] : [...protocol.credential_fields, ...(protocol.optional_credential_fields ?? [])];
    if (Object.keys(value).some(key => !allowed.includes(key))) return bad("Unsupported credential field for this protocol.");
    return Object.fromEntries(Object.entries(value).map(([key, v]) => {
      if (protocol.protocol !== "mcp-stdio" || key !== "env") return [key, text(v, "Credential", 8_192)];
      const env = lines(v, "Environment", 8_192);
      parseToolEnvironment(env);
      return [key, env];
    }));
  }
  private async write(held: Document): Promise<void> {
    const dir = dirname(this.path);
    await this.parents(true);
    const info = await lstat(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new ConnectionError(503, "connections_unavailable", "Private connection storage is unavailable.");
    await chmod(dir, 0o700);
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      const file = await open(temporary, "wx", 0o600);
      try { await file.writeFile(JSON.stringify(held)); await file.sync(); } finally { await file.close(); }
      await rename(temporary, this.path);
      const directory = await open(dir, "r"); try { await directory.sync(); } finally { await directory.close(); }
    } finally { await rm(temporary, { force: true }); }
  }
  private async locked<T>(fn: () => Promise<T>): Promise<T> {
    await this.parents(true);
    return withDirectoryLock(`${this.path}.lock`, fn);
  }
  async list(): Promise<PublicConnection[]> { return (await this.read()).connections.map(publicConnection); }

  async enabledOf(category: ConnectionCategory): Promise<Array<{ record: ConnectionRecord; credentials: ConnectionCredentials }>> {
    return (await this.read()).connections
      .filter(s => s.record.category === category && s.record.enabled && publicConnection(s).credential_status !== "missing")
      .map(s => ({ record: structuredClone(s.record), credentials: structuredClone(s.credentials) }));
  }
  async put(idRaw: unknown, input: Record<string, unknown>): Promise<PublicConnection> {
    if (!object(input)) bad("Connection settings must be an object.");
    const id = connectionId(idRaw), expected = expectedRevision(input.expected_revision), fields = validateConnectionFields(input, id);
    return this.locked(async () => {
      const held = await this.read(), existing = held.connections.find(s => s.record.connection_id === id);
      if (expected !== (existing?.record.revision ?? 0)) throw new ConnectionError(409, "stale_connection", "Connection changed. Refresh and retry with its current revision.");
      const at = new Date().toISOString();
      const record: ConnectionRecord = { ...fields, revision: (existing?.record.revision ?? held.tombstones[id] ?? 0) + 1, created_at: existing?.record.created_at ?? at, updated_at: at };
      const sameAuth = existing?.record.protocol === record.protocol && existing.record.auth_type === record.auth_type && existing.record.endpoint === record.endpoint;
      const credentials = input.credentials === undefined ? (sameAuth ? existing!.credentials : {}) : input.credentials === null ? {} : this.credentials(record, input.credentials);
      if (hasCredential(record, credentials)) bad("A credential cannot also appear in public connection fields. Remove it from the label, endpoint, model and options.");
      const stored = { record, credentials, last_check: null };
      held.connections = [...held.connections.filter(s => s.record.connection_id !== id), stored];
      delete held.tombstones[id]; await this.write(held); return publicConnection(stored);
    });
  }
  async drop(idRaw: unknown, revisionRaw: unknown): Promise<void> {
    const id = connectionId(idRaw), revision = expectedRevision(revisionRaw);
    await this.locked(async () => {
      const held = await this.read(), found = held.connections.find(s => s.record.connection_id === id);
      if (!found) throw new ConnectionError(404, "connection_not_found", "Connection no longer exists.");
      if (found.record.revision !== revision) throw new ConnectionError(409, "stale_connection", "Connection changed. Refresh before removing it.");
      held.connections = held.connections.filter(s => s !== found); held.tombstones[id] = revision; await this.write(held);
    });
  }
  async resolve(idRaw: unknown, revisionRaw: unknown): Promise<{ record: ConnectionRecord; credentials: ConnectionCredentials; public: PublicConnection }> {
    const id = connectionId(idRaw), revision = expectedRevision(revisionRaw);
    const stored = (await this.read()).connections.find(s => s.record.connection_id === id);
    if (!stored) throw new ConnectionError(404, "connection_not_found", "Connection no longer exists.");
    if (stored.record.revision !== revision) throw new ConnectionError(409, "stale_connection", "Connection changed. Refresh before using it.");
    if (!stored.record.enabled) throw new ConnectionError(409, "connection_disabled", "Connection is disabled.");
    const view = publicConnection(stored);
    if (view.credential_status === "missing") throw new ConnectionError(422, "credentials_missing", "Required backend credential is not configured.");
    return { record: structuredClone(stored.record), credentials: structuredClone(stored.credentials), public: view };
  }
  async recordCheck(id: string, check: ConnectionCheck): Promise<void> {
    await this.locked(async () => {
      const held = await this.read(), found = held.connections.find(s => s.record.connection_id === id);
      if (!found || found.record.revision !== check.connection_revision) return;
      found.last_check = check; await this.write(held);
    });
  }
}
