import { createHash } from "node:crypto";
import { globalProviderIds, loadConfig, type ProviderConfig } from "../config.js";
import { ConnectionStore, validateConnectionFields } from "./store.js";
import { CONNECTION_PROTOCOLS } from "./protocols.js";
import { runConnectionOperation } from "./adapters.js";
import { embedWithConnection, type ConnectionEmbedding } from "./embedding.js";
import { ConnectionError, type ConnectionCredentials, type ConnectionOperation, type ConnectionRecord, type PublicConnection } from "./types.js";

export interface AdmittedModelConnection {

  snapshot: PublicConnection;

  providerConfig: ProviderConfig;
}

export function configuredModels(providers: readonly ProviderConfig[], inFile: ReadonlySet<string> = new Set()) {
  const secrets = providers.flatMap(provider => provider.apiKey ? [provider.apiKey] : []);
  return providers.flatMap(provider => {

    if (!provider.defaultModel.trim()) return [];
    let url: URL;
    try { url = new URL(provider.baseURL ?? (provider.kind === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1")); }
    catch { return []; }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return [];

    const sourceId = secrets.some(secret => provider.id.includes(secret))
      ? `configured-${createHash("sha256").update(provider.id).digest("hex")}` : provider.id;

    const row = { source_provider_id: sourceId, origin: "environment_or_file" as const, read_only: true as const,
      removable: sourceId === provider.id && inFile.has(provider.id),
      protocol: provider.kind, endpoint: url.toString().replace(/\/$/, ""), local: provider.local === true,
      model: provider.defaultModel, credential_status: provider.omitAuthorization || (provider.local && !provider.apiKey) ? "not_required" as const : provider.apiKey ? "configured" as const : "missing" as const };
    if ([row.endpoint, row.model].some(value => secrets.some(secret => value.includes(secret)))) return [];
    return [row];
  });
}
export class ConnectionService {
  readonly store: ConnectionStore;
  constructor(readonly cwd: string) { this.store = new ConnectionStore(cwd); }
  async list() { return { schema_version: "1.0.0", connections: await this.store.list(), protocols: structuredClone(CONNECTION_PROTOCOLS), configured_models: configuredModels(loadConfig(this.cwd).providers, new Set(globalProviderIds())) }; }
  async operate(id: string, operation: ConnectionOperation, input: Record<string, unknown>, deps: { fetch?: typeof fetch } = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new ConnectionError(422, "invalid_connection", "Connection operation input must be an object.");
    const resolved = await this.store.resolve(id, input.expected_revision);
    const at = new Date().toISOString();
    try {
      let queryInput = input;
      let embedded: ConnectionEmbedding | undefined;
      const embeddingRequested = input.embedding_connection_id !== undefined || input.embedding_connection_revision !== undefined;
      if (embeddingRequested || (resolved.record.category === "vector" && input.query !== undefined)) {
        if (operation !== "query" || resolved.record.category !== "vector" || input.vector !== undefined ||
            Object.keys(input).some(key => !["expected_revision", "query", "embedding_connection_id", "embedding_connection_revision", "limit"].includes(key)) ||
            (input.limit !== undefined && (typeof input.limit !== "number" || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100))) {
          throw new ConnectionError(422, "invalid_connection_query", "Vector text lookup requires a query and one explicit embedding connection; do not also send a vector.");
        }
        const embedding = await this.store.resolve(input.embedding_connection_id, input.embedding_connection_revision);
        embedded = await embedWithConnection(embedding.record, embedding.credentials, input.query as string, deps);
        queryInput = { expected_revision: input.expected_revision, vector: embedded.vector, ...(input.limit === undefined ? {} : { limit: input.limit }) };
      }
      const result = await runConnectionOperation(this.cwd, resolved.record, resolved.credentials, operation, queryInput, deps);
      if (embedded) {
        const selected = embedded.model_connection;
        result.summary = `Returned ${resolved.record.protocol === "chroma" ? "Chroma matches" : "nearest Qdrant points"} using ${selected.dimensions} embedding dimensions from ${selected.model} (${selected.connection_id}, revision ${selected.revision}).` +
          (resolved.record.protocol === "chroma" ? " Metadata distance is lower for nearer matches." : "");
      }
      const check = { connection_revision: resolved.record.revision, operation, status: "ok" as const, checked_at: at, summary: result.summary };
      await this.store.recordCheck(id, check);
      return { schema_version: "1.0.0", connection_id: id, ...check, ...result,
        ...(embedded ? { embedding: embedded.model_connection, ...(embedded.usage ? { embedding_usage: embedded.usage } : {}) } : {}) };
    } catch (error) {
      const safe = error instanceof ConnectionError ? error : new ConnectionError(502, "connection_request_failed", "Connection operation failed. Check the endpoint, protocol and credential.");
      await this.store.recordCheck(id, { connection_revision: resolved.record.revision, operation, status: "failed", checked_at: at, summary: safe.message });
      throw safe;
    }
  }

  async probe(input: Record<string, unknown>, deps: { fetch?: typeof fetch } = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new ConnectionError(422, "invalid_connection", "Connection settings must be an object.");
    const { credentials, connection_id, expected_revision, ...fields } = input;
    if (fields.category !== "model") throw new ConnectionError(422, "invalid_connection", "Only a model endpoint is asked for its models before it is saved.");
    const named = (value: unknown, otherwise: string) => typeof value === "string" && value.trim() ? value : otherwise;
    const checked = validateConnectionFields({ ...fields, label: named(fields.label, "Unsaved model"), model: named(fields.model, "unnamed"),
      capabilities: fields.capabilities ?? { input_modalities: ["text"], output_modalities: ["text"], tools: false, embeddings: false, context_window: null } }, "probe");
    const at = new Date().toISOString();
    const record: ConnectionRecord = { ...checked, revision: 1, created_at: at, updated_at: at };
    let secrets: ConnectionCredentials = {};
    if (credentials != null) secrets = this.store.checkCredentials(record, credentials);
    else if (connection_id !== undefined && record.auth_type !== "none") {
      const saved = await this.store.resolve(connection_id, expected_revision);
      if (saved.record.protocol !== record.protocol || saved.record.endpoint !== record.endpoint || saved.record.auth_type !== record.auth_type) {
        throw new ConnectionError(422, "invalid_connection", "A changed endpoint is asked with its key entered again.");
      }
      secrets = saved.credentials;
    }
    try {
      return { schema_version: "1.0.0", ...await runConnectionOperation(this.cwd, record, secrets, "list", { expected_revision: 1, limit: 100 }, deps) };
    } catch (error) {
      throw error instanceof ConnectionError ? error : new ConnectionError(502, "connection_request_failed", "The endpoint did not list its models. Check the address, the connection type and the key.");
    }
  }
  async resolveModel(input: Record<string, unknown>): Promise<AdmittedModelConnection | undefined> {
    const id = input.model_connection_id, revision = input.model_connection_revision;
    if (id === undefined && revision === undefined) return undefined;
    if (input.model !== undefined || input.route !== undefined) throw new ConnectionError(422, "invalid_model_selection", "Select one model connection or a legacy model/routing option.");
    const selected = await this.store.resolve(id, revision);
    if (selected.record.category !== "model") throw new ConnectionError(422, "invalid_model_selection", "Select a model connection for chat.");
    if (!selected.record.capabilities?.input_modalities.includes("text") || !selected.record.capabilities.output_modalities.includes("text")) throw new ConnectionError(422, "model_operation_unsupported", "Chat requires declared text input and text output. Other declared model modalities are not a chat adapter.");
    if (input.must_stay_local === true && !selected.record.local) throw new ConnectionError(422, "model_locality_denied", "The selected model is remote and this request must stay local.");
    return { snapshot: selected.public, providerConfig: { id: `connection-${selected.record.connection_id}`, kind: selected.record.protocol as "openai" | "anthropic",
      baseURL: selected.record.endpoint, apiKey: selected.credentials.api_key || undefined, local: selected.record.local, defaultModel: selected.record.model!, strictRedirects: true, omitAuthorization: selected.record.auth_type === "none" } };
  }
}
