import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface Description {

  contentHash: string;

  model: string;
  provider?: string;

  prompt?: string;

  by?: string;
  text: string;
  describedAt: string;

  doubtful?: Array<{ text: string; probability: number }>;

  alsoHeard?: { text: string; listeningFor: string[]; doubtful?: Array<{ text: string; probability: number }> };

  voices?: { model: string; voices: Array<{ label: string; embedding: number[]; sample: { startMs: number; endMs: number }; turns: number; speakingMs: number }> };
}

const doubtfulOf = (value: unknown): Array<{ text: string; probability: number }> | undefined =>
  Array.isArray(value)
    ? value.filter((word): word is { text: string; probability: number } => typeof word?.text === "string" && typeof word?.probability === "number")
    : undefined;

function alsoHeardOf(value: unknown): Pick<Description, "alsoHeard"> {
  if (!value || typeof value !== "object") return {};
  const { text, listeningFor, doubtful } = value as Record<string, unknown>;
  if (typeof text !== "string" || text === "" || !Array.isArray(listeningFor)) return {};
  const said = doubtfulOf(doubtful);
  return { alsoHeard: { text, listeningFor: listeningFor.filter((name): name is string => typeof name === "string"), ...(said ? { doubtful: said } : {}) } };
}

function voicesOf(value: unknown): Pick<Description, "voices"> {
  if (!value || typeof value !== "object") return {};
  const { model, voices } = value as Record<string, unknown>;
  if (typeof model !== "string" || model === "" || !Array.isArray(voices)) return {};
  const whole = voices.filter((voice): voice is NonNullable<Description["voices"]>["voices"][number] =>
    typeof voice?.label === "string" && Array.isArray(voice.embedding) && voice.embedding.length > 0 &&
    voice.embedding.every((v: unknown) => typeof v === "number" && Number.isFinite(v)) &&
    typeof voice.sample?.startMs === "number" && typeof voice.sample?.endMs === "number" &&
    typeof voice.turns === "number" && typeof voice.speakingMs === "number");
  return whole.length === 0 ? {} : { voices: { model, voices: whole } };
}

export function promptDigest(prompt: string): string {
  return createHash("sha256").update(prompt).digest("hex").slice(0, 16);
}

export function descriptionKey(contentHash: string, model: string, provider?: string, prompt?: string): string {
  const base = provider ? `${contentHash}:provider=${JSON.stringify([provider, model])}` : `${contentHash}:${model}`;
  return prompt ? `${base}:prompt=${prompt}` : base;
}

export async function readDescriptions(path: string): Promise<Map<string, Description>> {
  const found = new Map<string, Description>();
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {

    return found;
  }
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const entry = JSON.parse(line) as Partial<Description>;
      if (
        typeof entry.contentHash !== "string" ||
        typeof entry.model !== "string" ||
        typeof entry.text !== "string" ||
        entry.text === ""
      ) {
        continue;
      }
      const provider = typeof entry.provider === "string" ? entry.provider : undefined;
      const prompt = typeof entry.prompt === "string" ? entry.prompt : undefined;
      found.set(descriptionKey(entry.contentHash, entry.model, provider, prompt), {
        contentHash: entry.contentHash,
        model: entry.model,
        ...(provider ? { provider } : {}),
        ...(prompt ? { prompt } : {}),
        ...(typeof entry.by === "string" ? { by: entry.by } : {}),
        text: entry.text,
        describedAt: typeof entry.describedAt === "string" ? entry.describedAt : "",
        ...(Array.isArray(entry.doubtful)
          ? { doubtful: entry.doubtful.filter((word): word is { text: string; probability: number } =>
              typeof word?.text === "string" && typeof word?.probability === "number") }
          : {}),
        ...alsoHeardOf(entry.alsoHeard),
        ...voicesOf(entry.voices),
      });
    } catch {

    }
  }
  return found;
}

export async function appendDescription(path: string, description: Description): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(description)}\n`, "utf8");
}
