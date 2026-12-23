import { downscaleForVision } from "./image-downscale.js";

export class DescribeError extends Error {}

export interface Description {
  text: string;

  model: string;

  provider?: string;
}

export const DESCRIBE_PROMPT = [
  "Describe what is actually visible in this image, for someone searching their own files later.",
  "",
  "Include any text you can read, verbatim. Include what the image is of, what kind of thing it is",
  "(screenshot, photograph, chart, diagram, scan of a document), and any labels, figures or names.",
  "",
  "State only what you can see. Do not guess at what it means, why it was made, or what is outside",
  "the frame. If the image is blank or you cannot make anything out, reply with exactly: NOTHING.",
].join("\n");

export function usableDescription(reply: string): boolean {
  const text = reply.trim();
  if (text.length < 12) return false;
  if (/^nothing\b/i.test(text)) return false;

  if (/^(i\s?(?:'m|am|cannot|can'?t|do\s?n'?t|'ve\s+been)|as an ai|sorry|unable to|no\b)/i.test(text)) {
    return false;
  }
  return true;
}

export interface DescribeOptions {

  model: string;
  baseUrl?: string;
  protocol?: "ollama" | "openai";
  provider?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  fetchFn?: typeof fetch;

  timeoutMs?: number;

  prompt?: string;
}

export async function describeImage(
  bytes: Buffer,
  options: DescribeOptions,
): Promise<Description | null> {
  if (!options.model.trim()) throw new DescribeError("a vision model must be named");
  if (options.protocol === "openai") return describeOpenAIImage(bytes, options);
  const fetchFn = options.fetchFn ?? fetch;
  let base: URL;
  try { base = new URL(options.baseUrl ?? "http://127.0.0.1:11434"); }
  catch { throw new DescribeError("the configured vision service has an invalid base URL"); }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new DescribeError("the configured vision service URL must not contain credentials, queries or fragments");
  }
  const baseUrl = base.toString().replace(/\/$/, "");

  const sized = await downscaleForVision(bytes, "application/octet-stream");
  const sent = sized.bytes;

  let response: Response;
  try {
    response = await fetchFn(`${baseUrl}/api/generate`, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json", ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}) },
      body: JSON.stringify({
        model: options.model,
        prompt: options.prompt ?? DESCRIBE_PROMPT,
        images: [sent.toString("base64")],
        stream: false,
        think: false,
        options: { num_predict: 2048 },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
    });
  } catch (error) {

    throw new DescribeError(
      visionFailure(options.model, error, options.timeoutMs ?? 120_000),
    );
  }

  if (!response.ok) throw new DescribeError(`vision model ${options.model} refused: ${response.status}`);
  const body = (await response.json()) as { response?: unknown; done_reason?: string };
  if (body.done_reason === "length") throw new DescribeError(`vision model ${options.model} returned an incomplete description`);
  const text = typeof body.response === "string" ? body.response.trim() : "";

  return usableDescription(text) ? { text, model: options.model, ...(options.provider ? { provider: options.provider } : {}) } : null;
}

function imageMediaType(bytes: Buffer): string {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii"))) return "image/gif";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  throw new DescribeError("the configured vision service requires a PNG, JPEG, GIF or WebP image");
}

async function describeOpenAIImage(bytes: Buffer, options: DescribeOptions): Promise<Description | null> {
  if (options.apiKeyEnv && !options.apiKey?.trim()) throw new DescribeError(`vision provider ${options.provider ?? options.model} needs ${options.apiKeyEnv}`);
  if (bytes.length === 0 || bytes.length > 32 * 1024 * 1024) throw new DescribeError("vision image exceeds the supported 32 MiB size");
  let base: URL;
  try { base = new URL(options.baseUrl ?? "https://api.openai.com/v1"); }
  catch { throw new DescribeError("the configured vision service has an invalid base URL"); }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new DescribeError("the configured vision service URL must not contain credentials, queries or fragments");
  }
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  const sized = await downscaleForVision(bytes, imageMediaType(bytes));
  const sent = sized.bytes, mediaType = sized.mediaType, signal = AbortSignal.timeout(options.timeoutMs ?? 120_000);
  try {
    const response = await (options.fetchFn ?? fetch)(new URL("chat/completions", base), {
      method: "POST", redirect: "error", credentials: "omit",
      headers: { "content-type": "application/json", ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}) },
      body: JSON.stringify({ model: options.model, stream: false, max_tokens: 2048,
        messages: [{ role: "user", content: [{ type: "text", text: options.prompt ?? DESCRIBE_PROMPT },
          { type: "image_url", image_url: { url: `data:${mediaType};base64,${sent.toString("base64")}` } }] }] }), signal,
    });
    if (!response.ok) throw new DescribeError(`vision model ${options.model} refused: ${response.status}`);
    if (!response.body) throw new DescribeError(`vision model ${options.model} returned an empty response`);
    const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
    let raw = "", length = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        length += chunk.value.length;
        if (length > 2 * 1024 * 1024) throw new DescribeError("vision response exceeds the supported 2 MiB size");
        raw += decoder.decode(chunk.value, { stream: true });
      }
      raw += decoder.decode();
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    const result = JSON.parse(raw) as { choices?: Array<{ finish_reason?: string; message?: { content?: unknown } }> };
    const choice = result.choices?.[0];
    if (choice?.finish_reason === "length") throw new DescribeError(`vision model ${options.model} returned an incomplete description`);
    if (typeof choice?.message?.content !== "string") throw new DescribeError(`vision model ${options.model} returned no final description`);
    const text = choice.message.content.trim();
    return usableDescription(text) ? { text, model: options.model, ...(options.provider ? { provider: options.provider } : {}) } : null;
  } catch (error) {
    if (error instanceof DescribeError) throw error;

    throw new DescribeError(signal.aborted ? `vision model ${options.model} timed out` : `vision model ${options.model} could not be read from its configured service`);
  }
}

function visionFailure(model: string, error: unknown, timeoutMs: number): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || (error instanceof Error && /aborted due to timeout/i.test(error.message))) {
    return `vision model ${model} did not answer within ${Math.round(timeoutMs / 1000)} s`;
  }
  return `vision model ${model} could not be reached: ${error instanceof Error ? error.message : "unknown"}`;
}
