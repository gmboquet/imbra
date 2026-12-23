import { spawn } from "node:child_process";
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export class ImageGenerationError extends Error {

  readonly stopped: boolean;
  constructor(message: string, stopped = false) {
    super(message);
    this.name = "ImageGenerationError";
    this.stopped = stopped;
  }
}

interface PipelineFacts {

  runtime: "mflux" | "diffusers";

  components: readonly string[];

  defaults: { steps: number; guidance: number; width: number; height: number };
}

export const IMAGE_PIPELINES = {

  Flux2KleinPipeline: {
    runtime: "mflux",
    components: ["transformer", "vae", "text_encoder", "tokenizer"],
    defaults: { steps: 4, guidance: 1, width: 1024, height: 1024 },
  },

  QwenImagePipeline: {
    runtime: "mflux",
    components: ["transformer", "vae", "text_encoder", "tokenizer"],
    defaults: { steps: 50, guidance: 4, width: 1328, height: 1328 },
  },

  StableDiffusionPipeline: {
    runtime: "diffusers",
    components: ["unet", "vae", "text_encoder", "tokenizer", "scheduler"],
    defaults: { steps: 50, guidance: 7.5, width: 512, height: 512 },
  },
} as const satisfies Record<string, PipelineFacts>;

export type ImagePipeline = keyof typeof IMAGE_PIPELINES;

const isPipeline = (name: unknown): name is ImagePipeline =>
  typeof name === "string" && Object.hasOwn(IMAGE_PIPELINES, name);

export interface ImageModelOnDisk {
  pipeline: ImagePipeline | null;

  declaredBy: string | null;

  missing: string[];
  because: string;
}

const readJson = async (path: string): Promise<Record<string, unknown> | null> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const present = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

async function componentGaps(directory: string, component: string): Promise<string[]> {
  const folder = join(directory, component);
  const names = await readdir(folder).catch(() => null);
  if (names === null) return [`${component}/`];
  if (component === "scheduler") {
    return (await present(join(folder, "scheduler_config.json"))) ? [] : [`${component}/scheduler_config.json`];
  }
  if (component === "tokenizer") {
    for (const name of ["tokenizer.json", "vocab.json", "tokenizer_config.json"]) {
      if (await present(join(folder, name))) return [];
    }
    return [`${component}/tokenizer.json`];
  }
  const gaps: string[] = [];
  if (!(await present(join(folder, "config.json")))) gaps.push(`${component}/config.json`);
  const indexes = names.filter((name) => name.endsWith(".safetensors.index.json"));
  if (indexes.length === 0) {
    const single = names.filter((name) => name.endsWith(".safetensors"));
    let opened = false;
    for (const name of single) {
      if (await present(join(folder, name))) { opened = true; break; }
    }
    if (!opened) gaps.push(`${component}/*.safetensors`);
    return gaps;
  }
  for (const index of indexes) {
    const map = (await readJson(join(folder, index)))?.["weight_map"];
    const shards = typeof map === "object" && map !== null ? [...new Set(Object.values(map).map(String))] : [];
    if (shards.length === 0) {
      gaps.push(`${component}/${index}`);
      continue;
    }
    for (const shard of shards) {
      if (!(await present(join(folder, shard)))) gaps.push(`${component}/${shard}`);
    }
  }
  return gaps;
}

export async function inspectImageModel(directory: string): Promise<ImageModelOnDisk> {
  const index = await readJson(join(directory, "model_index.json"));
  let pipeline: ImagePipeline | null = null;
  let declaredBy: string | null = null;
  if (index !== null) {
    const named = index["_class_name"];
    if (!isPipeline(named)) {
      return {
        pipeline: null, declaredBy: "model_index.json", missing: [],
        because: `Its model_index.json names ${typeof named === "string" ? named : "no pipeline"}, which nothing here makes pictures with.`,
      };
    }

    if (named === "Flux2KleinPipeline" && index["is_distilled"] === false) {
      return {
        pipeline: null, declaredBy: "model_index.json", missing: [],
        because: "Its model_index.json declares an undistilled FLUX.2 klein base, and the settings here are the distilled model's.",
      };
    }
    pipeline = named;
    declaredBy = "model_index.json";
  } else {
    const transformer = await readJson(join(directory, "transformer", "config.json"));
    const encoder = await readJson(join(directory, "text_encoder", "config.json"));
    const architectures = Array.isArray(encoder?.["architectures"]) ? (encoder["architectures"] as unknown[]).map(String) : [];
    if (transformer?.["_class_name"] === "Flux2Transformer2DModel" && architectures.includes("Qwen3ForCausalLM")) {
      pipeline = "Flux2KleinPipeline";
      declaredBy = "transformer/config.json and text_encoder/config.json";
    } else {
      return {
        pipeline: null, declaredBy: null, missing: [],
        because: "It has no model_index.json, and its components do not say they are a pipeline anything here runs.",
      };
    }
  }
  const missing = (await Promise.all(IMAGE_PIPELINES[pipeline].components.map((c) => componentGaps(directory, c)))).flat();
  return {
    pipeline,
    declaredBy,
    missing,
    because: missing.length === 0
      ? `${pipeline}, as ${declaredBy} declares, with every file a picture reads.`
      : `${pipeline}, and ${missing.length === 1 ? "a file" : `${missing.length} files`} a picture reads ` +
        `${missing.length === 1 ? "is" : "are"} not there: ${missing.slice(0, 3).join(", ")}` +
        `${missing.length > 3 ? ` and ${missing.length - 3} more` : ""}.`,
  };
}

export const IMAGE_RUNNER = fileURLToPath(new URL("../../../tools/image/generate.py", import.meta.url));

export interface RuntimeProbe {
  python: string;

  packages: Record<string, string | null>;
}

const PROBE_TTL_MS = 10 * 60_000;

interface Probe {
  at: number;
  answer: Promise<RuntimeProbe>;

  known?: RuntimeProbe;
}

const probes = new Map<string, Probe>();

export async function probeRuntime(
  python: string,
  options: { wait?: boolean; script?: string } = {},
): Promise<RuntimeProbe | undefined> {
  let held = probes.get(python);
  if (held === undefined || Date.now() - held.at > PROBE_TTL_MS) {
    const previous = held?.known;
    const answer = runProbe(python, options.script ?? IMAGE_RUNNER);
    const probe: Probe = { at: Date.now(), answer, ...(previous ? { known: previous } : {}) };
    probes.set(python, probe);
    answer.then(
      (value) => { probe.known = value; },

      () => { if (probes.get(python) === probe) probes.delete(python); },
    );
    held = probe;
  }
  return options.wait === false ? held.known : held.answer;
}

export function forgetRuntimeProbes(): void {
  probes.clear();
}

function runProbe(python: string, script: string): Promise<RuntimeProbe> {
  return new Promise((resolve, reject) => {
    const child = spawn(python, [script, "--probe"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new ImageGenerationError(`${python} did not answer within ten seconds`)); }, 10_000);
    child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); });
    child.on("error", (error) => { clearTimeout(timer); reject(new ImageGenerationError(`${python} could not be started: ${error.message}`)); });
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const line = out.trim().split("\n").pop() ?? "";
        const parsed = JSON.parse(line) as { event?: unknown; packages?: unknown };
        if (parsed.event !== "probe" || typeof parsed.packages !== "object" || parsed.packages === null) throw new Error("no probe line");
        const packages = Object.fromEntries(
          Object.entries(parsed.packages as Record<string, unknown>).map(([name, version]) => [name, typeof version === "string" ? version : null]),
        );
        resolve({ python, packages });
      } catch {
        reject(new ImageGenerationError(`${python} did not say which packages it has`));
      }
    });
  });
}

export interface ImageRequest {
  pipeline: ImagePipeline;

  path: string;
  prompt: string;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  seed: number;

  output: string;
}

export type ImageProgress = { event: "loading" } | { event: "step"; step: number; of: number };

export interface ImageMade {
  width: number;
  height: number;
  seconds: number;
  loadSeconds: number | null;
  peakMemoryBytes: number | null;
  device: string | null;

  precision: string | null;

  runtime: Record<string, string>;

  pixelStddev: number[];

  notes: Record<string, string>;
}

export interface GenerateOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ImageProgress) => void;
  script?: string;
}

export type ImageGenerator = (python: string, request: ImageRequest, options?: GenerateOptions) => Promise<ImageMade>;

const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

export const generateImage: ImageGenerator = (python, request, options = {}) =>
  new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new ImageGenerationError("Stopped before it started.", true));
      return;
    }
    const child = spawn(python, [options.script ?? IMAGE_RUNNER], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        HF_HUB_OFFLINE: "1",
        TRANSFORMERS_OFFLINE: "1",
        HF_HUB_DISABLE_TELEMETRY: "1",
        TOKENIZERS_PARALLELISM: "false",
        PYTHONUNBUFFERED: "1",
      },
    });
    let made: ImageMade | null = null;
    let failure: string | null = null;

    let stderr = "";
    let stopped = false;
    let killer: NodeJS.Timeout | null = null;

    const stop = (): void => {
      stopped = true;
      child.kill("SIGTERM");
      killer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    };
    options.signal?.addEventListener("abort", stop, { once: true });

    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-4_000); });
    createInterface({ input: child.stdout }).on("line", (line) => {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (event["event"] === "loading") options.onProgress?.({ event: "loading" });
      else if (event["event"] === "step" && number(event["step"]) !== null && number(event["of"]) !== null) {
        options.onProgress?.({ event: "step", step: number(event["step"])!, of: number(event["of"])! });
      } else if (event["event"] === "failed") failure = typeof event["message"] === "string" ? event["message"] : "the runner failed";
      else if (event["event"] === "done") {
        const runtime = typeof event["runtime"] === "object" && event["runtime"] !== null
          ? Object.fromEntries(Object.entries(event["runtime"] as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"))
          : {};
        const width = number(event["width"]);
        const height = number(event["height"]);
        const seconds = number(event["seconds"]);
        if (width === null || height === null || seconds === null) {
          failure = "the runner said it was done without saying what it made";
          return;
        }
        made = {
          width,
          height,
          seconds,
          loadSeconds: number(event["load_seconds"]),
          peakMemoryBytes: number(event["peak_memory_bytes"]),
          device: typeof event["device"] === "string" ? event["device"] : null,
          precision: typeof event["precision"] === "string" ? event["precision"] : null,
          runtime,
          pixelStddev: Array.isArray(event["pixel_stddev"]) ? (event["pixel_stddev"] as unknown[]).flatMap((v) => number(v) ?? []) : [],
          notes: typeof event["safety_checker"] === "string" ? { safety_checker: event["safety_checker"] } : {},
        };
      }
    });

    child.on("error", (error) => {
      failure = `${python} could not be started: ${error.message}`;
    });
    child.on("close", (code) => {
      if (killer) clearTimeout(killer);
      options.signal?.removeEventListener("abort", stop);
      if (stopped) {
        reject(new ImageGenerationError("Stopped before the picture was finished.", true));
      } else if (made !== null && code === 0) {
        resolve(made);
      } else {
        const tail = stderr.trim().split("\n").filter(Boolean).pop();
        reject(new ImageGenerationError(failure ?? (tail ? `The runner stopped: ${tail}` : `The runner exited with code ${code}.`)));
      }
    });

    child.stdin.on("error", () => {   });
    child.stdin.end(JSON.stringify(request));
  });

export function imageRequest(pipeline: ImagePipeline, path: string, prompt: string, seed: number, output: string): ImageRequest {
  const { steps, guidance, width, height } = IMAGE_PIPELINES[pipeline].defaults;
  return { pipeline, path, prompt, width, height, steps, guidance, seed, output };
}
