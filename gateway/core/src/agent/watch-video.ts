import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export class WatchError extends Error {}

export interface Moment {

  at: number;
  text: string;
}

export interface Watched {
  moments: Moment[];

  model: string;

  durationSeconds: number | null;

  sampled: number;
}

export const WATCHABLE = new Set([".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".mpg", ".mpeg"]);

export function framesFor(durationSeconds: number | null, cap = 8): number {
  if (durationSeconds === null || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return 3;
  if (durationSeconds <= 10) return 2;
  if (durationSeconds <= 60) return 4;
  if (durationSeconds <= 600) return 6;
  return cap;
}

export function sampleTimes(durationSeconds: number | null, frames: number): number[] {
  if (durationSeconds === null || durationSeconds <= 0) {

    return [0, 1, 2].slice(0, frames);
  }
  const inset = Math.min(durationSeconds * 0.05, 2);
  const first = inset;
  const last = Math.max(first, durationSeconds - inset);
  if (frames === 1) return [Number(((first + last) / 2).toFixed(2))];
  const step = (last - first) / (frames - 1);
  return Array.from({ length: frames }, (_, i) => Number((first + i * step).toFixed(2)));
}

export function collapseRepeats(moments: readonly Moment[], threshold = 0.8): Moment[] {
  const words = (text: string) =>
    new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  const out: Moment[] = [];
  for (const moment of moments) {
    const previous = out[out.length - 1];
    if (!previous) {
      out.push(moment);
      continue;
    }
    const a = words(previous.text);
    const b = words(moment.text);
    let shared = 0;
    for (const w of b) if (a.has(w)) shared++;
    const overlap = a.size + b.size - shared === 0 ? 0 : shared / (a.size + b.size - shared);

    if (overlap < threshold) out.push(moment);
  }
  return out;
}

export function atMark(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export interface WatchOptions {

  model: string;

  describe: (frame: Buffer) => Promise<{ text: string; model: string } | null>;

  ffmpegPath?: string;
  ffprobePath?: string;
  frameCap?: number;
  timeoutMs?: number;
}

export async function probeDuration(path: string, ffprobePath = "ffprobe"): Promise<number | null> {
  try {
    const { stdout } = await run(ffprobePath, [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      path,
    ]);
    const seconds = Number(stdout.trim());
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  } catch {

    return null;
  }
}

async function frameAt(
  path: string,
  seconds: number,
  ffmpegPath: string,
  timeoutMs: number,
): Promise<Buffer> {

  const { stdout } = await run(
    ffmpegPath,
    ["-nostdin", "-loglevel", "error", "-ss", String(seconds), "-i", path,
     "-frames:v", "1", "-f", "image2", "-vcodec", "mjpeg", "-pix_fmt", "yuvj420p", "-"],
    { encoding: "buffer", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
  );
  if (!stdout || stdout.length === 0) throw new WatchError(`no frame at ${seconds}s`);
  return stdout;
}

export async function watchVideo(path: string, options: WatchOptions): Promise<Watched> {
  if (!options.model.trim()) throw new WatchError("a vision model must be named");
  const ffmpegPath = options.ffmpegPath ?? "ffmpeg";
  const timeoutMs = options.timeoutMs ?? 60_000;

  const durationSeconds = await probeDuration(path, options.ffprobePath ?? "ffprobe");
  const times = sampleTimes(durationSeconds, framesFor(durationSeconds, options.frameCap));

  const moments: Moment[] = [];
  let pulled = 0;
  let firstFailure: string | undefined;
  let descriptionFailure: string | undefined;
  const look = async (at: number): Promise<void> => {
    let frame: Buffer;
    try {
      frame = await frameAt(path, at, ffmpegPath, timeoutMs);
      pulled++;
    } catch (error) {

      firstFailure ??= error instanceof Error ? error.message : "unknown";
      return;
    }
    const described = await options.describe(frame).catch((error: unknown) => {
      descriptionFailure ??= error instanceof Error ? error.message : "the configured vision service failed";
      return null;
    });
    if (described && described.text.trim() !== "") moments.push({ at, text: described.text.trim() });
  };
  for (const at of times) await look(at);

  if (pulled === 0 && !times.includes(0)) await look(0);

  if (pulled === 0) {

    const because = /ENOENT|not found/i.test(firstFailure ?? "")
      ? `ffmpeg is not installed, so videos cannot be read (looked for "${ffmpegPath}")`
      : `no frames could be read: ${firstFailure ?? "unknown"}`;
    throw new WatchError(because);
  }

  if (moments.length === 0 && descriptionFailure) throw new WatchError(descriptionFailure);
  return { moments: collapseRepeats(moments), model: options.model, durationSeconds, sampled: pulled };
}

export function watchedText(name: string, watched: Watched): string {
  const length = watched.durationSeconds === null ? "" : ` (${atMark(watched.durationSeconds)} long)`;
  const frames = `${watched.sampled} frame${watched.sampled === 1 ? "" : "s"}`;
  const head =
    `${name}${length} — what ${watched.model} saw in ${frames} sampled from it. ` +
    `The audio was not heard and nothing between these moments was looked at.`;
  const body = watched.moments.map((m) => `At ${atMark(m.at)}: ${m.text}`);
  return [head, ...body].join("\n\n");
}
