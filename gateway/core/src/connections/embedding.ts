import { ConnectionError, type ConnectionCredentials, type ConnectionRecord } from "./types.js";

const MAX_BYTES = 1_048_576;
const MAX_DIMENSIONS = 65_536;
const DEADLINE_MS = 10_000;

export interface ConnectionEmbedding {
  vector: number[];
  model_connection: { connection_id: string; revision: number; model: string; dimensions: number };
  usage?: { input_tokens: number };
}

class EmbeddingError extends ConnectionError {}
const invalid = () => new EmbeddingError(422, "invalid_embedding_connection", "Choose an OpenAI-compatible model connection with text input and embeddings enabled.");
const malformed = () => new EmbeddingError(502, "invalid_embedding_response", "The model returned an invalid embedding response.");
const timeout = () => new EmbeddingError(504, "embedding_timeout", "The embedding request timed out. Try again.");
const tooLarge = () => new EmbeddingError(502, "embedding_response_too_large", "The embedding response exceeds the 1 MiB limit.");
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function validate(record: ConnectionRecord, credentials: ConnectionCredentials, text: string): { endpoint: string; model: string } {
  if (record.category !== "model" || record.protocol !== "openai" || record.capabilities?.embeddings !== true ||
      !Array.isArray(record.capabilities.input_modalities) || !record.capabilities.input_modalities.includes("text")) throw invalid();
  if (typeof record.model !== "string" || !record.model.trim() || record.model.length > 256 || /[\x00-\x1f\x7f]/.test(record.model) ||
      typeof record.connection_id !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(record.connection_id) || !Number.isSafeInteger(record.revision) || record.revision < 1) throw invalid();
  if (typeof text !== "string" || !text.trim() || text.length > 8_000) throw new EmbeddingError(422, "invalid_embedding_input", "Enter between 1 and 8,000 characters of text to embed.");
  if (!object(credentials) || Object.keys(credentials).some(key => key !== "api_key") ||
      Object.values(credentials).some(value => typeof value !== "string" || value.length > 8_192 || /[\x00-\x20\x7f]/.test(value))) throw new EmbeddingError(422, "invalid_embedding_credentials", "The embedding connection credentials are invalid.");
  if (record.auth_type !== "none" && record.auth_type !== "api_key") throw invalid();
  if (record.auth_type === "api_key" && !credentials.api_key) throw new EmbeddingError(409, "credentials_missing", "Add an API key to the selected embedding connection.");
  if (Object.values(credentials).some(secret => secret && (record.model!.includes(secret) || record.connection_id.includes(secret)))) throw invalid();

  let url: URL;
  try { url = new URL(record.endpoint); } catch { throw invalid(); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw invalid();
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const ip = url.hostname.split(".").map(Number);
  const privateLan = (ip.length === 4 && ip.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
    (ip[0] === 10 || (ip[0] === 172 && ip[1]! >= 16 && ip[1]! <= 31) || (ip[0] === 192 && ip[1] === 168))) || /^\[f[cd][0-9a-f]{2}:/i.test(url.hostname);
  if (record.local && !loopback) throw invalid();
  if (record.allow_insecure_http === true && !privateLan) throw invalid();
  if (url.protocol === "http:" && !loopback && record.auth_type !== "none" && !(privateLan && record.allow_insecure_http === true)) throw invalid();
  return { endpoint: `${url.toString().replace(/\/$/, "")}/embeddings`, model: record.model };
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) {
    void response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) throw malformed();
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { cancel(); throw tooLarge(); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown; }
    catch { throw malformed(); }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

function decode(data: unknown, model: string, identity: { connection_id: string; revision: number }): ConnectionEmbedding {
  if (!object(data) || data.error != null || !Array.isArray(data.data) || data.data.length !== 1 ||
      (data.object !== undefined && data.object !== "list")) throw malformed();
  if (data.model !== undefined && data.model !== model) throw new EmbeddingError(502, "embedding_model_mismatch", "The embedding service reported a different model. Check the selected model connection.");
  const row = data.data[0];
  if (!object(row) || row.index !== 0 || (row.object !== undefined && row.object !== "embedding") ||
      !Array.isArray(row.embedding) || row.embedding.length < 1 || row.embedding.length > MAX_DIMENSIONS ||
      row.embedding.some((value: unknown) => typeof value !== "number" || !Number.isFinite(value))) throw malformed();
  const result: ConnectionEmbedding = { vector: [...row.embedding] as number[], model_connection: { ...identity, model, dimensions: row.embedding.length } };
  if (data.usage !== undefined) {
    if (!object(data.usage) || typeof data.usage.prompt_tokens !== "number" || !Number.isSafeInteger(data.usage.prompt_tokens) || data.usage.prompt_tokens < 0) throw malformed();
    result.usage = { input_tokens: data.usage.prompt_tokens };
  }
  return result;
}

export async function embedWithConnection(
  record: ConnectionRecord,
  credentials: ConnectionCredentials,
  text: string,
  deps: { fetch?: typeof fetch } = {},
): Promise<ConnectionEmbedding> {
  const { endpoint, model } = validate(record, credentials, text);

  const identity = { connection_id: record.connection_id, revision: record.revision };
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
  if (record.auth_type === "api_key") headers.authorization = `Bearer ${credentials.api_key}`;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(timeout()); controller.abort(); }, DEADLINE_MS);
  });
  const request = async (): Promise<ConnectionEmbedding> => {
    const response = await (deps.fetch ?? fetch)(endpoint, {
      method: "POST", headers, body: JSON.stringify({ model, input: text, encoding_format: "float" }),
      redirect: "error", credentials: "omit", signal: controller.signal,
    });
    if (controller.signal.aborted) { void response.body?.cancel().catch(() => {}); throw timeout(); }
    if (response.redirected || !response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) throw new EmbeddingError(502, "embedding_access_denied", "The embedding service denied access. Check the API key and model permissions.");
      if (response.status === 429) throw new EmbeddingError(502, "embedding_rate_limited", "The embedding service is rate limited. Try again later.");
      throw new EmbeddingError(502, "embedding_request_failed", "The embedding service could not complete the request. Check the endpoint and model connection.");
    }
    return decode(await readJson(response, controller.signal), model, identity);
  };
  try { return await Promise.race([request(), deadline]); }
  catch (error) {
    if (error instanceof EmbeddingError) throw error;
    if (controller.signal.aborted) throw timeout();
    throw new EmbeddingError(502, "embedding_connection_failed", "Could not request an embedding. Check the endpoint, credentials, and network connection.");
  } finally { clearTimeout(timer!); }
}
