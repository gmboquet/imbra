import { t } from "./i18n.js";
export type ConnectionCategory = "model" | "knowledge" | "vector" | "compute" | "tool";
export type ConnectionOperation = "test" | "list" | "query";
export interface ModelCapabilities {
  input_modalities: ("text" | "image" | "audio" | "video")[];
  output_modalities: ("text" | "image" | "audio")[];
  tools: boolean; embeddings: boolean; context_window: number | null;
}
export interface ConnectionFields {
  label: string; category: ConnectionCategory; protocol: string; endpoint: string; local: boolean; enabled: boolean;
  allow_insecure_http?: boolean;
  auth_type: "none" | "api_key" | "access_key"; model: string | null; capabilities: ModelCapabilities | null; options: Record<string, string>;
}
/** Authentication modes accepted by the current managed-connection contract. */
const AUTHENTICATION_MODES: Record<string, readonly ConnectionFields["auth_type"][]> = {
  openai: ["none", "api_key"], anthropic: ["api_key"],
  "mixle-knowledge": ["none", "api_key"], "local-knowledge": ["none"],
  qdrant: ["none", "api_key"], chroma: ["none", "api_key"],
  "aws-ec2": ["access_key"], "aliyun-ecs": ["access_key"],
  vast: ["api_key"], "azure-compute": ["api_key"], "gcp-compute": ["api_key"],
  digitalocean: ["api_key"], "compute-http": ["none", "api_key"],
  // A tool server's secrets are its environment, saved as its one credential.
  "mcp-stdio": ["none", "api_key"],
};
export function supportedAuthentication(protocol: string): readonly ConnectionFields["auth_type"][] {
  return AUTHENTICATION_MODES[protocol] ?? [];
}
export interface PublicConnection extends ConnectionFields {
  connection_id: string; revision: number; created_at: string; updated_at: string;
  origin: "managed" | "environment_or_file"; read_only: boolean;
  credential_status: "not_required" | "missing" | "configured"; credential_fields: string[];
  last_check: null | { connection_revision: number; operation: ConnectionOperation; status: "ok" | "failed"; checked_at: string; summary: string };
}
export interface ConnectionSave extends ConnectionFields { expected_revision: number; credentials?: Record<string, string> | null; }
/** An endpoint asked what it serves before it is saved; a saved connection may lend its key to its own endpoint. */
export interface ConnectionProbe extends Omit<ConnectionFields, "label" | "model"> {
  label?: string; model?: string | null; credentials?: Record<string, string> | null; connection_id?: string; expected_revision?: number;
}
export interface ProbeResult { summary: string; items: { id: string; label: string }[]; truncated: boolean; }
export interface ConnectionProtocol {
  protocol: string; category: ConnectionCategory; label: string; operations: ConnectionOperation[];
  credential_fields: string[]; optional_credential_fields?: string[]; option_fields: string[];
}
export interface ConfiguredModel { source_provider_id: string; origin: "environment_or_file"; read_only: true; protocol: string; endpoint: string; local: boolean; model: string; credential_status: "not_required" | "missing" | "configured";
  /** Declared in the machine-wide configuration file, so it can be taken out from here; false where an older daemon does not say. */
  removable: boolean; }
export interface ConnectionCatalog { schema_version: "1.0.0"; connections: PublicConnection[]; protocols: ConnectionProtocol[]; configured_models?: ConfiguredModel[]; }
export interface ConnectionQuery { cursor?: string; expected_revision: number; limit?: number; query?: string; vector?: number[]; embedding_connection_id?: string; embedding_connection_revision?: number; }
export interface ConnectionResult {
  schema_version: "1.0.0"; connection_id: string; connection_revision: number; operation: ConnectionOperation;
  status: "ok"; checked_at: string; summary: string;
  items?: { id: string; label: string; text?: string; score?: number; metadata?: Record<string, unknown> }[];
  truncated?: boolean;
  next_cursor?: string | null;
  coverage?: { scope: "live_file_store"; files_scanned: number; total_files: number; start_index: number; next_index: number; bytes_read: number; complete: boolean };
  embedding?: { connection_id: string; revision: number; model: string; dimensions: number };
  embedding_usage?: { input_tokens: number };
}
const category = (value: unknown): value is ConnectionCategory => ["model", "knowledge", "vector", "compute", "tool"].includes(String(value));
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid connection response."); return value as Record<string, unknown>;
};
const text = (value: unknown): string => { if (typeof value !== "string") throw new Error("Invalid connection text."); return value; };
const strings = (value: unknown): string[] => { if (!Array.isArray(value) || value.some(v => typeof v !== "string")) throw new Error("Invalid connection fields."); return [...value] as string[]; };
const bool = (value: unknown): boolean => { if (typeof value !== "boolean") throw new Error("Invalid connection state."); return value; };
const revision = (value: unknown): number => { if (!Number.isSafeInteger(value) || Number(value) < 1) throw new Error("Invalid connection revision."); return Number(value); };
export function publicConnection(value: unknown): PublicConnection {
  const raw = record(value);
  if ("credentials" in raw) throw new Error("The connection response included private credentials.");
  if (!category(raw["category"]) || !["none", "api_key", "access_key"].includes(String(raw["auth_type"])) || !["managed", "environment_or_file"].includes(String(raw["origin"])) || !["not_required", "missing", "configured"].includes(String(raw["credential_status"]))) throw new Error("Unsupported connection settings.");
  let capabilities: ModelCapabilities | null = null;
  if (raw["capabilities"] !== null) {
    const c = record(raw["capabilities"]), input = strings(c["input_modalities"]), output = strings(c["output_modalities"]);
    if (input.some(v => !["text", "image", "audio", "video"].includes(v)) || output.some(v => !["text", "image", "audio"].includes(v))) throw new Error("Unsupported model modality.");
    capabilities = { input_modalities: input as ModelCapabilities["input_modalities"], output_modalities: output as ModelCapabilities["output_modalities"],
      tools: bool(c["tools"]), embeddings: bool(c["embeddings"]), context_window: c["context_window"] === null ? null : revision(c["context_window"]) };
  }
  const check = raw["last_check"] === null ? null : record(raw["last_check"]);
  if (check && (!["test", "list", "query"].includes(String(check["operation"])) || !["ok", "failed"].includes(String(check["status"])))) throw new Error("Invalid connection check.");
  return { connection_id: text(raw["connection_id"]), label: text(raw["label"]), category: raw["category"], protocol: text(raw["protocol"]), endpoint: text(raw["endpoint"]),
    allow_insecure_http: raw["allow_insecure_http"] === undefined ? false : bool(raw["allow_insecure_http"]), local: bool(raw["local"]), enabled: bool(raw["enabled"]), auth_type: raw["auth_type"] as PublicConnection["auth_type"], model: raw["model"] === null ? null : text(raw["model"]), capabilities,
    options: Object.fromEntries(Object.entries(record(raw["options"])).map(([k, v]) => [k, text(v)])), revision: revision(raw["revision"]), created_at: text(raw["created_at"]), updated_at: text(raw["updated_at"]),
    origin: raw["origin"] as PublicConnection["origin"], read_only: bool(raw["read_only"]), credential_status: raw["credential_status"] as PublicConnection["credential_status"], credential_fields: strings(raw["credential_fields"]),
    last_check: check ? { connection_revision: revision(check["connection_revision"]), operation: check["operation"] as ConnectionOperation, status: check["status"] as "ok" | "failed", checked_at: text(check["checked_at"]), summary: text(check["summary"]) } : null };
}
export function readConnectionCatalog(value: unknown): ConnectionCatalog {
  const raw = record(value);
  if (raw["schema_version"] !== "1.0.0" || !Array.isArray(raw["connections"]) || !Array.isArray(raw["protocols"])) throw new Error("Connection settings need a compatible gateway.");
  // A kind of connection this client does not know is left out rather than taking the others down with it:
  // a newer service offering one more category must not empty Resources for an older client.
  const known = (value: unknown) => category(record(value)["category"]);
  const protocols = raw["protocols"].filter(known).map(value => {
    const p = record(value); if (!category(p["category"])) throw new Error("Unsupported connection category.");
    const operations = strings(p["operations"]); if (operations.some(op => !["test", "list", "query"].includes(op))) throw new Error("Unsupported connection operation.");
    return { protocol: text(p["protocol"]), category: p["category"], label: text(p["label"]), operations: operations as ConnectionOperation[], credential_fields: strings(p["credential_fields"]),
      optional_credential_fields: p["optional_credential_fields"] === undefined ? [] : strings(p["optional_credential_fields"]), option_fields: strings(p["option_fields"]) };
  });
  const configured = raw["configured_models"] ?? [];
  if (!Array.isArray(configured)) throw new Error("Invalid configured model listing.");
  const configured_models = configured.map(value => {
    const row = record(value);
    if ("credentials" in row || row["origin"] !== "environment_or_file" || row["read_only"] !== true || !["not_required", "missing", "configured"].includes(String(row["credential_status"]))) throw new Error("Invalid configured model.");
    return { source_provider_id: text(row["source_provider_id"]), origin: "environment_or_file" as const, read_only: true as const, protocol: text(row["protocol"]), endpoint: text(row["endpoint"]), local: bool(row["local"]), model: text(row["model"]), credential_status: row["credential_status"] as ConfiguredModel["credential_status"], removable: row["removable"] === true };
  });
  return { schema_version: "1.0.0", connections: raw["connections"].filter(known).map(publicConnection), protocols, configured_models };
}
export function editableConnection(row: PublicConnection): ConnectionFields {
  return { label: row.label, category: row.category, protocol: row.protocol, endpoint: row.endpoint, local: row.local, enabled: row.enabled, allow_insecure_http: row.allow_insecure_http ?? false,
    auth_type: row.auth_type, model: row.model, capabilities: row.capabilities ? { ...row.capabilities, input_modalities: [...row.capabilities.input_modalities], output_modalities: [...row.capabilities.output_modalities] } : null, options: { ...row.options } };
}
export function modelBadges(row: PublicConnection): string[] {
  const c = row.capabilities; if (!c) return [];
  const badges = c.input_modalities.map(v => ({ text: "Text input", image: "Image input", audio: "Audio input", video: "Video input" })[v]);
  if (c.output_modalities.includes("text")) badges.push("Text output");
  if (c.output_modalities.includes("image")) badges.push("Image output");
  if (c.output_modalities.includes("audio")) badges.push("Audio output");
  if (c.tools) badges.push("Tools"); if (c.embeddings) badges.push(t("connections.embeddings")); return badges;
}
export function connectionStatus(row: PublicConnection): string {
  if (!row.enabled) return t("connections.disabled");
  if (row.credential_status === "missing") return t("connections.needsCredentials");
  const check = row.last_check?.connection_revision === row.revision ? row.last_check : null;
  return check ? check.status === "ok" ? t("connections.checked") : t("connections.checkFailed") : t("connections.notChecked");
}
export function canChatWith(row: PublicConnection): boolean {
  return row.category === "model" && row.enabled && row.credential_status !== "missing" &&
    row.capabilities?.input_modalities.includes("text") === true && row.capabilities.output_modalities.includes("text");
}

export function connectionChoice(row: Pick<PublicConnection, "connection_id" | "revision">): string {
  return `connection/${row.connection_id}/${row.revision}`;
}
export function readConnectionChoice(value: unknown): { id: string; revision: number } | null {
  if (typeof value !== "string" || !value.startsWith("connection/")) return null;
  const match = /^connection\/([a-z][a-z0-9_-]{0,63})\/([1-9][0-9]*)$/.exec(value);
  if (!match || !Number.isSafeInteger(Number(match[2]))) throw new Error("This model connection selection is invalid. Choose it again from Resources.");
  return { id: match[1]!, revision: Number(match[2]) };
}
export function connectionRouting(value: unknown, catalog: ConnectionCatalog | undefined): { model_connection_id: string; model_connection_revision: number } | null {
  const chosen = readConnectionChoice(value); if (!chosen) return null;
  const row = catalog?.connections.find(row => row.connection_id === chosen.id);
  if (!row || row.revision !== chosen.revision || !canChatWith(row)) throw new Error("This model connection changed or is unavailable. Choose its current version in Resources; your draft is kept.");
  return { model_connection_id: row.connection_id, model_connection_revision: row.revision };
}
