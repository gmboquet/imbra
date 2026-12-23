import { createReadStream } from "node:fs";
import { Readable, Transform } from "node:stream";

export interface RuntimeModel {
  name: string;
  size: number;

  digest: string;

  parent: string | null;
  quantization: string | null;
}

export class RuntimeError extends Error {
  constructor(message: string, readonly status: number = 502) {
    super(message);
  }
}

async function* jsonLines(body: ReadableStream<Uint8Array> | null): AsyncGenerator<Record<string, unknown>> {
  if (!body) return;
  const decoder = new TextDecoder();
  let held = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    held += decoder.decode(chunk, { stream: true });
    let cut: number;
    while ((cut = held.indexOf("\n")) >= 0) {
      const line = held.slice(0, cut).trim();
      held = held.slice(cut + 1);
      if (line === "") continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) yield parsed as Record<string, unknown>;
      } catch {

      }
    }
  }
  const rest = held.trim();
  if (rest !== "") {
    try {
      const parsed: unknown = JSON.parse(rest);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) yield parsed as Record<string, unknown>;
    } catch {

    }
  }
}

async function refusal(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as { error?: unknown };
    if (typeof parsed.error === "string" && parsed.error.trim() !== "") return parsed.error.trim();
  } catch {

  }
  return text.trim().slice(0, 300) || `the local runtime answered ${response.status}`;
}

export class OllamaRuntime {
  readonly base: string;
  private readonly fetch: typeof fetch;

  constructor(base: string, fetchFn: typeof fetch = fetch) {
    this.base = base.replace(/\/+$/, "").replace(/\/v1$/, "");
    this.fetch = fetchFn;
  }

  private async call(path: string, init: RequestInit & { duplex?: "half" } = {}, timeoutMs: number | null = 10_000): Promise<Response> {
    const signals = [init.signal, timeoutMs === null ? null : AbortSignal.timeout(timeoutMs)].filter((s): s is AbortSignal => !!s);
    try {
      return await this.fetch(`${this.base}${path}`, { ...init, ...(signals.length ? { signal: AbortSignal.any(signals) } : {}) });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw new RuntimeError(`The local runtime is not answering at ${this.base}. Start Ollama, then try again.`, 503);
    }
  }

  async models(): Promise<RuntimeModel[]> {
    const response = await this.call("/api/tags", {}, 5_000);
    if (!response.ok) throw new RuntimeError(await refusal(response));
    const body = (await response.json()) as { models?: unknown };
    const rows = Array.isArray(body.models) ? body.models : [];
    return rows.flatMap((raw): RuntimeModel[] => {
      const row = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const details = row["details"] && typeof row["details"] === "object" ? (row["details"] as Record<string, unknown>) : {};
      const name = typeof row["name"] === "string" ? row["name"] : typeof row["model"] === "string" ? row["model"] : "";
      if (name === "") return [];
      return [{
        name,
        size: typeof row["size"] === "number" && Number.isSafeInteger(row["size"]) ? row["size"] : 0,
        digest: typeof row["digest"] === "string" ? row["digest"] : "",
        parent: typeof details["parent_model"] === "string" && details["parent_model"] !== "" ? details["parent_model"] : null,
        quantization: typeof details["quantization_level"] === "string" ? details["quantization_level"] : null,
      }];
    });
  }

  static find(models: readonly RuntimeModel[], name: string): RuntimeModel | undefined {
    const wanted = name.includes(":") ? name : `${name}:latest`;
    return models.find((model) => model.name === name || model.name === wanted);
  }

  async hasBlob(sha256: string): Promise<boolean> {
    const response = await this.call(`/api/blobs/sha256:${sha256}`, { method: "HEAD" });
    return response.ok;
  }

  async uploadBlob(sha256: string, path: string, onBytes: (sent: number) => void, signal?: AbortSignal): Promise<void> {
    let sent = 0;
    const counted = createReadStream(path).pipe(new Transform({
      transform(chunk: Buffer, _encoding, done) {
        sent += chunk.length;
        onBytes(sent);
        done(null, chunk);
      },
    }));
    const response = await this.call(`/api/blobs/sha256:${sha256}`, {
      method: "POST",
      body: Readable.toWeb(counted) as unknown as RequestInit["body"],
      duplex: "half",
      ...(signal ? { signal } : {}),
    }, null);
    if (!response.ok) throw new RuntimeError(`The local runtime refused the file: ${await refusal(response)}`);
    await response.body?.cancel().catch(() => undefined);
  }

  async create(name: string, files: Record<string, string>, signal?: AbortSignal): Promise<void> {
    const response = await this.call("/api/create", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: name, files, stream: true }),
      ...(signal ? { signal } : {}),
    }, null);
    if (!response.ok) throw new RuntimeError(`The local runtime could not make ${name}: ${await refusal(response)}`);
    let finished = false;
    for await (const said of jsonLines(response.body)) {
      if (typeof said["error"] === "string") throw new RuntimeError(`The local runtime could not make ${name}: ${said["error"]}`);
      if (said["status"] === "success") finished = true;
    }
    if (!finished) throw new RuntimeError(`The local runtime stopped before ${name} was made.`);
  }

  async pull(name: string, onProgress: (completed: number, total: number) => void, signal?: AbortSignal): Promise<void> {
    const response = await this.call("/api/pull", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: name, stream: true }),
      ...(signal ? { signal } : {}),
    }, null);
    if (!response.ok) throw new RuntimeError(pullRefusal(name, await refusal(response)));
    const layers = new Map<string, { completed: number; total: number }>();
    let finished = false;
    for await (const said of jsonLines(response.body)) {
      if (typeof said["error"] === "string") throw new RuntimeError(pullRefusal(name, said["error"]));
      const digest = typeof said["digest"] === "string" ? said["digest"] : null;
      const total = typeof said["total"] === "number" ? said["total"] : null;
      if (digest && total !== null && total > 0) {
        const completed = typeof said["completed"] === "number" ? Math.min(said["completed"], total) : layers.get(digest)?.completed ?? 0;
        layers.set(digest, { completed, total });
        let done = 0, all = 0;
        for (const layer of layers.values()) { done += layer.completed; all += layer.total; }
        onProgress(done, all);
      }
      if (said["status"] === "success") finished = true;
    }
    if (!finished) throw new RuntimeError(`The local runtime stopped before ${name} was complete.`);
  }

  async remove(name: string): Promise<void> {
    const response = await this.call("/api/delete", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: name }),
    });
    if (response.status === 404) throw new RuntimeError(`The local runtime has no model named ${name}.`, 404);
    if (!response.ok) throw new RuntimeError(`The local runtime could not delete ${name}: ${await refusal(response)}`);
    await response.body?.cancel().catch(() => undefined);
  }
}

function pullRefusal(name: string, said: string): string {
  if (/file does not exist|not found/i.test(said)) return `The Ollama library has no model named ${name}.`;
  return `The local runtime could not download ${name}: ${said}`;
}
