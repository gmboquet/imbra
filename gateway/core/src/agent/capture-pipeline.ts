import { spawn } from "node:child_process";
import { holdGroup, killTree } from "./child-groups.js";

export class CaptureError extends Error {}

export class CaptureStopped extends CaptureError {}

export const SPEECH_ENV = "IMBRA_GATEWAY_SPEECH";
export const SPEECH_ARGS_ENV = "IMBRA_GATEWAY_SPEECH_ARGS";

export interface Turn {
  id: string;
  startMs: number;
  endMs: number;
  text: string;

  speaker: string | null;

  corrected: { from: string | null; because: string } | null;
}

export interface SpeakerCluster {
  id: string;

  embedding: readonly number[] | null;
  turns: number;
  speakingMs: number;
}

export interface CaptureResult {
  turns: Turn[];
  speakers: SpeakerCluster[];

  stages: {
    asr: string | null;
    embedding: string | null;
    correction: string | null;
  };

  because: string;
}

interface BackendSegment {
  id?: unknown; start_ms?: unknown; end_ms?: unknown; text?: unknown; speaker?: unknown;

  doubtful?: unknown;
}

export function speechBackend(env: NodeJS.ProcessEnv = process.env): { command: string; args: string[] } | null {
  const command = (env[SPEECH_ENV] ?? "").trim();
  if (command === "") return null;
  const extra = (env[SPEECH_ARGS_ENV] ?? "").trim();
  return { command, args: extra === "" ? [] : extra.split(/\s+/) };
}

export function speechModelIdentity(dir: string): string | null {
  const parts = dir.split("/").filter((part) => part !== "");
  const snap = parts.indexOf("snapshots");
  if (snap > 0 && snap + 1 < parts.length && parts[snap - 1]!.startsWith("models--")) {
    const repo = parts[snap - 1]!.slice("models--".length).replace(/--/g, "/");
    return `${repo}@${parts[snap + 1]!.slice(0, 12)}`;
  }
  const base = parts.lastIndexOf("base");
  if (base >= 0 && parts.length - base === 4) {
    return `${parts[base + 1]}/${parts[base + 2]}@${parts[base + 3]!.slice(0, 12)}`;
  }
  return null;
}

export async function runBackend(
  audioPath: string,
  options: {
    mediaType?: string; maxDurationMs?: number; timeoutMs?: number; env?: NodeJS.ProcessEnv;

    vocabulary?: readonly string[];

    signal?: AbortSignal;
  } = {},
): Promise<{ model: string | null; embeddingModel: string | null; segments: BackendSegment[]; speakers: Array<Record<string, unknown>> }> {

  const environment = { ...process.env, ...(options.env ?? {}) };
  const backend = speechBackend(environment);
  if (backend === null) throw new CaptureError(`no speech backend is nominated; set ${SPEECH_ENV}`);

  const request = JSON.stringify({
    audio_path: audioPath,
    ...(options.mediaType === undefined ? {} : { media_type: options.mediaType }),
    ...(options.maxDurationMs === undefined ? {} : { max_duration_ms: options.maxDurationMs }),
    ...(options.vocabulary?.length ? { vocabulary: options.vocabulary.slice(0, 40) } : {}),
  });

  const deadlineMs = options.timeoutMs ?? Math.max(120_000, Math.min(3_600_000, options.maxDurationMs ?? 0));

  if (options.signal?.aborted) throw new CaptureStopped("the read was stopped before the recording was heard");
  const out = await new Promise<string>((resolve, reject) => {

    const child = spawn(backend.command, backend.args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...environment, IMBRA_SPEECH_TIMEOUT: String(Math.ceil(deadlineMs / 1000)) },
      detached: true,
    });

    const release = holdGroup(child.pid);
    let stdout = "", stderr = "";
    let settled = false;
    const finish = (error: Error | null, value = ""): void => {
      if (settled) return;
      settled = true;
      release();
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
      if (error) reject(error);
      else resolve(value);
    };

    const kill = (): void => {
      if (child.pid === undefined) child.kill("SIGKILL"); else killTree(child.pid);
    };
    const stop = (): void => {
      kill();
      finish(new CaptureStopped("the read was stopped while the recording was being heard"));
    };

    const cap = 32 * 1024 * 1024;
    const timer = setTimeout(() => {
      kill();
      finish(new CaptureError(`the speech backend did not finish within ${deadlineMs} ms`));
    }, deadlineMs);
    options.signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (c: Buffer) => { if (stdout.length < cap) stdout += c.toString("utf8"); });
    child.stderr.on("data", (c: Buffer) => { if (stderr.length < 8192) stderr += c.toString("utf8"); });

    child.stdin.on("error", () => undefined);
    child.on("error", (error) => finish(new CaptureError(`the speech backend could not be started: ${error.message}`)));
    child.on("close", (code) => {
      if (code !== 0) finish(new CaptureError(`the speech backend exited ${code}: ${stderr.trim().slice(0, 300)}`));
      else finish(null, stdout);
    });
    child.stdin.end(request);
  });

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(out) as Record<string, unknown>;
  } catch {
    throw new CaptureError("the speech backend did not return one JSON object");
  }
  return {
    model: typeof parsed["model"] === "string" ? parsed["model"] : null,
    embeddingModel: typeof parsed["embedding_model"] === "string" ? parsed["embedding_model"] : null,
    segments: Array.isArray(parsed["segments"]) ? (parsed["segments"] as BackendSegment[]) : [],
    speakers: Array.isArray(parsed["speakers"]) ? (parsed["speakers"] as Array<Record<string, unknown>>) : [],
  };
}

const asNumber = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

export function turnsFrom(segments: readonly BackendSegment[]): Turn[] {
  const turns: Turn[] = [];
  segments.forEach((segment, at) => {
    const start = asNumber(segment.start_ms);
    const end = asNumber(segment.end_ms);
    const text = typeof segment.text === "string" ? segment.text.trim() : "";

    if (start === null || end === null || text === "") return;
    turns.push({
      id: typeof segment.id === "string" ? segment.id : `turn:${at + 1}`,
      startMs: start,
      endMs: Math.max(start, end),
      text,
      speaker: typeof segment.speaker === "string" && segment.speaker !== "" ? segment.speaker : null,
      corrected: null,
    });
  });
  return turns.sort((a, b) => a.startMs - b.startMs);
}

export function clustersFrom(
  speakers: readonly Record<string, unknown>[],
  turns: readonly Turn[],
): SpeakerCluster[] {
  const spoken = new Map<string, { turns: number; ms: number }>();
  for (const turn of turns) {
    if (turn.speaker === null) continue;
    const held = spoken.get(turn.speaker) ?? { turns: 0, ms: 0 };
    spoken.set(turn.speaker, { turns: held.turns + 1, ms: held.ms + (turn.endMs - turn.startMs) });
  }
  return speakers.map((s, at) => {
    const id = typeof s["id"] === "string" ? s["id"] : `speaker:${at + 1}`;
    const raw = s["embedding"];

    const embedding = Array.isArray(raw) && raw.length > 0 && raw.every((v) => typeof v === "number" && Number.isFinite(v))
      ? (raw as number[])
      : null;
    const counted = spoken.get(id) ?? { turns: 0, ms: 0 };
    return { id, embedding, turns: counted.turns, speakingMs: counted.ms };
  });
}

export function applyCorrections(
  turns: readonly Turn[],
  reassignments: ReadonlyMap<string, string>,
  known: ReadonlySet<string>,
): { turns: Turn[]; applied: number; refused: number } {
  let applied = 0, refused = 0;
  const out = turns.map((turn) => {
    const wanted = reassignments.get(turn.id);
    if (wanted === undefined || wanted === turn.speaker) return turn;
    if (!known.has(wanted)) {

      refused += 1;
      return turn;
    }
    applied += 1;
    return { ...turn, speaker: wanted, corrected: { from: turn.speaker, because: "reassigned from the words" } };
  });
  return { turns: out, applied, refused };
}

export function correctionPrompt(turns: readonly Turn[], speakers: readonly string[]): string {
  const lines = turns.map((t) => `${t.id}\t${t.speaker ?? "unknown"}\t${t.text.replace(/\s+/g, " ").slice(0, 300)}`);
  return [
    "Below is a meeting transcript. Each line is: turn id, the speaker label a diarizer assigned, and the words.",
    "",
    "Some labels are wrong. Using only the words — who answers whom, who asks, who continues a thought —",
    "say which turns were given the wrong speaker.",
    "",
    `The only speakers present are: ${speakers.join(", ")}. Do not invent another.`,
    "Do not change any words. Reply with one line per correction, exactly `turn_id -> speaker_label`, and nothing else.",
    "If every label looks right, reply with the single word NONE.",
    "",
    ...lines,
  ].join("\n");
}

export function readCorrections(reply: string, turnIds: ReadonlySet<string>): Map<string, string> {
  const out = new Map<string, string>();
  if (/^\s*NONE\s*$/i.test(reply)) return out;
  for (const line of reply.split("\n")) {
    const match = /^\s*([^\s]+)\s*->\s*([^\s]+)\s*$/.exec(line);
    if (!match) continue;
    const [, turn, speaker] = match;
    if (turnIds.has(turn!)) out.set(turn!, speaker!);
  }
  return out;
}

export async function correctWithModel(
  turns: readonly Turn[],
  speakers: readonly string[],
  options: { model: string; baseUrl?: string; fetchFn?: typeof fetch; timeoutMs?: number },
): Promise<Map<string, string>> {

  if (turns.length < 2 || speakers.length < 2) return new Map();
  const fetchFn = options.fetchFn ?? fetch;
  const baseUrl = options.baseUrl ?? "http://127.0.0.1:11434";
  const response = await fetchFn(`${baseUrl}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: options.model,
      prompt: correctionPrompt(turns, speakers),
      stream: false,
      options: { temperature: 0 },
    }),
    signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
  });
  if (!response.ok) throw new CaptureError(`the correction model answered ${response.status}`);
  const body = (await response.json()) as { response?: unknown };
  const reply = typeof body.response === "string" ? body.response : "";
  return readCorrections(reply, new Set(turns.map((t) => t.id)));
}

export interface CaptureOptions {
  mediaType?: string;
  maxDurationMs?: number;
  timeoutMs?: number;

  correctionModel?: string | null;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export async function capture(audioPath: string, options: CaptureOptions = {}): Promise<CaptureResult> {
  const backend = await runBackend(audioPath, options);
  const turns = turnsFrom(backend.segments);
  const speakers = clustersFrom(backend.speakers, turns);
  const notes: string[] = [];

  const unassigned = turns.filter((t) => t.speaker === null).length;
  if (unassigned > 0) {

    notes.push(`${unassigned} of ${turns.length} turns could not be attributed to a speaker.`);
  }
  if (speakers.every((s) => s.embedding === null)) {
    notes.push("No voiceprints were produced, so nothing here can be matched to a person across recordings.");
  }

  let corrected = turns;
  let correctionModel: string | null = null;
  if (options.correctionModel) {
    const labels = [...new Set(turns.map((t) => t.speaker).filter((s): s is string => s !== null))];
    try {
      const wanted = await correctWithModel(turns, labels, {
        model: options.correctionModel,
        ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
        ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      });
      const result = applyCorrections(turns, wanted, new Set(labels));
      corrected = result.turns;
      correctionModel = options.correctionModel;
      if (result.applied > 0) notes.push(`${result.applied} turn${result.applied === 1 ? "" : "s"} reassigned from the words.`);
      if (result.refused > 0) notes.push(`${result.refused} proposed reassignment${result.refused === 1 ? "" : "s"} named a speaker nobody heard, and ${result.refused === 1 ? "was" : "were"} refused.`);
    } catch {

      notes.push("The correction stage did not run, so speaker labels are the diarizer's unaided.");
    }
  }

  return {
    turns: corrected,
    speakers,
    stages: { asr: backend.model, embedding: backend.embeddingModel, correction: correctionModel },
    because: notes.length > 0 ? notes.join(" ") : `${turns.length} turns from ${speakers.length} speakers, all attributed.`,
  };
}
