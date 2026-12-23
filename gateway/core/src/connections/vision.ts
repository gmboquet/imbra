import { imageQuestionPrompt } from "../agent/image-evidence.js";
import { ConnectionError, type ConnectionCredentials, type ConnectionRecord } from "./types.js";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const DEADLINE_MS = 15_000;

export interface ConnectionImageDescription {
  text: string;
  model: string;
  provider: "openai" | "anthropic";
  model_connection: { connection_id: string; revision: number; model: string };
}

class VisionError extends ConnectionError {}
const invalid = () => new VisionError(422, "invalid_vision_connection", "Choose an enabled OpenAI-compatible or Anthropic model connection with image input and text output.");
const malformed = () => new VisionError(502, "invalid_vision_response", "The selected model returned an invalid image description.");
const timeout = () => new VisionError(504, "vision_timeout", "The image description request timed out. Try again.");
const cancelled = () => new VisionError(499, "vision_cancelled", "The image description request was cancelled.");
const tooLarge = () => new VisionError(502, "vision_response_too_large", "The image description exceeds the 1 MiB response limit.");
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function validate(record: ConnectionRecord, credentials: ConnectionCredentials, bytes: Uint8Array, mediaType: string) {
  if (record.category !== "model" || !["openai", "anthropic"].includes(record.protocol) || record.enabled !== true ||
      !record.capabilities?.input_modalities.includes("image") || !record.capabilities.output_modalities.includes("text")) throw invalid();
  if (typeof record.model !== "string" || !record.model.trim() || record.model.length > 256 || /[\x00-\x1f\x7f]/.test(record.model) ||
      !/^[a-z][a-z0-9_-]{0,63}$/.test(record.connection_id) || !Number.isSafeInteger(record.revision) || record.revision < 1) throw invalid();
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > MAX_IMAGE_BYTES ||
      !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mediaType)) {
    throw new VisionError(422, "invalid_vision_input", "Use a nonempty PNG, JPEG, WebP or GIF image no larger than 8 MiB.");
  }
  if (!object(credentials) || Object.keys(credentials).some(key => key !== "api_key") ||
      Object.values(credentials).some(value => typeof value !== "string" || value.length > 8192 || /[\x00-\x20\x7f]/.test(value))) {
    throw new VisionError(422, "invalid_vision_credentials", "The selected image model credentials are invalid.");
  }
  if (record.auth_type !== "none" && record.auth_type !== "api_key") throw invalid();
  if (record.auth_type === "api_key" && !credentials.api_key) throw new VisionError(409, "credentials_missing", "Add an API key to the selected image model connection.");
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
  const provider = record.protocol as "openai" | "anthropic";
  return { provider, model: record.model, endpoint: `${url.toString().replace(/\/$/, "")}/${provider === "openai" ? "chat/completions" : "v1/messages"}` };
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_RESPONSE_BYTES)) {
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
      if (size > MAX_RESPONSE_BYTES) { cancel(); throw tooLarge(); }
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

function textBlocks(value: unknown): string {
  if (!Array.isArray(value) || value.length < 1 || value.some(block => !object(block) || block.type !== "text" || typeof block.text !== "string")) throw malformed();

  return value.map(block => (block as { text: string }).text).join("");
}

function description(data: unknown, provider: "openai" | "anthropic", model: string, secret: string): string {
  if (!object(data) || data.error != null) throw malformed();
  if (data.model !== undefined && data.model !== model) throw new VisionError(502, "vision_model_mismatch", "The image service reported a different model. Check the selected model connection.");
  let text: string;
  if (provider === "openai") {
    if (!Array.isArray(data.choices) || data.choices.length !== 1 || !object(data.choices[0])) throw malformed();
    const choice = data.choices[0], message = choice.message;
    if ((choice.index !== undefined && choice.index !== 0) || !object(message) ||
        (message.role !== undefined && message.role !== "assistant") || message.tool_calls != null || message.function_call != null) throw malformed();
    if (choice.finish_reason !== undefined && choice.finish_reason !== "stop") throw new VisionError(502, "vision_incomplete_response", "The selected model did not complete the image description. Try again or choose another image model.");
    text = typeof message.content === "string" ? message.content : textBlocks(message.content);
  } else {
    if ((data.role !== undefined && data.role !== "assistant") || (data.type !== undefined && data.type !== "message")) throw malformed();
    if (data.stop_reason !== undefined && !["end_turn", "stop_sequence"].includes(String(data.stop_reason))) throw new VisionError(502, "vision_incomplete_response", "The selected model did not complete the image description. Try again or choose another image model.");
    text = textBlocks(data.content);
  }
  if (!text.trim()) throw malformed();
  if (secret) text = text.split(secret).join("[redacted]");
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) throw tooLarge();
  return text;
}

export async function describeWithConnection(
  record: ConnectionRecord,
  credentials: ConnectionCredentials,
  bytes: Uint8Array,
  mediaType: string,
  deps: { fetch?: typeof fetch; signal?: AbortSignal; question?: string; directReading?: boolean } = {},
): Promise<ConnectionImageDescription> {
  const { provider, model, endpoint } = validate(record, credentials, bytes, mediaType);
  if (deps.signal?.aborted) throw cancelled();

  const model_connection = { connection_id: record.connection_id, revision: record.revision, model };
  const secret = credentials.api_key ?? "";
  const base64 = Buffer.from(bytes).toString("base64");
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
  if (record.auth_type === "api_key") headers[provider === "openai" ? "authorization" : "x-api-key"] = provider === "openai" ? `Bearer ${secret}` : secret;
  if (provider === "anthropic") headers["anthropic-version"] = "2023-06-01";
  const content = provider === "openai"
    ? [{ type: "image_url", image_url: { url: `data:${mediaType};base64,${base64}` } }, { type: "text", text: imageQuestionPrompt(deps.question) }]
    : [{ type: "image", source: { type: "base64", media_type: mediaType, data: base64 } }, { type: "text", text: imageQuestionPrompt(deps.question) }];
  const body = JSON.stringify({ model, max_tokens: 2048, stream: false,
    ...(provider === "openai" && deps.directReading ? { reasoning_effort: "none" } : {}), messages: [{ role: "user", content }] });
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let onAbort: () => void = () => {};
  let timedOut = false;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { timedOut = true; reject(timeout()); controller.abort(); }, record.local ? 120_000 : DEADLINE_MS);
    onAbort = () => { reject(cancelled()); controller.abort(); };
    deps.signal?.addEventListener("abort", onAbort, { once: true });
    if (deps.signal?.aborted) onAbort();
  });
  const request = async (): Promise<ConnectionImageDescription> => {
    controller.signal.throwIfAborted();
    const response = await (deps.fetch ?? fetch)(endpoint, {
      method: "POST", headers, body, redirect: "error", credentials: "omit", signal: controller.signal,
    });
    if (controller.signal.aborted) { void response.body?.cancel().catch(() => {}); throw timedOut ? timeout() : cancelled(); }
    if (response.redirected || !response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) throw new VisionError(502, "vision_access_denied", "The image service denied access. Check the API key and model permissions.");
      if (response.status === 429) throw new VisionError(502, "vision_rate_limited", "The image service is rate limited. Try again later.");
      throw new VisionError(502, "vision_request_failed", "The image service could not complete the request. Check the endpoint and model connection.");
    }
    const text = description(await readJson(response, controller.signal), provider, model, secret);
    return { text, model, provider, model_connection };
  };
  try { return await Promise.race([request(), deadline]); }
  catch (error) {
    if (error instanceof VisionError) throw error;
    if (controller.signal.aborted) throw timedOut ? timeout() : cancelled();
    throw new VisionError(502, "vision_connection_failed", "Could not describe the image. Check the endpoint, credentials, and network connection.");
  } finally {
    clearTimeout(timer!);
    deps.signal?.removeEventListener("abort", onAbort);
  }
}
