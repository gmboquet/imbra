import { join } from "node:path";
import { leftOutSaid } from "../agent/knowledge-cache.js";
import { localKnowledgeItems, queryTerms } from "./local-knowledge.js";
import { runComputeOperation } from "./compute-adapters.js";
import { runToolOperation, toolSecrets } from "./tool-servers.js";
import { runSearchOperation } from "./search-engines.js";
import { CONNECTION_PROTOCOLS } from "./protocols.js";
import { ConnectionError, type ConnectionRecord, type ConnectionCredentials, type ConnectionOperation, type ConnectionOperationResult } from "./types.js";

export function redactConnectionData(value: unknown, credentials: ConnectionCredentials): unknown {
  if (typeof value === "string") {
    let out = value;
    for (const secret of Object.values(credentials)) if (secret) out = out.split(secret).join("[redacted]");
    return out;
  }
  if (Array.isArray(value)) return value.map(item => redactConnectionData(item, credentials));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    /(?:api.?key|secret|token|authorization|password|credential)/i.test(key) ? "[redacted]" : redactConnectionData(item, credentials)]));
  return value;
}

const librarySaid = new Map<string, string>();
const fail = (message: string): never => { throw new ConnectionError(422, "invalid_connection_query", message); };
const row = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
function queryLimit(value: unknown): number {
  if (value === undefined) return 20;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100) return fail("limit must be an integer from 1 to 100.");
  return value;
}
function queryText(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 8000) return fail("query must contain 1 to 8000 characters.");
  return value.trim();
}
function vector(value: unknown): number[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 65_536 || value.some(n => typeof n !== "number" || !Number.isFinite(n))) return fail("vector must contain 1 to 65536 finite numbers.");
  return value as number[];
}
const safeSegment = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v.trim() || v.length > 256 || /[\u0000-\u001f/\\]/.test(v)) return fail(`${name} is required and must be a single name.`);
  return encodeURIComponent(v);
};

export async function runConnectionOperation(cwd: string, connection: ConnectionRecord, credentials: ConnectionCredentials,
  operation: ConnectionOperation, input: Record<string, unknown>, deps: { fetch?: typeof fetch } = {}): Promise<ConnectionOperationResult> {
  const definition = CONNECTION_PROTOCOLS.find(p => p.protocol === connection.protocol)!;
  if (!definition.operations.includes(operation)) throw new ConnectionError(422, "connection_operation_unsupported", "This connection does not support the requested operation.");
  const allowed = operation === "query" ? ["expected_revision", "query", "vector", "limit"] : ["expected_revision", "limit"];
  if (connection.protocol === "local-knowledge" && operation !== "test") allowed.push("cursor");
  if (Object.keys(input).some(key => !allowed.includes(key))) fail("Unsupported operation field.");
  const limit = queryLimit(input.limit);
  if (connection.category === "compute") return redactConnectionData(await runComputeOperation(connection, credentials, operation as "test" | "list", { limit }, deps), credentials) as ConnectionOperationResult;
  if (connection.category === "tool") return redactConnectionData(await runToolOperation(connection, credentials, operation as "test" | "list", { limit }), { ...credentials, ...toolSecrets(credentials) }) as ConnectionOperationResult;
  if (connection.category === "search") {
    return redactConnectionData(await runSearchOperation(connection, credentials, operation as "test" | "query",
      { limit, ...(operation === "query" ? { query: queryText(input.query) } : {}) }, deps), credentials) as ConnectionOperationResult;
  }
  if (connection.protocol === "local-knowledge") {
    const needle = operation === "query" ? queryText(input.query) : "";
    if (operation === "query" && queryTerms(needle).length === 0) fail("query must contain a word to look for.");
    const scanned = await localKnowledgeItems(typeof connection.options.path === "string" ? connection.options.path : join(cwd, ".imbra-gateway", "knowledge"),
      { query: needle, limit, ...(input.cursor === undefined ? {} : { cursor: input.cursor }) });

    const matches = scanned.items.map(item => {
      const data = row(item), payload = row(data.payload), text = typeof data.text_surface === "string" ? data.text_surface : "";
      return { id: String(data.item_id ?? data.id ?? ""), label: String(typeof payload.path === "string" && payload.path ? payload.path : data.label ?? data.kind ?? "Knowledge item"), text: text.slice(0, 12_000) };
    });
    const coverage = scanned.coverage;
    const facts = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "fact" : "facts"}`;

    const fresh = scanned.unreadable.filter((file) => librarySaid.get(file.path) !== file.because);
    for (const file of fresh) librarySaid.set(file.path, file.because);
    const summary = (operation === "test"
      ? `The store opens and holds ${facts(coverage.total_files)}.`
      : operation === "list"
        ? `${facts(coverage.next_index)} of ${coverage.total_files.toLocaleString("en-US")}, in the order the store keeps them.`
        : !coverage.complete
          ? `Looked through ${facts(coverage.next_index)} of ${coverage.total_files.toLocaleString("en-US")} before the time allowed ran out; ${scanned.matched} matched so far. Search the rest to finish.`
          : scanned.matched === 0
            ? `Searched all ${facts(coverage.total_files)}; none mentions ${queryTerms(needle).map(term => `"${term}"`).join(", ") || "that"}.`
            : scanned.matched > matches.length
              ? `Searched all ${facts(coverage.total_files)}; ${scanned.matched} match, and the ${matches.length} sharing the most words with the question are shown.`
              : `Searched all ${facts(coverage.total_files)}; ${scanned.matched} match, best first.`) + leftOutSaid(fresh);

    if (operation === "test") return { summary, items: [] };
    return { summary, items: matches.slice(0, limit), truncated: scanned.truncated, next_cursor: scanned.next_cursor, coverage };
  }
  const headers: Record<string, string> = { accept: "application/json" };
  if (connection.auth_type === "api_key" && credentials.api_key) {
    if (connection.protocol === "anthropic") headers["x-api-key"] = credentials.api_key;
    else if (connection.protocol === "qdrant") headers["api-key"] = credentials.api_key;
    else headers.authorization = `Bearer ${credentials.api_key}`;
  }
  if (connection.protocol === "anthropic") headers["anthropic-version"] = "2023-06-01";
  const request = async (path: string, body?: unknown): Promise<Record<string, unknown> | unknown[]> => {
    const url = `${connection.endpoint.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
    let response: Response;
    try { response = await (deps.fetch ?? fetch)(url, { method: body === undefined ? "GET" : "POST", redirect: "error",
      headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) }); }
    catch { throw new ConnectionError(502, "connection_request_failed", "Connection request failed or timed out. Check its endpoint and protocol."); }
    if (!response.ok) { await response.body?.cancel(); throw new ConnectionError(502, "connection_request_failed", `Connection returned HTTP ${response.status}. Check its backend credential and access.`); }
    if (Number(response.headers.get("content-length") ?? 0) > 1_048_576) { await response.body?.cancel(); throw new ConnectionError(502, "connection_response_too_large", "Connection response exceeded 1 MiB."); }
    const reader = response.body?.getReader(); let bytes = 0; const chunks: Uint8Array[] = [];
    if (!reader) throw new ConnectionError(502, "connection_invalid_response", "Connection returned an empty response.");
    try { while (true) { const part = await reader.read(); if (part.done) break; bytes += part.value.length; if (bytes > 1_048_576) { await reader.cancel(); throw new ConnectionError(502, "connection_response_too_large", "Connection response exceeded 1 MiB."); } chunks.push(part.value); } }
    catch (error) { await reader.cancel().catch(() => undefined); if (error instanceof ConnectionError) throw error; throw new ConnectionError(502, "connection_request_failed", "Connection response could not be read safely."); }
    finally { reader.releaseLock(); }
    try { const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8")); if (!data || typeof data !== "object") throw new Error(); return data as Record<string, unknown> | unknown[]; }
    catch { throw new ConnectionError(502, "connection_invalid_response", "Connection returned an unsupported JSON response."); }
  };
  let result: ConnectionOperationResult;
  if (connection.category === "model") {
    const response = row(await request(connection.protocol === "anthropic" ? "v1/models" : "models"));
    if (!Array.isArray(response.data)) throw new ConnectionError(502, "connection_invalid_response", "Model list response does not match this protocol.");
    const items = list(response.data).map(value => { const item = row(value); return { id: String(item.id ?? ""), label: String(item.display_name ?? item.id ?? "") }; }).filter(item => item.id);
    const found = items.some(item => item.id === connection.model);
    if (operation === "test" && !found) throw new ConnectionError(422, "configured_model_not_found", "The endpoint answered but did not list the configured model. Use List models to check the serving name.");
    result = { summary: operation === "test" ? "Endpoint lists the configured model. This verifies discovery and authentication; inference and declared capabilities require a separate request." : "Models reported by the configured endpoint.", items: items.slice(0, limit), truncated: items.length > limit };
  } else if (connection.protocol === "mixle-knowledge") {
    const query = operation === "test" ? "connection access check" : queryText(input.query);
    const response = await request(`v1/knowledge/search?q=${encodeURIComponent(query)}&limit=${operation === "test" ? 1 : limit}`);
    const data = row(response);
    if (!Array.isArray(data.claims)) throw new ConnectionError(502, "connection_invalid_response", "Remote knowledge response is missing claims.");
    const raw = data.claims;
    const items = raw.slice(0, limit).map((value, index) => { const item = row(value); return { id: String(item.claim_id ?? item.item_id ?? item.id ?? index), label: String(item.label ?? item.kind ?? "Knowledge item"), text: String(item.text_surface ?? item.statement ?? item.text ?? "").slice(0, 12_000) }; });
    result = { summary: operation === "test" ? "Remote knowledge search endpoint answered. Result quality is not evaluated." : "Returned remote knowledge search results.", items, truncated: raw.length > limit };
  } else if (connection.protocol === "qdrant") {
    if (operation === "query") {
      const collection = safeSegment(connection.options.collection, "Collection");
      const response = row(await request(`collections/${collection}/points/query`, { query: vector(input.vector), limit, with_payload: true, with_vector: false,
        ...(connection.options.vector_name ? { using: connection.options.vector_name } : {}) }));
      if (!Array.isArray(row(response.result).points)) throw new ConnectionError(502, "connection_invalid_response", "Qdrant query response is missing points.");
      result = { summary: "Returned nearest Qdrant points using the supplied vector. No text embedding was inferred.", items: list(row(response.result).points).slice(0, limit).map(value => {
        const point = row(value); return { id: String(point.id ?? ""), label: String(row(point.payload).label ?? point.id ?? "Point"), ...(typeof point.score === "number" ? { score: point.score } : {}), metadata: row(point.payload) }; }) };
    } else {
      const response = row(await request("collections"));
      if (!Array.isArray(row(response.result).collections)) throw new ConnectionError(502, "connection_invalid_response", "Qdrant collection response is invalid.");
      const collections = list(row(response.result).collections);
      result = { summary: "Qdrant collection inventory was read; vector-query quality is not evaluated.", items: collections.slice(0, limit).map(value => ({ id: String(row(value).name ?? ""), label: String(row(value).name ?? "") })), truncated: collections.length > limit };
    }
  } else if (connection.protocol === "chroma") {
    const root = `api/v2/tenants/${safeSegment(connection.options.tenant, "Tenant")}/databases/${safeSegment(connection.options.database, "Database")}/collections`;
    if (operation === "query") {
      const response = row(await request(`${root}/${safeSegment(connection.options.collection, "Collection ID")}/query`, { query_embeddings: [vector(input.vector)], n_results: limit, include: ["documents", "metadatas", "distances"] }));
      if (!Array.isArray(response.ids)) throw new ConnectionError(502, "connection_invalid_response", "Chroma query response is missing IDs.");
      const ids = list(list(response.ids)[0]), documents = list(list(response.documents)[0]), metadata = list(list(response.metadatas)[0]), distances = list(list(response.distances)[0]);
      result = { summary: "Returned Chroma matches using the supplied vector. Metadata distance is lower for nearer matches; no text embedding was inferred.", items: ids.slice(0, limit).map((id, index) => ({ id: String(id), label: String(id), text: String(documents[index] ?? "").slice(0, 12_000), metadata: { ...row(metadata[index]), distance: distances[index] } })) };
    } else {
      const response = await request(`${root}?limit=${limit}&offset=0`);
      if (!Array.isArray(response)) throw new ConnectionError(502, "connection_invalid_response", "Chroma collection response is invalid.");
      result = { summary: "Chroma collection inventory was read; vector-query quality is not evaluated.", items: response.slice(0, limit).map(value => ({ id: String(row(value).id ?? ""), label: String(row(value).name ?? row(value).id ?? "") })), truncated: response.length >= limit };
    }
  } else throw new ConnectionError(422, "connection_operation_unsupported", "This protocol has no read adapter.");
  return redactConnectionData(result, credentials) as ConnectionOperationResult;
}
