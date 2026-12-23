import { createHash } from "node:crypto";
import type { DispatchRecord } from "../types.js";
import type { DelegationTrace } from "./distillation.js";
import type { ModelClass } from "./tiers.js";

export type Scope = "private" | "shareable";

export interface Example {
  input: string;
  output: string;

  label: "verified";

  evidence: Array<{ path: string; state: string }>;
  modelClass: ModelClass;
  persona: string;
  scope: Scope;

  dispatch?: DispatchRecord;

  holdOut?: boolean;
}

export function digestOfExample(example: Pick<Example, "input" | "output">): string {
  return `sha256:${createHash("sha256").update(`${example.input}\u0000${example.output}`, "utf8").digest("hex")}`;
}

export interface DataFilter {
  scopes: Scope[];
  personas?: string[];
  classes?: ModelClass[];

  since?: string;
}

export interface TrainingRecipe {
  id: string;
  base: { provider: string; model: string; version?: string };

  method: "lora" | "sft";
  hyperparameters: Record<string, number | string>;
  dataFilter: DataFilter;
  evalSet: { id: string; metric: string };
  createdAt: string;
}

export function selectExamples(traces: DelegationTrace[], filter: DataFilter, scopeOf: (t: DelegationTrace) => Scope): Example[] {
  const out: Example[] = [];
  for (const t of traces) {
    if (t.outcome !== "verified") continue;
    if (!t.output) continue;
    const scope = scopeOf(t);
    if (!filter.scopes.includes(scope)) continue;
    if (filter.personas && !filter.personas.includes(t.persona)) continue;
    if (filter.classes && !filter.classes.includes(t.modelClass)) continue;
    if (filter.since && t.recordedAt < filter.since) continue;
    out.push({
      input: t.task,
      output: t.output,
      label: "verified",
      evidence: t.artifacts ?? [],
      modelClass: t.modelClass,
      persona: t.persona,
      scope,
      ...(t.dispatch ? { dispatch: t.dispatch } : {}),
    });
  }
  return out;
}

export interface Evaluation {
  metric: string;
  value: number;

  n: number;
}

export interface PromotionDecision {
  promote: boolean;
  reason: string;
}

export function shouldPromote(
  candidate: Evaluation | undefined,
  incumbent: Evaluation | undefined,
  opts: {
    minEval?: number;

    paired?: { candidate: Readonly<Record<string, number>>; incumbent: Readonly<Record<string, number>> };
  } = {},
): PromotionDecision {
  const minEval = opts.minEval ?? 20;
  if (!candidate) return { promote: false, reason: "the candidate was not evaluated" };
  if (candidate.n < minEval) {
    return { promote: false, reason: `held-out set is ${candidate.n}, below the minimum of ${minEval}` };
  }
  if (!incumbent) {
    return { promote: true, reason: `nothing is serving yet; ${candidate.metric} ${candidate.value} on ${candidate.n}` };
  }
  if (candidate.metric !== incumbent.metric) {
    return { promote: false, reason: `measured on ${candidate.metric}, incumbent on ${incumbent.metric} — not comparable` };
  }
  const paired = opts.paired ? pairedComparison(opts.paired.candidate, opts.paired.incumbent) : undefined;
  if (paired && paired.shared >= minEval) {
    const tally = `${paired.better} held-out examples went its way and ${paired.worse} the incumbent's, of ${paired.shared} scored by both`;

    if (!(candidate.value > incumbent.value) || !(paired.chance <= PAIRED_SIGNIFICANCE)) {
      return {
        promote: false,
        reason:
          `${candidate.metric} ${candidate.value} against the incumbent's ${incumbent.value}: ${tally}, which a coin ` +
          `would match ${(paired.chance * 100).toFixed(1)}% of the time. Not an improvement that can be told from chance.`,
      };
    }
    return {
      promote: true,
      reason: `${candidate.metric} ${candidate.value} beats the incumbent's ${incumbent.value}: ${tally} ` +
        `(a coin would do that ${(paired.chance * 100).toFixed(1)}% of the time)`,
    };
  }
  if (candidate.value > incumbent.value) {

    const rates =
      candidate.value >= 0 && candidate.value <= 1 && incumbent.value >= 0 && incumbent.value <= 1;
    const noise = rates
      ? Math.sqrt(
          (candidate.value * (1 - candidate.value)) / Math.max(1, candidate.n) +
            (incumbent.value * (1 - incumbent.value)) / Math.max(1, incumbent.n),
        )
      : 0;
    const margin = candidate.value - incumbent.value;
    if (margin <= noise) {
      return {
        promote: false,
        reason:
          `${candidate.metric} ${candidate.value} is above the incumbent's ${incumbent.value} by ` +
          `${margin.toFixed(4)}, which is within the ${noise.toFixed(4)} these two scores are ` +
          `uncertain to on ${candidate.n}. Not an improvement that can be told from a resample.`,
      };
    }
    return {
      promote: true,
      reason: `${candidate.metric} ${candidate.value} beats the incumbent's ${incumbent.value} on ${candidate.n}`,
    };
  }
  return {
    promote: false,
    reason: `${candidate.metric} ${candidate.value} does not beat the incumbent's ${incumbent.value}`,
  };
}

export const PAIRED_SIGNIFICANCE = 0.05;

export function pairedComparison(
  candidate: Readonly<Record<string, number>>,
  incumbent: Readonly<Record<string, number>>,
): { shared: number; better: number; worse: number; chance: number } {
  let shared = 0;
  let better = 0;
  let worse = 0;
  for (const [digest, score] of Object.entries(candidate)) {
    const other = incumbent[digest];
    if (other === undefined || !Number.isFinite(other) || !Number.isFinite(score)) continue;
    shared += 1;
    if (score > other + 1e-9) better += 1;
    else if (score < other - 1e-9) worse += 1;
  }
  const flips = better + worse;
  let chance = 1;
  if (flips > 0) {

    let logChoose = 0;
    const terms: number[] = [];
    for (let k = 0; k <= flips; k++) {
      if (k > 0) logChoose += Math.log(flips - k + 1) - Math.log(k);
      if (k >= better) terms.push(logChoose - flips * Math.LN2);
    }
    chance = Math.min(1, terms.reduce((sum, term) => sum + Math.exp(term), 0));
  }
  return { shared, better, worse, chance };
}

export interface TrainingJob {
  id: string;
  recipe: TrainingRecipe;

  target: "local" | "remote";
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";

  costEstimate?: { currency: string; amount: number };
  confirmedAt?: string;
  evaluation?: Evaluation;

  decision?: { promote: boolean; reason: string; comparedTo?: Evaluation };

  qualification?: {

    corpusDigests: string[];

    heldOutDigests: string[];

    trainedDigests?: string[];

    heldOut: number;

    population: Record<string, string>;
  };

  nominatedFor?: { persona: string; modelClass: string; corpusDigest: string };
  startedAt?: string;
  endedAt?: string;
  error?: string;

  pid?: number;

  trigger?: "person" | "automatic";

  notes?: string;
}

export function requiresConfirmation(job: TrainingJob): string | undefined {
  if (job.target !== "remote") return undefined;
  if (!job.costEstimate) return "a remote job needs a cost estimate before it starts";
  if (!job.confirmedAt) return `a remote job needs explicit confirmation of ${job.costEstimate.currency} ${job.costEstimate.amount}`;
  return undefined;
}

export interface Bundle {
  recipe: TrainingRecipe;
  examples: Example[];
  provenance: { workspace: string; exportedAt: string };
}

export interface ImportReport {
  accepted: Example[];

  rejected: Array<{ input: string; reason: string }>;
}

export async function importBundle(
  bundle: Bundle,
  recheck: (e: Example) => Promise<boolean>,
): Promise<ImportReport> {
  const accepted: Example[] = [];
  const rejected: Array<{ input: string; reason: string }> = [];
  for (const e of bundle.examples) {
    if (e.label !== "verified") {
      rejected.push({ input: e.input, reason: "not verified" });
      continue;
    }
    if (e.scope !== "shareable") {
      rejected.push({ input: e.input, reason: "not marked shareable" });
      continue;
    }
    if (e.evidence.length === 0) {
      rejected.push({ input: e.input, reason: "carries no evidence to re-check" });
      continue;
    }
    let ok = false;
    try {
      ok = await recheck(e);
    } catch {
      ok = false;
    }
    if (ok) accepted.push(e);
    else rejected.push({ input: e.input, reason: "evidence did not re-verify here" });
  }
  return { accepted, rejected };
}

export const TUNABLE: Record<string, { least: number; most: number; what: string }> = {
  iters: { least: 10, most: 5_000, what: "How many optimisation steps to take." },
  batch_size: { least: 1, most: 64, what: "How many examples go into each step." },
  num_layers: { least: 1, most: 64, what: "How many of the model's layers the adapter touches." },
  learning_rate: { least: 1e-6, most: 1e-2, what: "How far each step moves the weights." },
  seed: { least: 0, most: 2 ** 31 - 1, what: "What makes a run repeatable." },

  eval_max_tokens: {
    least: 16,
    most: 2_048,
    what:
      "How much the model may generate while being scored. Every held-out row is generated to this " +
      "length twice, so doubling it roughly doubles how long the gate takes.",
  },
};

export interface TuningRefusal {
  key: string;
  because: string;
}

export function readTuning(
  raw: unknown,
): { ok: true; hyperparameters: Record<string, number> } | { ok: false; refusals: TuningRefusal[] } {
  if (raw === undefined || raw === null) return { ok: true, hyperparameters: {} };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, refusals: [{ key: "hyperparameters", because: "must be an object of names to numbers" }] };
  }
  const refusals: TuningRefusal[] = [];
  const hyperparameters: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const bound = TUNABLE[key];
    if (!bound) {
      refusals.push({
        key,
        because: `is not something this can tune. Try one of: ${Object.keys(TUNABLE).join(", ")}.`,
      });
      continue;
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      refusals.push({ key, because: "must be a number" });
      continue;
    }
    if (value < bound.least || value > bound.most) {
      refusals.push({ key, because: `must be between ${bound.least} and ${bound.most}` });
      continue;
    }

    if (key !== "learning_rate" && !Number.isInteger(value)) {
      refusals.push({ key, because: "must be a whole number" });
      continue;
    }
    hyperparameters[key] = value;
  }
  return refusals.length > 0 ? { ok: false, refusals } : { ok: true, hyperparameters };
}
