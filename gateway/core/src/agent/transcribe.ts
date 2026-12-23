import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import { CaptureError, CaptureStopped, clustersFrom, runBackend, speechBackend, turnsFrom, type SpeakerCluster, type Turn } from "./capture-pipeline.js";
import { probeDuration } from "./watch-video.js";
import { holdGroup, killTree } from "./child-groups.js";
import { canonicalJson } from "../actions/contracts.js";

export const TRANSCRIBER_ENV = "IMBRA_GATEWAY_TRANSCRIBER";

export const SPEECH_FALLBACK_ENV = "IMBRA_GATEWAY_SPEECH";
export const SPEECH_FALLBACK_ARGS_ENV = "IMBRA_GATEWAY_SPEECH_ARGS";

export const TRANSCRIBER_ARGS_ENV = "IMBRA_GATEWAY_TRANSCRIBER_ARGS";

export class TranscriberUnavailable extends Error {}

export class TranscriptionStopped extends Error {}

export class TranscriptionFailed extends Error {}

function failureSaid(error: Error): string {
  const limit = /did not finish within (\d+) ms/.exec(error.message);
  if (limit) return `hearing it took longer than its limit of ${Math.max(1, Math.round(Number(limit[1]) / 60_000))} minute(s)`;
  return `the transcriber failed: ${error.message.replace(/^the speech backend /, "").slice(0, 200)}`;
}

export interface Heard {
  text: string;

  engine: string;

  doubtful?: DoubtfulWord[];

  alsoHeard?: { text: string; listeningFor: string[]; doubtful?: DoubtfulWord[] };

  voices?: HeardVoices;
}

export interface HeardVoice {

  label: string;
  embedding: number[];

  sample: { startMs: number; endMs: number };
  turns: number;
  speakingMs: number;
}

export interface HeardVoices {

  model: string;
  voices: HeardVoice[];
}

export const LISTEN_AGAIN_SECONDS = 60;

export interface DoubtfulWord { text: string; probability: number }

export const DOUBTFUL_KEPT = 24;

export function doubtfulWords(segments: ReadonlyArray<{ doubtful?: unknown }>): DoubtfulWord[] | undefined {
  if (!segments.some((segment) => Array.isArray(segment.doubtful))) return undefined;
  const words: DoubtfulWord[] = [];
  for (const segment of segments) {
    if (!Array.isArray(segment.doubtful)) continue;
    for (const entry of segment.doubtful as unknown[]) {
      const { text, probability } = (entry ?? {}) as { text?: unknown; probability?: unknown };
      if (typeof text !== "string" || text.trim() === "" || typeof probability !== "number" || !(probability >= 0 && probability <= 1)) continue;
      words.push({ text: text.trim().slice(0, 60), probability });
    }
  }

  return words.slice(0, DOUBTFUL_KEPT);
}

export interface TranscribeOptions {

  timeoutMs?: number;

  runFn?: (
    file: string,
    args: readonly string[],
    options: { timeout: number; maxBuffer: number; signal?: AbortSignal },
  ) => Promise<{ stdout: string }>;

  signal?: AbortSignal;

  binary?: string | undefined;
  args?: string | undefined;

  modelDir?: string;

  probe?: (path: string) => Promise<number | null>;

  vocabulary?: readonly string[];
}

const CODE = /(?<![\p{L}\p{N}_-])([A-Z]{1,4}-\d{1,5}[A-Za-z]?|[A-Z]{1,3}\d{1,4}[A-Za-z]?)(?![\p{L}\p{N}_-])/gu;

export function namesToHear(texts: readonly string[], most = 40): string[] {
  const counts = new Map<string, number>();
  for (const text of texts) for (const match of text.matchAll(CODE)) counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, most).map(([name]) => name);
}

const MAX_TRANSCRIPT = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT = 10 * 60_000;

export function transcriptOf(turns: ReadonlyArray<{ text: string; speaker: string | null }>): string {
  const named = voiceLabels(turns);
  if (named.size < 2) return turns.map((turn) => turn.text).join(" ").trim();
  const lines: Array<{ speaker: string | null; text: string }> = [];
  for (const turn of turns) {
    const last = lines[lines.length - 1];
    if (last && last.speaker === turn.speaker) last.text = `${last.text} ${turn.text}`;
    else lines.push({ speaker: turn.speaker, text: turn.text });
  }
  return lines.map((line) => `${line.speaker === null ? "Unattributed" : named.get(line.speaker)!}: ${line.text.trim()}`).join("\n").trim();
}

export function voiceLabels(turns: ReadonlyArray<{ speaker: string | null }>): Map<string, string> {
  const voices = [...new Set(turns.map((turn) => turn.speaker).filter((speaker): speaker is string => speaker !== null))];
  return new Map(voices.map((voice, at) => [voice, `Speaker ${at + 1}`]));
}

const SAMPLE_MS = 12_000;

export function voicesOf(turns: readonly Turn[], speakers: readonly SpeakerCluster[], model: string | null): HeardVoices | undefined {
  if (model === null || model === "") return undefined;
  const labels = voiceLabels(turns);
  const voices: HeardVoice[] = [];
  for (const speaker of speakers) {
    const label = labels.get(speaker.id);
    if (label === undefined || speaker.embedding === null || speaker.turns === 0) continue;
    const longest = turns.filter((turn) => turn.speaker === speaker.id)
      .reduce((best, turn) => (turn.endMs - turn.startMs > best.endMs - best.startMs ? turn : best));
    voices.push({
      label, embedding: [...speaker.embedding], turns: speaker.turns, speakingMs: speaker.speakingMs,
      sample: { startMs: longest.startMs, endMs: Math.min(longest.endMs, longest.startMs + SAMPLE_MS) },
    });
  }
  voices.sort((a, b) => Number(a.label.slice(8)) - Number(b.label.slice(8)));
  return voices.length === 0 ? undefined : { model, voices };
}

export interface VoiceName {
  personId: string;
  name: string;
  by: "person" | "voice";
}

export function withVoicesNamed(text: string, names: ReadonlyMap<string, string | VoiceName>): string {
  if (names.size === 0 || text === "") return text;
  const whose = (value: string | VoiceName): VoiceName => typeof value === "string" ? { personId: value, name: value, by: "voice" } : value;
  const labelled = /^Speaker \d+: /m.test(text);
  const named = [...names].map(([label, value]) => [label, whose(value)] as const).sort(([a], [b]) => Number(a.slice(8)) - Number(b.slice(8)));
  const said = (by: VoiceName["by"], lead: string): string[] => {
    const these = named.filter(([, value]) => value.by === by);
    if (these.length === 0) return [];
    return [labelled ? `${lead}: ${these.map(([label, value]) => `${label} is ${value.name}`).join(", ")}.` : `${lead}: the speaker is ${these[0]![1].name}.`];
  };
  const header = [...said("person", "Named by a person"), ...said("voice", "Recognised by voice")].join(" ");
  if (!labelled) return `${header}\n${text}`;
  const lines = text.split("\n").map((line) => {
    const label = /^(Speaker \d+): /.exec(line);
    const value = label ? names.get(label[1]!) : undefined;
    return value === undefined ? line : `${whose(value).name}: ${line.slice(label![0].length)}`;
  });
  return `${header}\n${lines.join("\n")}`;
}

export function transcriberAvailable(
  binary = process.env[TRANSCRIBER_ENV],
  speech = process.env[SPEECH_FALLBACK_ENV],
): boolean {

  const named = (value: string | undefined): boolean => typeof value === "string" && value.trim() !== "";
  return named(binary) || named(speech);
}

export function nominatedTranscriber(
  binary = process.env[TRANSCRIBER_ENV],
  speech = process.env[SPEECH_FALLBACK_ENV],
): string | null {
  const pick = (value: string | undefined): string | null =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : null;
  return pick(binary) ?? pick(speech);
}

export async function transcribe(path: string, options: TranscribeOptions = {}): Promise<Heard | null> {
  if (options.signal?.aborted) throw new TranscriptionStopped("the read was stopped before the recording was heard");
  const binary = (options.binary ?? process.env[TRANSCRIBER_ENV] ?? "").trim();
  if (binary === "") {

    if (speechBackend() !== null) {
      try {

        const seconds = await (options.probe ?? probeDuration)(path);
        const maxDurationMs = seconds === null ? 86_400_000 : Math.ceil(seconds * 1000) + 1000;
        const asked = {
          maxDurationMs,

          timeoutMs: options.timeoutMs ?? Math.max(DEFAULT_TIMEOUT, Math.min(3_600_000, maxDurationMs)),
          ...(options.modelDir === undefined ? {} : { env: { IMBRA_WHISPER_MODEL_DIR: options.modelDir } }),
          ...(options.signal ? { signal: options.signal } : {}),
        };
        const heard = await runBackend(path, asked);
        const turns = turnsFrom(heard.segments);
        const text = transcriptOf(turns);
        if (text === "") return null;
        const doubtful = doubtfulWords(heard.segments);
        const voices = voicesOf(turns, clustersFrom(heard.speakers, turns), heard.embeddingModel);
        const result: Heard = { text, engine: heard.model ?? "the nominated speech backend", ...(doubtful ? { doubtful } : {}), ...(voices ? { voices } : {}) };
        const listeningFor = (options.vocabulary ?? []).slice(0, 40);
        if (listeningFor.length > 0 && seconds !== null && seconds <= LISTEN_AGAIN_SECONDS && (doubtful?.length ?? 0) > 0) {
          try {
            const again = await runBackend(path, { ...asked, vocabulary: listeningFor });
            const said = transcriptOf(turnsFrom(again.segments));
            const unsure = doubtfulWords(again.segments);
            if (said !== "" && said !== text) result.alsoHeard = { text: said, listeningFor, ...(unsure ? { doubtful: unsure } : {}) };
          } catch (error) {

            if (error instanceof CaptureStopped || options.signal?.aborted) throw error;
          }
        }
        return result;
      } catch (error) {

        if (error instanceof CaptureError && /no speech backend is nominated|could not be started/.test(error.message)) {
          throw new TranscriberUnavailable(error.message);
        }
        if (error instanceof CaptureStopped || options.signal?.aborted) throw new TranscriptionStopped(error instanceof Error ? error.message : "stopped");
        if (error instanceof CaptureError) throw new TranscriptionFailed(failureSaid(error));
        return null;
      }
    }
    throw new TranscriberUnavailable(
      `no transcriber nominated: set ${TRANSCRIBER_ENV} to an executable that writes a transcript to stdout, ` +
        `or ${SPEECH_FALLBACK_ENV} to a structured speech backend`,
    );
  }
  const extra = (options.args ?? process.env[TRANSCRIBER_ARGS_ENV] ?? "")
    .split(/\s+/)
    .filter((argument) => argument !== "");
  const runner = options.runFn ?? runInGroup;

  try {
    const { stdout } = await runner(binary, [...extra, path], {
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT,
      maxBuffer: MAX_TRANSCRIPT,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const text = stdout.trim();
    if (text === "") return null;
    return { text, engine: engineName(binary) };
  } catch (error) {

    if (error instanceof TranscriptionStopped || options.signal?.aborted) throw new TranscriptionStopped("the read was stopped while the recording was being heard");

    if (error instanceof Error) throw new TranscriptionFailed(failureSaid(error));
    return null;
  }
}

function runInGroup(
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; signal?: AbortSignal },
): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new TranscriptionStopped("the read was stopped before the recording was heard"));
      return;
    }
    const child = spawn(file, [...args], { stdio: ["ignore", "pipe", "ignore"], detached: true });

    const release = holdGroup(child.pid);
    let stdout = "";
    let settled = false;
    const finish = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      release();
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
      if (error) reject(error);
      else resolve({ stdout });
    };
    const kill = (): void => {
      if (child.pid === undefined) child.kill("SIGKILL"); else killTree(child.pid);
    };
    const stop = (): void => {
      kill();
      finish(new TranscriptionStopped("the read was stopped while the recording was being heard"));
    };
    const timer = setTimeout(() => {
      kill();
      finish(new Error(`the transcriber did not finish within ${options.timeout} ms`));
    }, options.timeout);
    options.signal?.addEventListener("abort", stop, { once: true });
    child.stdout!.on("data", (chunk: Buffer) => {
      if (stdout.length + chunk.length > options.maxBuffer) {
        kill();
        finish(new Error("the transcriber wrote more than a transcript can be"));
        return;
      }
      stdout += chunk.toString("utf8");
    });
    child.on("error", (error) => finish(error));
    child.on("close", (code) => finish(code === 0 ? null : new Error(`the transcriber exited ${code}`)));
  });
}

export async function transcriberIdentity(
  options: { modelDir?: string; binary?: string; args?: string; timeoutMs?: number } = {},
): Promise<string | null> {
  const binary = (options.binary ?? process.env[TRANSCRIBER_ENV] ?? "").trim();
  const backend = binary === "" ? speechBackend() : null;
  const modelDir = options.modelDir ?? process.env["IMBRA_WHISPER_MODEL_DIR"] ?? "";
  const declared = backend ? await declaredHearing(backend, options.modelDir, options.timeoutMs) : null;
  if (declared === undefined) return null;
  const nominated = binary !== ""
    ? ["transcriber", binary, (options.args ?? process.env[TRANSCRIBER_ARGS_ENV] ?? "").trim()]
    : backend

      ? ["speech", backend.command, backend.args.join(" "), modelDir, ...(declared === null ? [] : [declared])]
      : null;
  if (nominated === null) return null;
  return `hearing:${createHash("sha256").update(JSON.stringify(nominated)).digest("hex").slice(0, 16)}`;
}

const DECLARATION_TIMEOUT_MS = 5_000;

const declarations = new Map<string, Promise<string | null | undefined>>();

export function forgetDeclaredHearing(): void {
  declarations.clear();
}

export function declaredHearing(
  backend: { command: string; args: readonly string[] },
  modelDir?: string,
  timeoutMs = DECLARATION_TIMEOUT_MS,
): Promise<string | null | undefined> {
  const key = JSON.stringify([backend.command, backend.args, modelDir ?? process.env["IMBRA_WHISPER_MODEL_DIR"] ?? ""]);
  const held = declarations.get(key);
  if (held !== undefined) return held;
  const asked = askDeclaration(backend, modelDir, timeoutMs);
  declarations.set(key, asked);
  void asked.then((said) => {
    if (said === undefined && declarations.get(key) === asked) declarations.delete(key);
  });
  return asked;
}

function askDeclaration(
  backend: { command: string; args: readonly string[] },
  modelDir: string | undefined,
  timeoutMs: number,
): Promise<string | null | undefined> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {

      child = spawn(backend.command, [...backend.args, "--identity"], {
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, ...(modelDir === undefined ? {} : { IMBRA_WHISPER_MODEL_DIR: modelDir }) },
        detached: true,
      });
    } catch {
      resolve(undefined);
      return;
    }
    const release = holdGroup(child.pid);
    let out = "";
    let settled = false;
    const finish = (said: string | null | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      release();
      resolve(said);
    };
    const timer = setTimeout(() => {
      if (child.pid === undefined) child.kill("SIGKILL"); else killTree(child.pid);
      finish(undefined);
    }, timeoutMs);
    child.stdout!.on("data", (chunk: Buffer) => {
      if (out.length < 65_536) out += chunk.toString("utf8");
    });
    child.on("error", () => finish(undefined));
    child.on("close", (code) => finish(code === 0 ? declarationIn(out) : null));
  });
}

function declarationIn(out: string): string | null {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  try {
    const parsed: unknown = JSON.parse(out);
    return isObject(parsed) && isObject(parsed["decoding"]) ? canonicalJson(parsed) : null;
  } catch {
    return null;
  }
}

function engineName(binary: string): string {
  const last = binary.split("/").pop();
  return last && last !== "" ? last : binary;
}

export function transcriptLimits(
  engine: string,
  doubtful?: readonly DoubtfulWord[],
  alsoHeard?: Heard["alsoHeard"],
  voices?: HeardVoices,

  parts = 1,
): string {

  const listed = (doubtful ?? []).map((word) => `"${word.text.replace(/[.,;:!?]+$/, "")}" (${Math.round(word.probability * 100)}%)`).join(", ");

  const heard = doubtful === undefined
    ? `Transcribed by ${engine}, which reports no confidence, so nothing here can say which words are doubtful.`
    : doubtful.length === 0
      ? `Transcribed by ${engine}, which flagged no word as doubtful: its own estimate, not a check.`
      : parts > 1
        ? `Transcribed by ${engine}, which over the whole recording was least sure of ${listed}` +
          `${doubtful.length >= DOUBTFUL_KEPT ? `, the first ${DOUBTFUL_KEPT} words it flagged` : ""}; which of them fall in this part is not known. ` +
          "The rest is its own estimate, not a check."
        : `Transcribed by ${engine}, which was least sure of ${listed}: ` +
          `those words may be misheard, and what they say should not be relied on without the recording. The rest is its own estimate, not a check.`;
  const again = alsoHeard === undefined ? "" : ` Heard again listening for the codes named beside it (${alsoHeard.listeningFor.slice(0, 12).join(", ")}` +
    `${alsoHeard.listeningFor.length > 12 ? ", …" : ""}), it said: "${alsoHeard.text.slice(0, 400)}"` +
    `${alsoHeard.doubtful?.length ? `, least sure of ${alsoHeard.doubtful.map((word) => `"${word.text.replace(/[.,;:!?]+$/, "")}" (${Math.round(word.probability * 100)}%)`).join(", ")}` : ""}. ` +
    "That hearing leans toward those codes: it says which of them the recording may name, not that it does.";

  const brief = voices === undefined ? 0 : voices.voices.filter((voice) => voice.speakingMs < BRIEF_VOICE_MS).length;
  const whose = voices === undefined || voices.voices.length < 2
    ? " Speaker identity, tone and anything not said aloud are not captured."
    : ` Its speakers were told apart by how they sound (${voices.voices.length} voices` +
      `${brief >= 3 ? `, ${brief} of them for under ten seconds: one person may appear as several` : ""}); ` +
      "a name on a line is a voice recognised, not confirmed. Tone and anything not said aloud are not captured.";
  return `${heard}${again} Nobody has listened to the recording to check it.${whose}`;
}

export const BRIEF_VOICE_MS = 10_000;
