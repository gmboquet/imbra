import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export class ClipError extends Error {}

export const MAX_CLIP_MS = 15_000;

export interface Clip {
  bytes: Buffer;
  mediaType: string;
  startMs: number;
  endMs: number;
}

export async function clip(
  audioPath: string,
  startMs: number,
  endMs: number,
  options: { ffmpeg?: string; timeoutMs?: number; padMs?: number } = {},
): Promise<Clip> {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new ClipError("a clip needs a start before its end");
  }

  const pad = options.padMs ?? 250;
  const from = Math.max(0, startMs - pad) / 1000;
  const length = Math.min(endMs - startMs + pad * 2, MAX_CLIP_MS) / 1000;

  const scratch = await mkdtemp(join(tmpdir(), "imbra-clip-"));
  const out = join(scratch, "clip.wav");
  try {
    const args = [
      "-nostdin", "-loglevel", "error", "-y",

      "-ss", from.toFixed(3),
      "-t", length.toFixed(3),
      "-i", audioPath,
      "-ac", "1", "-ar", "16000",
      out,
    ];
    await new Promise<void>((resolve, reject) => {
      const child = spawn(options.ffmpeg ?? "ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new ClipError("cutting the clip took too long")); },
        options.timeoutMs ?? 20_000);
      child.stderr.on("data", (c: Buffer) => { if (stderr.length < 4096) stderr += c.toString("utf8"); });
      child.on("error", (error) => { clearTimeout(timer); reject(new ClipError(`ffmpeg could not be started: ${error.message}`)); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) reject(new ClipError(`ffmpeg exited ${code}: ${stderr.trim().slice(0, 200)}`));
        else resolve();
      });
    });

    const bytes = await readFile(out);

    if (bytes.length <= 44) {
      throw new ClipError("that span produced no audio; the recording may be shorter than the span asks for");
    }
    return { bytes, mediaType: "audio/wav", startMs, endMs };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
