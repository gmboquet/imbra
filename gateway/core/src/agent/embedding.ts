export class EmbeddingError extends Error {}

export interface EmbedOptions {

  model: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;

  batch?: number;
}

export interface Embedded {
  id: string;

  contentHash: string;
  vector: Float32Array;
}

export async function embed(
  texts: readonly string[],
  options: EmbedOptions,
): Promise<Float32Array[]> {
  if (!options.model.trim()) throw new EmbeddingError("an embedding model must be named");
  if (texts.length === 0) return [];
  const fetchFn = options.fetchFn ?? fetch;
  const baseUrl = options.baseUrl ?? "http://127.0.0.1:11434";
  const batch = Math.max(1, options.batch ?? 32);

  const out: Float32Array[] = [];
  for (let at = 0; at < texts.length; at += batch) {
    const slice = texts.slice(at, at + batch);
    let response: Response;
    try {
      response = await fetchFn(`${baseUrl}/api/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: options.model, input: slice }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
      });
    } catch (error) {

      throw new EmbeddingError(
        `embedding model ${options.model} could not be reached: ${error instanceof Error ? error.message : "unknown"}`,
      );
    }
    if (!response.ok) {
      throw new EmbeddingError(`embedding model ${options.model} refused: ${response.status}`);
    }
    const body = (await response.json()) as { embeddings?: unknown };
    const vectors = Array.isArray(body.embeddings) ? body.embeddings : [];
    if (vectors.length !== slice.length) {
      throw new EmbeddingError(
        `asked ${options.model} for ${slice.length} vectors and got ${vectors.length}`,
      );
    }
    for (const vector of vectors) {
      if (!Array.isArray(vector) || vector.length === 0) {
        throw new EmbeddingError(`${options.model} returned something that is not a vector`);
      }
      out.push(normalize(Float32Array.from(vector as number[])));
    }
  }
  return out;
}

export function normalize(vector: Float32Array): Float32Array {
  let sum = 0;
  for (const x of vector) sum += x * x;
  const length = Math.sqrt(sum);
  if (!(length > 0)) return vector;
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i += 1) out[i] = vector[i]! / length;
  return out;
}

export function similarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) {

    throw new EmbeddingError(`vectors of ${a.length} and ${b.length} dimensions cannot be compared`);
  }
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i]! * b[i]!;
  return dot;
}

export async function embeddingAvailable(
  options: EmbedOptions,
): Promise<{ model: string; dimensions: number } | null> {
  try {
    const [probe] = await embed(["probe"], { ...options, timeoutMs: options.timeoutMs ?? 15_000 });
    return probe ? { model: options.model, dimensions: probe.length } : null;
  } catch {
    return null;
  }
}

export interface Match {
  id: string;
  score: number;
}

export function nearest(
  query: Float32Array,
  index: readonly Embedded[],
  options: { limit?: number; floor?: number } = {},
): Match[] {
  const floor = options.floor ?? RELATED;
  const limit = options.limit ?? 8;
  const scored: Match[] = [];
  for (const entry of index) {
    if (entry.vector.length !== query.length) continue;
    const score = similarity(query, entry.vector);
    if (score >= floor) scored.push({ id: entry.id, score: Math.round(score * 1000) / 1000 });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

export const RELATED = 0.52;
