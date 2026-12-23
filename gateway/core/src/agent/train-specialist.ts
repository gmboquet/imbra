import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { enoughToFit, formatterExamples } from "./formatter-corpus.js";
import {
  MIN_REASONED_EXAMPLES,
  REASONED_EVAL_TOKENS,
  reasonedExamples,
  whyNotReasoned,
} from "./reasoned-corpus.js";
import type { ToolCallExample } from "./tool-trace.js";
import type { CorrectedPage } from "./optical-training.js";
import { readerExamples, whyNotFittable } from "./reader-corpus.js";
import type { StyleCorpus } from "./style-corpus.js";
import { STYLE_EVAL_TOKENS, STYLE_METRIC, styleExamples, whyNotStyle } from "./style-examples.js";
import type { ModelClass } from "./tiers.js";
import { correctionExamples, whyNotFittable as whyNotCorrectable } from "./corrections-corpus.js";
import { adapterPath, measureBaseline, NO_TRAINER, runTraining, trainerAvailable, TrainerUnavailable } from "./train-run.js";
import type { DataFilter, Evaluation, Example, TrainingJob, TrainingRecipe } from "./training.js";
import { digestOfExample } from "./training.js";
import { requiresConfirmation, shouldPromote } from "./training.js";
import type { Incumbent, JobStore } from "./training-jobs.js";

export type SpecialistOutcome = {
  job: TrainingJob;

  decision?: { promote: boolean; reason: string };

  serving?: Incumbent;
};

export interface TrainSpecialistOptions {

  kind?: "formatter" | "reasoner" | "reader" | "identity" | "style";

  specialist: string;

  calls: readonly ToolCallExample[];

  imported?: readonly Example[];

  corrections?: readonly import("./corrections.js").Correction[];

  pages?: readonly CorrectedPage[];

  style?: StyleCorpus;

  classOf?: (provider: string | null, model: string | null) => ModelClass | undefined;
  base: { provider: string; model: string; version?: string };
  jobs: JobStore;

  adapterRoot: string;
  hyperparameters?: Record<string, number | string>;
  target?: "local" | "remote";
  costEstimate?: { currency: string; amount: number };
  confirmedAt?: string;
  timeoutMs?: number;

  nominatedFor?: { persona: string; modelClass: string; corpusDigest: string };

  onProgress?: (line: string) => void;

  signal?: AbortSignal;

  trigger?: "person" | "automatic";
  now?: () => Date;
}

export function reasonerRecipe(
  base: { provider: string; model: string; version?: string },
  hyperparameters: Record<string, number | string> = {},
  at = new Date(),
): TrainingRecipe {
  return {
    id: `tool-call-reasoner-${at.toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`,
    base,
    method: "lora",
    hyperparameters: {
      seed: 7,
      iters: 300,
      batch_size: 4,
      num_layers: 8,

      learning_rate: 0.00002,

      eval_max_tokens: REASONED_EVAL_TOKENS,
      ...hyperparameters,
    },

    dataFilter: { scopes: ["private", "shareable"] },
    evalSet: {
      id: "held-out-20pct",

      metric: "well-formed call naming the right tool, after a reason",
    },
    createdAt: at.toISOString(),
  };
}

export function readerRecipe(
  base: { provider: string; model: string; version?: string },
  hyperparameters: Record<string, number | string> = {},
  at = new Date(),
): TrainingRecipe {
  return {
    id: `page-reader-${at.toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`,
    base,
    method: "lora",
    hyperparameters: {
      seed: 7,
      iters: 200,
      batch_size: 1,
      num_layers: 8,
      learning_rate: 0.0001,
      eval_max_tokens: READER_EVAL_TOKENS,
      ...hyperparameters,
    },

    dataFilter: { scopes: ["private"] },

    evalSet: { id: "held-out-20pct", metric: "characters right on a held-out page" },
    createdAt: at.toISOString(),
  };
}

export function styleRecipe(
  base: { provider: string; model: string; version?: string },
  hyperparameters: Record<string, number | string> = {},
  at = new Date(),
): TrainingRecipe {
  return {
    id: `reply-style-${at.toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`,
    base,
    method: "lora",
    hyperparameters: {
      seed: 7,
      iters: 200,
      batch_size: 1,
      num_layers: 8,
      learning_rate: 0.0001,
      eval_max_tokens: STYLE_EVAL_TOKENS,
      ...hyperparameters,
    },
    dataFilter: { scopes: ["private"] },

    evalSet: { id: "held-out-20pct", metric: STYLE_METRIC },
    createdAt: at.toISOString(),
  };
}

export const READER_EVAL_TOKENS = 2_048;

export function formatterRecipe(
  base: { provider: string; model: string; version?: string },
  hyperparameters: Record<string, number | string> = {},
  at = new Date(),
): TrainingRecipe {
  return {
    id: `tool-call-formatter-${at.toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`,
    base,
    method: "lora",
    hyperparameters: { seed: 7, iters: 200, batch_size: 4, num_layers: 8, learning_rate: 0.0001, ...hyperparameters },

    dataFilter: { scopes: ["private", "shareable"] },

    evalSet: { id: "held-out-20pct", metric: "well-formed call naming the right tool" },
    createdAt: at.toISOString(),
  };
}

export function corpusFor(
  kind: "formatter" | "reasoner" | "reader" | "identity" | "style",
  calls: readonly ToolCallExample[],
  imported: readonly Example[],

  filter?: DataFilter,
): Example[] {

  if (kind === "reader" || kind === "identity" || kind === "style") {
    return filter ? imported.filter((e) => withinFilter(e, filter)) : [...imported];
  }
  const built = kind === "reasoner" ? reasonedExamples(calls) : formatterExamples(calls);
  const here = new Set(built.map(identity));
  const borrowed = kind === "reasoner" ? [] : imported.filter((e) => !here.has(identity(e)));
  const all = [...built, ...borrowed];
  return filter ? all.filter((e) => withinFilter(e, filter)) : all;
}

function withinFilter(example: Example, filter: DataFilter): boolean {
  if (!filter.scopes.includes(example.scope)) return false;
  if (filter.personas && !filter.personas.includes(example.persona)) return false;
  if (filter.classes && !filter.classes.includes(example.modelClass)) return false;
  return true;
}

const identity = (e: Example): string => `${e.input}\u0000${e.output}`;

export async function trainToolCallFormatter(
  options: TrainSpecialistOptions,
): Promise<SpecialistOutcome> {
  const now = options.now ?? (() => new Date());
  const startedAt = now().toISOString();

  const kind = options.kind ?? "formatter";
  const recipe =
    kind === "reasoner"
      ? reasonerRecipe(options.base, options.hyperparameters ?? {}, now())
      : kind === "reader" || kind === "identity"

        ? readerRecipe(options.base, options.hyperparameters ?? {}, now())
        : kind === "style"
          ? styleRecipe(options.base, options.hyperparameters ?? {}, now())
          : formatterRecipe(options.base, options.hyperparameters ?? {}, now());
  const target = options.target ?? "local";

  const base: TrainingJob = {
    id: `job-${randomUUID()}`,
    recipe,
    target,
    status: "queued",
    ...(options.costEstimate ? { costEstimate: options.costEstimate } : {}),
    ...(options.confirmedAt ? { confirmedAt: options.confirmedAt } : {}),

    ...(options.nominatedFor ? { nominatedFor: options.nominatedFor } : {}),
    ...(options.trigger ? { trigger: options.trigger } : {}),
  };

  const fail = async (error: string): Promise<SpecialistOutcome> => {
    const job: TrainingJob = { ...base, status: "failed", startedAt, endedAt: now().toISOString(), error };
    await options.jobs.record(job);
    return { job };
  };

  const needsConfirming = requiresConfirmation(base);
  if (needsConfirming) return fail(needsConfirming);

  if (!trainerAvailable()) {
    return fail(
      new TrainerUnavailable(
        `${NO_TRAINER}: nominate an interpreter and a script before a specialist can be fitted`,
      ).message,
    );
  }

  const examples = corpusFor(
    kind,
    options.calls,
    kind === "reader"
      ? readerExamples(options.pages ?? [])
      : kind === "identity"

        ? correctionExamples(options.corrections ?? [])
        : kind === "style"

          ? (options.style ? styleExamples(options.style, options.classOf) : [])
          : (options.imported ?? []),
    recipe.dataFilter,
  );
  if (kind === "reasoner") {

    const thin = whyNotReasoned(options.calls, MIN_REASONED_EXAMPLES);
    if (thin) return fail(thin);
  }

  if (kind === "reader") {
    const pages = options.pages ?? [];
    const thin = whyNotFittable(pages, readerExamples(pages));
    if (thin) return fail(thin);
  }

  if (kind === "identity") {
    const thin = whyNotCorrectable(options.corrections ?? []);
    if (thin) return fail(thin);
  }

  if (kind === "style") {
    const thin = whyNotStyle(options.style);
    if (thin) return fail(thin);
  }

  if (kind !== "reader" && kind !== "identity" && kind !== "style") {
    const enough = enoughToFit(examples, options.calls.length);
    if (!enough.ok) return fail(enough.because);
  }

  await options.jobs.record({ ...base, status: "running", startedAt, pid: process.pid });

  const outputDir = join(options.adapterRoot, recipe.id);
  let candidate: Evaluation;
  let artifact: string;
  let notes: string | undefined;
  let heldOut: number;
  try {

    const incumbentRecord = await options.jobs.serving(options.specialist);

    const baseline = await measureBaseline({
      recipe,
      examples,
      ...(incumbentRecord?.adapter ? { adapter: incumbentRecord.adapter } : {}),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });

    const result = await runTraining({
      recipe,
      examples,
      outputDir,
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    artifact = result.artifact;
    notes = result.notes;

    heldOut = result.heldOut ?? Math.max(1, Math.round(examples.length * 0.2));
    candidate = { metric: recipe.evalSet.metric, value: result.metric, n: heldOut };

    const incumbent: Evaluation | undefined = baseline
      ? { metric: recipe.evalSet.metric, value: baseline.metric, n: baseline.heldOut ?? heldOut }
      : incumbentRecord?.evaluation;

    const decision = shouldPromote(
      candidate,
      incumbent,
      baseline?.rowScores && result.rowScores ? { paired: { candidate: result.rowScores, incumbent: baseline.rowScores } } : {},
    );
    const job: TrainingJob = {
      ...base,
      status: "succeeded",
      startedAt,
      endedAt: now().toISOString(),
      evaluation: candidate,

      decision: { promote: decision.promote, reason: decision.reason, ...(incumbent ? { comparedTo: incumbent } : {}) },

      qualification: {
        corpusDigests: examples.map(digestOfExample),
        heldOutDigests: result.heldOutDigests ?? [],
        ...(result.trainedDigests ? { trainedDigests: result.trainedDigests } : {}),
        heldOut,

        population: {
          corpus: recipe.id,
          scopes: [...new Set(examples.map((e) => e.scope))].sort().join(", ") || "unrecorded",
          personas: [...new Set(examples.map((e) => e.persona))].sort().slice(0, 8).join(", ") || "unrecorded",
        },
      },

      ...(notes ? { notes } : {}),
    };
    await options.jobs.record(job);

    if (!decision.promote) {

      return { job, decision, ...(incumbentRecord ? { serving: incumbentRecord } : {}) };
    }

    const promoted: Incumbent = {
      specialist: options.specialist,
      adapter: artifact,
      base: options.base.model,
      evaluation: candidate,
      promotedAt: now().toISOString(),
      recipeId: recipe.id,
    };

    await options.jobs.promote(promoted, incumbent);
    return { job, decision, serving: await options.jobs.serving(options.specialist) };
  } catch (error) {
    return fail(error instanceof Error ? error.message : "the trainer failed for an unrecorded reason");
  }
}

export { adapterPath };
