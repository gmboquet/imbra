import { readFileSync } from "node:fs";
import { globalConfigPath } from "../config.js";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Example, TrainingRecipe } from "./training.js";

export const TRAINER_PYTHON_ENV = "IMBRA_GATEWAY_TRAINER_PYTHON";
export const TRAINER_SCRIPT_ENV = "IMBRA_GATEWAY_TRAINER";

export function nominatedTrainer(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): { python: string; script: string } | null {
  const python = (env[TRAINER_PYTHON_ENV] ?? "").trim();
  const script = (env[TRAINER_SCRIPT_ENV] ?? "").trim();
  if (python && script) return { python, script };
  try {
    const raw = JSON.parse(readFileSync(globalConfigPath(home), "utf8")) as { trainer?: { python?: unknown; script?: unknown } };
    const configured = raw?.trainer;
    if (configured && typeof configured.python === "string" && typeof configured.script === "string" &&
        configured.python.trim() && configured.script.trim()) {
      return { python: configured.python.trim(), script: configured.script.trim() };
    }
  } catch {

  }
  return null;
}

export interface TrainRequest {
  recipe: TrainingRecipe;
  examples: Example[];

  outputDir: string;

  timeoutMs?: number;

  onProgress?: (line: string) => void;

  signal?: AbortSignal;
}

export interface TrainResult {

  artifact: string;

  metric: number;

  examplesUsed: number;

  heldOut?: number;

  heldOutDigests?: string[];

  trainedDigests?: string[];

  rowScores?: Record<string, number>;

  notes?: string;
}

export class TrainerUnavailable extends Error {}

export const NO_TRAINER = "no trainer configured";
export class TrainerFailed extends Error {}

export function corpusJsonl(examples: Example[]): string {
  return examples
    .map((e) =>
      JSON.stringify({
        input: e.input,
        output: e.output,
        label: e.label,
        persona: e.persona,
        model_class: e.modelClass,
        evidence: e.evidence,
        dispatch: e.dispatch ?? null,

        ...(e.holdOut ? { hold_out: true } : {}),
      }),
    )
    .join("\n");
}

function trainerCommand(): { python: string; script: string } {
  const nominated = nominatedTrainer();
  const python = nominated?.python;
  const script = nominated?.script;
  if (!python || !script) {
    throw new TrainerUnavailable(
      `${NO_TRAINER}: set ${TRAINER_PYTHON_ENV} to an interpreter with your training stack ` +
        `installed and ${TRAINER_SCRIPT_ENV} to the script that runs a job. Until then this workspace ` +
        `can select examples, judge promotions and import corpora — it just cannot fit a model.`,
    );
  }
  return { python, script };
}

export function whyItFailed(
  message: string,
  stderr: string | undefined,
  ended?: { killed?: boolean; signal?: string | null; code?: number | string | null },
): string {

  const signal = ended?.signal ?? undefined;
  if (ended?.killed === true || signal) {
    const why = signal === "SIGKILL"
      ? "killed by the system, which on a fit this size is almost always memory"
      : signal === "SIGTERM"
        ? "stopped, either by the timeout above or by somebody"
        : `stopped by ${signal ?? "a signal"}`;
    const reached = lastStep(stderr ?? "");
    const lastSaid = reached === undefined ? "" : `\nIt had got as far as: ${reached}`;
    return `The trainer was ${why}.${lastSaid}`;
  }
  return whyItSaid(message, stderr);
}

function whyItSaid(message: string, stderr: string | undefined): string {
  const said = (stderr ?? "").trim();

  if (said === "") {
    const command = (message.split("\n")[0] ?? message).slice(0, 200);
    return `${command}\nIt exited without saying why. Check that the nominated interpreter can import its dependencies.`;
  }

  const spoken = readableLines(said).join("\n");
  const kept = spoken === "" ? said : spoken;
  return kept.length > FAILURE_TAIL ? `…${kept.slice(-FAILURE_TAIL)}` : kept;
}

function lastStep(output: string): string | undefined {
  return readableLines(output).at(-1);
}

function readableLines(output: string): string[] {
  return output
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !isProgress(line));
}

function isProgress(line: string): boolean {
  return /\d+%\|/.test(line) || /\d+(\.\d+)?\s?(it\/s|s\/it)\]/.test(line);
}

export const FAILURE_TAIL = 2_000;

function watchProgress(
  child: { stderr?: NodeJS.ReadableStream | null },
  onProgress: ((line: string) => void) | undefined,
): void {
  if (!onProgress || !child.stderr) return;
  let held = "";
  child.stderr.setEncoding?.("utf8");
  child.stderr.on("data", (chunk: string) => {
    held += chunk;
    const lines = held.split("\n");
    held = lines.pop() ?? "";
    for (const line of lines) {
      const said = line.trim();
      if (said === "") continue;
      try {
        onProgress(said);
      } catch {

      }
    }
  });
}

export async function runTraining(req: TrainRequest): Promise<TrainResult> {
  const { python, script } = trainerCommand();
  if (req.examples.length === 0) {
    throw new TrainerFailed("nothing to train on: the recipe's filter selected no verified examples");
  }

  const work = await mkdtemp(join(tmpdir(), "imbra-train-"));
  const corpusPath = join(work, "corpus.jsonl");
  const recipePath = join(work, "recipe.json");
  try {
    await writeFile(corpusPath, corpusJsonl(req.examples), "utf8");
    await writeFile(recipePath, JSON.stringify(req.recipe, null, 2), "utf8");
    await mkdir(req.outputDir, { recursive: true });

    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        python,
        [script, "--recipe", recipePath, "--corpus", corpusPath, "--out", req.outputDir],

        { timeout: req.timeoutMs ?? 60 * 60 * 1000, maxBuffer: 8 * 1024 * 1024, ...(req.signal ? { signal: req.signal } : {}) },
        (err, out, errOut) => {
          if (err) {
            const why = req.signal?.aborted
              ? abortedBecause(req.signal)
              : (err as NodeJS.ErrnoException).code === "ENOENT"
              ? `trainer "${python}" not found`
              : whyItFailed(err.message, errOut, err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null });
            reject(new TrainerFailed(why));
            return;
          }
          resolve(out);
        },
      );

      watchProgress(child, req.onProgress);
    });

    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
    } catch {
      throw new TrainerFailed(
        `the trainer exited cleanly but its output was not the expected JSON result:\n${stdout.slice(0, 500)}`,
      );
    }
    return readResult(parsed);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function measureBaseline(
  req: Omit<TrainRequest, "outputDir"> & {

    adapter?: string;
  },
): Promise<TrainResult> {
  const { python, script } = trainerCommand();
  const work = await mkdtemp(join(tmpdir(), "imbra-baseline-"));
  const corpusPath = join(work, "corpus.jsonl");
  const recipePath = join(work, "recipe.json");
  try {
    await writeFile(corpusPath, corpusJsonl(req.examples), "utf8");
    await writeFile(recipePath, JSON.stringify(req.recipe, null, 2), "utf8");
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        python,
        [
          script, "--recipe", recipePath, "--corpus", corpusPath, "--out", work,
          ...(req.adapter ? ["--score-adapter", req.adapter] : ["--baseline"]),
        ],
        { timeout: req.timeoutMs ?? 30 * 60 * 1000, maxBuffer: 8 * 1024 * 1024, ...(req.signal ? { signal: req.signal } : {}) },
        (err, out, errOut) => {
          if (err) {
            reject(new TrainerFailed(req.signal?.aborted
              ? abortedBecause(req.signal)
              : whyItFailed(err.message, errOut, err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null })));
            return;
          }
          resolve(out);
        },
      );

      watchProgress(child, req.onProgress);
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
    } catch {
      throw new TrainerFailed(
        `the trainer could not score the base model:\n${stdout.slice(0, 500)}`,
      );
    }
    return readResult(parsed);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

function abortedBecause(signal: AbortSignal): string {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "the fit was stopped before it finished";
}

export function readResult(value: unknown): TrainResult {
  const v = value as Record<string, unknown>;
  const artifact = typeof v?.["artifact"] === "string" ? (v["artifact"] as string) : "";
  const metric = typeof v?.["metric"] === "number" ? (v["metric"] as number) : Number.NaN;
  const used = typeof v?.["examples_used"] === "number" ? (v["examples_used"] as number) : Number.NaN;
  if (!artifact) throw new TrainerFailed("the trainer reported no artifact path");
  if (!Number.isFinite(metric)) throw new TrainerFailed("the trainer reported no numeric metric to judge it by");
  if (!Number.isFinite(used) || used < 0) throw new TrainerFailed("the trainer reported no example count");

  const heldOut = typeof v?.["held_out"] === "number" ? (v["held_out"] as number) : Number.NaN;
  const heldOutDigests = Array.isArray(v["held_out_digests"])
    ? (v["held_out_digests"] as unknown[]).filter((d): d is string => typeof d === "string" && d.trim() !== "")
    : [];
  const trainedDigests = Array.isArray(v["trained_digests"])
    ? (v["trained_digests"] as unknown[]).filter((d): d is string => typeof d === "string" && d.trim() !== "")
    : [];

  const rows = v["row_scores"];
  const rowScores =
    rows && typeof rows === "object" && !Array.isArray(rows) &&
    Object.values(rows as Record<string, unknown>).every((x) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1)
      ? (rows as Record<string, number>)
      : undefined;
  return {
    artifact,
    metric,
    examplesUsed: used,
    ...(Number.isFinite(heldOut) && heldOut > 0 ? { heldOut: Math.round(heldOut) } : {}),
    ...(heldOutDigests.length > 0 ? { heldOutDigests } : {}),
    ...(trainedDigests.length > 0 ? { trainedDigests } : {}),
    ...(rowScores && Object.keys(rowScores).length > 0 ? { rowScores } : {}),
    ...(typeof v["notes"] === "string" ? { notes: v["notes"] as string } : {}),
  };
}

export function trainerAvailable(): boolean {
  return nominatedTrainer() !== null;
}

export function adapterPath(root: string, recipeId: string): string {
  return join(root, ".imbra-gateway", "adapters", recipeId);
}

export async function writeManifest(outputDir: string, recipe: TrainingRecipe, result: TrainResult): Promise<void> {
  const path = join(outputDir, "manifest.json");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({ recipe, result, writtenAt: new Date().toISOString() }, null, 2),
    "utf8",
  );
}

export async function readManifest(outputDir: string): Promise<{ recipe: TrainingRecipe; result: TrainResult } | undefined> {
  try {
    return JSON.parse(await readFile(join(outputDir, "manifest.json"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}
