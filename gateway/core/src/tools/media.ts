import { readFile, stat } from "node:fs/promises";
import { extname, relative } from "node:path";
import { DESCRIBE_PROMPT, DescribeError, describeImage, type DescribeOptions } from "../agent/describe-image.js";
import { AUDIBLE, WATCHABLE } from "../agent/directory-index.js";
import { imageQuestionPrompt } from "../agent/image-evidence.js";
import { imageDimensions } from "../agent/image-downscale.js";
import { TranscriberUnavailable, transcribe, transcriberAvailable, transcriptLimits } from "../agent/transcribe.js";
import { resolveReadablePath } from "./fs.js";
import type { Tool, ToolContext } from "./types.js";
import { err, ok } from "./types.js";

const PICTURE_MAGIC: ReadonlyArray<{ type: string; test: (bytes: Buffer) => boolean }> = [
  { type: "PNG", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { type: "JPEG", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: "GIF", test: (b) => /^GIF8[79]a$/.test(b.subarray(0, 6).toString("latin1")) },
  { type: "WebP", test: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
];

const MAX_PICTURE_BYTES = 32 * 1024 * 1024;

const DESCRIBE_TIMEOUT_MS = 120_000;

const TRANSCRIBE_TIMEOUT_MS = 15 * 60_000;

const MAX_TRANSCRIPT_CHARS = 60_000;

async function workspaceFile(input: Record<string, unknown>, ctx: ToolContext): Promise<{ path: string; shown: string; size: number } | string> {
  const asked = typeof input["path"] === "string" ? input["path"].trim() : "";
  if (asked === "") return "Missing required parameter: path";
  let path: string;
  try {
    path = await resolveReadablePath(ctx.cwd, asked, ctx);
  } catch (error) {
    return (error as Error).message;
  }
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return `${asked} is not a file.`;
  const rel = relative(ctx.cwd, path);
  return { path, shown: rel === "" || rel.startsWith("..") ? asked : rel, size: info.size };
}

function untilStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(new Error("stopped before it finished"));
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(new Error("stopped before it finished"));
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

export interface DescribeImageToolOptions {

  readPicture?: (input: Record<string, unknown>, ctx: ToolContext) => Promise<{ bytes: Buffer; shown: string }>;

  visionReader?: () => Promise<DescribeOptions | undefined>;

  visionModel: () => Promise<string | undefined>;

  describe?: typeof describeImage;
  timeoutMs?: number;
}

export function createDescribeImageTool(options: DescribeImageToolOptions): Tool {
  const describe = options.describe ?? describeImage;
  return {
    name: "describe_image",
    description:
      "Look at a picture file in the workspace (PNG, JPEG, GIF or WebP) with the configured picture " +
      "reader, and report what is visible in it: any legible text verbatim, labels, axes, legends, and " +
      "what the picture is of. Pass `question` to have it read for something in particular. The picture " +
      "is sent to that reader, which may be a configured remote service; nothing is written. What comes back is a model's reading of the " +
      "picture, not the picture: quote it as such.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "The picture's path (absolute or relative to cwd), or the id of a knowledge item from search_knowledge." },
        question: { type: "string", description: "What to read the picture for, when there is something in particular." },
      },
      required: ["path"],
    },
    async run(input, ctx) {
      if (ctx.signal?.aborted) return err("Stopped before the picture was read.");
      let file: { shown: string; size: number }, bytes: Buffer;
      if (options.readPicture) {
        try {
          const picture = await options.readPicture(input, ctx);
          bytes = picture.bytes;
          file = { shown: picture.shown, size: bytes.length };
        } catch (error) {
          return err(error instanceof Error ? error.message : "The executor could not read the picture.");
        }
      } else {
        const found = await workspaceFile(input, ctx);
        if (typeof found === "string") return err(found);
        if (found.size > MAX_PICTURE_BYTES) return err(`${found.shown} is ${found.size} bytes, more than the ${MAX_PICTURE_BYTES} this reads; make a smaller copy of the part that matters.`);
        file = found;
        bytes = await readFile(found.path);
      }
      if (file.size > MAX_PICTURE_BYTES) {
        return err(`${file.shown} is ${file.size} bytes, more than the ${MAX_PICTURE_BYTES} this reads; make a smaller copy of the part that matters.`);
      }
      const kind = PICTURE_MAGIC.find((candidate) => candidate.test(bytes))?.type;
      if (kind === undefined) {
        return err(`${file.shown} is not a PNG, JPEG, GIF or WebP picture by its bytes, so the vision model would be sent something it cannot open. Convert it first, or read it with the tool that knows its format.`);
      }
      let reader: DescribeOptions | undefined;
      try {
        if (options.visionReader) reader = await options.visionReader();
        else {
          const model = await options.visionModel();
          if (model) reader = { model };
        }
      } catch (error) {
        return err(error instanceof DescribeError ? error.message : "The configured picture reader is unavailable.");
      }
      if (reader === undefined) {
        return err(
          `No vision model on this machine can look at ${file.shown}: none is declared for the vision role in the model roster ` +
            "and served by the local runtime, and the runtime reports none that can see. Pull one (ollama pull a vision model) and declare it in the roster.",
        );
      }
      const model = reader.model;
      const source = reader.provider ? `via ${reader.provider}` : "on this machine";
      const question = typeof input["question"] === "string" ? input["question"].trim() : "";

      const fetchFn: typeof fetch = (url, init) =>
        fetch(url, { ...init, ...(ctx.signal ? { signal: init?.signal ? AbortSignal.any([init.signal, ctx.signal]) : ctx.signal } : {}) });
      try {
        const seen = await untilStopped(describe(bytes, {
          ...reader,
          prompt: question === "" ? DESCRIBE_PROMPT : imageQuestionPrompt(question),
          timeoutMs: options.timeoutMs ?? DESCRIBE_TIMEOUT_MS,
          fetchFn,
        }), ctx.signal);
        const size = imageDimensions(bytes);
        const shape = size ? `, ${size.width} × ${size.height}` : "";
        if (seen === null) {
          return ok(`${model} ${source} looked at ${file.shown} (${kind}${shape}) and could make nothing out in it: it is blank, or nothing in it is legible to this model.`);
        }
        return ok([
          `${file.shown} (${kind}${shape}), as described by ${seen.model} ${seen.provider ? `via ${seen.provider}` : source}:`,
          "",
          seen.text,
          "",
          "This is a vision model's reading, not the picture: nothing checked it, and numbers or small text in it can be misread. Say so where it matters.",
        ].join("\n"));
      } catch (error) {
        return err(`${model} could not describe ${file.shown}: ${error instanceof Error ? error.message : "unknown"}`);
      }
    },
  };
}

export interface TranscribeAudioToolOptions {

  transcribe?: typeof transcribe;

  available?: () => boolean;
  timeoutMs?: number;
}

export function createTranscribeAudioTool(options: TranscribeAudioToolOptions = {}): Tool {
  const hear = options.transcribe ?? transcribe;
  const canHear = options.available ?? (() => transcriberAvailable());
  const heardTypes = [...AUDIBLE, ...WATCHABLE].sort();
  return {
    name: "transcribe_audio",
    description:
      "Transcribe a recording in the workspace (" + heardTypes.join(" ") + ") with the transcriber this " +
      "machine nominates, and return the words heard. The recording does not leave this machine and " +
      "nothing is written. A transcript is what a model believed it heard, with no confidence reported: " +
      "quote it as such. Long recordings take minutes.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "The recording's path (absolute or relative to cwd), or the id of a knowledge item from search_knowledge." },
      },
      required: ["path"],
    },
    async run(input, ctx) {
      const file = await workspaceFile(input, ctx);
      if (typeof file === "string") return err(file);
      const extension = extname(file.path).toLowerCase();
      if (!AUDIBLE.has(extension) && !WATCHABLE.has(extension)) {
        return err(`${file.shown} is not a recording by its name; this hears ${heardTypes.join(" ")}.`);
      }

      if (!canHear()) {
        return err(
          "Nothing on this machine can listen: no transcriber is nominated. Set IMBRA_GATEWAY_SPEECH to the " +
            "speech backend (or IMBRA_GATEWAY_TRANSCRIBER to a command that prints a transcript), or put a transcript in the task instead.",
        );
      }
      try {
        const heard = await untilStopped(hear(file.path, { timeoutMs: options.timeoutMs ?? TRANSCRIBE_TIMEOUT_MS }), ctx.signal);
        if (heard === null) {
          return ok(`Nothing could be heard in ${file.shown}: the transcriber returned no words for it, which is what a recording without speech also looks like.`);
        }
        const whole = heard.text.length <= MAX_TRANSCRIPT_CHARS;
        return ok([
          `${file.shown}, as heard by ${heard.engine} on this machine${whole ? "" : ` (the first ${MAX_TRANSCRIPT_CHARS} of ${heard.text.length} characters)`}:`,
          "",
          whole ? heard.text : `${heard.text.slice(0, MAX_TRANSCRIPT_CHARS)}\n… [the rest of the transcript was not returned]`,
          "",
          transcriptLimits(heard.engine, heard.doubtful),
        ].join("\n"));
      } catch (error) {
        if (error instanceof TranscriberUnavailable) return err(`Nothing on this machine can listen: ${error.message}`);
        return err(`${file.shown} could not be transcribed: ${error instanceof Error ? error.message : "unknown"}`);
      }
    },
  };
}
