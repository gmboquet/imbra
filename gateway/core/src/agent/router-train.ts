import { count, pluralise } from "../plural.js";
import type { DelegationTrace } from "./distillation.js";
import { REASK_SIMILARITY, similarity } from "./feedback.js";
import type { ModelClass } from "./tiers.js";

export type Embedder = (texts: string[]) => Promise<number[][]>;

export interface RouterExample {
  task: string;
  modelClass: ModelClass;

  delivered: boolean;

  features: number[];

  chosenBy?: "person" | "router" | "default";

  model?: string;

  attachments?: number;

  inferred?: boolean;
}

export function examplesFromTraces(traces: DelegationTrace[], forClass: ModelClass = "small"): RouterExample[] {
  return traces
    .filter((t) => t.modelClass === forClass && (t.outcome === "verified" || t.outcome === "unverified"))
    .map((t) => ({
      task: t.task,
      modelClass: t.modelClass,
      delivered: t.outcome === "verified",

      features: taskFeatures(t.task, {
        needs: t.context?.needs ?? 0,
        files: t.context?.files ?? 0,
        knowledge: t.context?.knowledge ?? 0,
        produces: t.artifacts?.length ?? 0,
      }),
    }));
}

export const MIN_EXAMPLES = 20;
export const MIN_PER_LABEL = 5;

export interface RouterModel {

  weights: number[];
  embeddingDim: number;
  featureDim: number;

  threshold: number;
  targetPrecision: number;
  trainedOn: number;
  forClass: ModelClass;

  boundTo?: string;
}

export type TrainOutcome =
  | { kind: "insufficient"; have: number; need: number; delivered: number; notDelivered: number; reason: string }

  | { kind: "useless"; evaluation: RouterEvaluation; reason: string }
  | { kind: "trained"; model: RouterModel; evaluation: RouterEvaluation };

export const MIN_ESCALATION_RECALL = 0.2;

export interface RouterEvaluation {

  heldOut: number;

  escalationRecall: number;

  escalationPrecision: number;

  baselines?: {

    alwaysEscalate: { recall: number; precision: number };

    neverEscalate: { recall: number; precision: number | null };
  };

  accuracy: number;

  missedBotches: number;

  protocol?: typeof ROUTER_PROTOCOL | typeof MESSAGE_ROUTER_PROTOCOL;

  folds?: number;

  unscored?: number;

  auc?: number;

  escalated?: number;

  chance?: number;

  recallInterval?: [number, number];
  precisionInterval?: [number, number];
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

function sigmoid(z: number): number {
  return 1 / (1 + Math.exp(-z));
}

function fitLogistic(X: number[][], y: number[], epochs = 300, lr = 0.5, l2 = 1e-2): number[] {
  const d = X[0]!.length;
  const w = new Array<number>(d).fill(0);
  const n = X.length;
  for (let e = 0; e < epochs; e++) {
    const grad = new Array<number>(d).fill(0);
    for (let i = 0; i < n; i++) {
      const p = sigmoid(dot(w, X[i]!));
      const err = p - y[i]!;
      for (let j = 0; j < d; j++) grad[j]! += (err * X[i]![j]!) / n;
    }
    for (let j = 0; j < d; j++) w[j] = w[j]! - lr * (grad[j]! + l2 * w[j]!);
  }
  return w;
}

export const ROUTER_PROTOCOL = "cross-validated-2";

export const MESSAGE_ROUTER_PROTOCOL = "cross-validated-3";

export function protocolFor(scope: RouterScope = "delegation"): typeof ROUTER_PROTOCOL | typeof MESSAGE_ROUTER_PROTOCOL {
  return scope === "message" ? MESSAGE_ROUTER_PROTOCOL : ROUTER_PROTOCOL;
}

export const ROUTER_SIGNIFICANCE = 0.1;

function sameQuestion(task: string): string {
  return task.trim().toLowerCase().replace(/\s+/g, " ");
}

function hashOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function questionKeys(tasks: readonly string[]): string[] {
  const texts = tasks.map(sameQuestion);
  const parent = tasks.map((_, i) => i);
  const root = (i: number): number => {
    let at = i;
    while (parent[at] !== at) at = parent[at]!;
    return at;
  };
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      const a = root(i);
      const b = root(j);
      if (a === b) continue;

      if (texts[i] === texts[j] || similarity(tasks[i]!, tasks[j]!) >= REASK_SIMILARITY) parent[Math.max(a, b)] = Math.min(a, b);
    }
  }
  return tasks.map((_, i) => texts[root(i)]!);
}

export function foldsFor(
  examples: readonly { task: string }[],
  k: number,
  keys: readonly string[] = questionKeys(examples.map((example) => example.task)),
): number[] {
  return keys.map((key) => hashOf(key) % k);
}

function thresholdFolds(examples: readonly { delivered: boolean }[], k: number, keys: readonly string[]): number[] {
  const groups = new Map<string, number[]>();
  keys.forEach((key, index) => {
    const members = groups.get(key);
    if (members) members.push(index);
    else groups.set(key, [index]);
  });
  const ordered = [...groups.entries()]
    .map(([key, members]) => ({
      members,
      missed: members.filter((i) => !examples[i]!.delivered).length * 2 > members.length,
      hash: hashOf(key),
    }))
    .sort((a, b) => Number(b.missed) - Number(a.missed) || a.hash - b.hash);
  const fold = new Array<number>(examples.length).fill(0);
  ordered.forEach((group, rank) => {
    for (const index of group.members) fold[index] = rank % k;
  });
  return fold;
}

function distinctQuestions(examples: readonly { delivered: boolean }[], delivered: boolean, keys: readonly string[]): number {
  return new Set(keys.filter((_, i) => examples[i]!.delivered === delivered)).size;
}

export function wilsonInterval(successes: number, trials: number): [number, number] {
  if (trials <= 0) return [0, 1];
  const z = 1.959964;
  const p = successes / trials;
  const denominator = 1 + (z * z) / trials;
  const centre = (p + (z * z) / (2 * trials)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / denominator;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

export function chanceOfAtLeast(hits: number, draws: number, botches: number, population: number): number {
  if (draws <= 0 || hits <= 0) return 1;
  const logFactorial = [0];
  for (let i = 1; i <= population; i++) logFactorial.push(logFactorial[i - 1]! + Math.log(i));
  const logChoose = (n: number, r: number): number =>
    r < 0 || r > n ? Number.NEGATIVE_INFINITY : logFactorial[n]! - logFactorial[r]! - logFactorial[n - r]!;
  const total = logChoose(population, draws);
  let tail = 0;
  for (let i = hits; i <= Math.min(draws, botches); i++) {
    tail += Math.exp(logChoose(botches, i) + logChoose(population - botches, draws - i) - total);
  }
  return Math.min(1, tail);
}

function trivialBaselines(delivered: readonly boolean[]): {
  alwaysEscalate: { recall: number; precision: number };
  neverEscalate: { recall: number; precision: number | null };
} {
  const botched = delivered.filter((d) => !d).length;
  return {
    alwaysEscalate: {
      recall: botched === 0 ? 1 : 1,
      precision: delivered.length === 0 ? 0 : botched / delivered.length,
    },
    neverEscalate: { recall: 0, precision: null },
  };
}

function chooseThreshold(scores: number[], delivered: boolean[], targetPrecision: number): number {

  const sorted = [...new Set(scores)].sort((a, b) => a - b);
  if (sorted.length === 0) return 0.5;
  const cutoffs: number[] = [];
  for (let i = 0; i < sorted.length - 1; i++) cutoffs.push((sorted[i]! + sorted[i + 1]!) / 2);
  cutoffs.push(Math.min(1, sorted[sorted.length - 1]! + 1e-6));
  let best = (sorted[0]! + 0) / 2;
  for (const t of cutoffs) {
    const escalated = scores.map((s) => s < t);
    const tp = escalated.filter((e, i) => e && !delivered[i]).length;
    const fp = escalated.filter((e, i) => e && delivered[i]).length;
    const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
    if (precision >= targetPrecision) best = t;
    else break;
  }
  return best;
}

export function evaluateRouter(model: RouterModel, X: number[][], delivered: boolean[]): RouterEvaluation {
  const scores = X.map((x) => sigmoid(dot(model.weights, x)));
  const escalated = scores.map((s) => s < model.threshold);
  const botches = delivered.filter((d) => !d).length;
  const tp = escalated.filter((e, i) => e && !delivered[i]).length;
  const fp = escalated.filter((e, i) => e && delivered[i]).length;
  const correct = escalated.filter((e, i) => e === !delivered[i]).length;
  return {
    heldOut: X.length,
    escalationRecall: botches === 0 ? 1 : tp / botches,
    escalationPrecision: tp + fp === 0 ? 1 : tp / (tp + fp),
    accuracy: X.length === 0 ? 0 : correct / X.length,
    missedBotches: botches - tp,
  };
}

function whyInsufficient(
  forClass: ModelClass,
  total: number,
  delivered: number,
  notDelivered: number,
  scope: RouterScope = "delegation",
): string {

  if (scope === "message") {
    const judged = (n: number): string => count(n, "judged run");
    if (delivered === 0 && notDelivered > 0) {
      return (notDelivered === 1 ? `the ${forClass} class missed its only judged run` : `the ${forClass} class missed all ${judged(notDelivered)}`) +
        ", so there is no answer of its to learn from. A router fitted on this could only ever say 'send it up'";
    }
    if (notDelivered === 0 && delivered > 0) {
      return (delivered === 1 ? `the ${forClass} class answered its only judged run` : `the ${forClass} class answered all ${judged(delivered)}`) +
        ", so there is no miss to learn from. A router fitted on this could only ever say 'do not escalate'";
    }
    if (total < MIN_EXAMPLES) return `${judged(total)}; need at least ${MIN_EXAMPLES}`;
    return `need at least ${MIN_PER_LABEL} of each outcome; have ${delivered} answered / ${notDelivered} not`;
  }
  if (delivered === 0 && notDelivered > 0) {
    return (
      `the ${forClass} rung has ${count(notDelivered, "checked piece")} on record and delivered none of ` +
      "them, so there is no positive class to learn. More traffic under the current escalation policy " +
      "will not supply one: work this rung might have managed is escalated away before it can try, so " +
      "failures accumulate and successes cannot. Give it work directly, or accept that escalation is " +
      "already the right answer here"
    );
  }
  if (notDelivered === 0 && delivered > 0) {
    return (
      `the ${forClass} rung delivered all ${count(delivered, "checked piece")}, so there is no negative ` +
      "class to learn from. A router fitted on this could only ever say 'do not escalate'"
    );
  }
  if (total < MIN_EXAMPLES) return `${count(total, "labelled trace")}; need at least ${MIN_EXAMPLES}`;
  return `need at least ${MIN_PER_LABEL} of each outcome; have ${delivered} delivered / ${notDelivered} not`;
}

const MAX_FOLDS = 5;

function fitWithThreshold(
  X: readonly number[][],
  examples: readonly RouterExample[],
  rows: readonly number[],
  targetPrecision: number,

  keys: readonly string[],
): { weights: number[]; threshold: number } {
  const y = (i: number): number => (examples[i]!.delivered ? 1 : 0);
  const weights = fitLogistic(rows.map((i) => X[i]!), rows.map(y));
  const own = rows.map((i) => examples[i]!);
  const ownKeys = rows.map((i) => keys[i]!);
  const k = Math.min(4, distinctQuestions(own, true, ownKeys), distinctQuestions(own, false, ownKeys));
  let scores = rows.map((i) => sigmoid(dot(weights, X[i]!)));
  if (k >= 2) {
    const fold = thresholdFolds(own, k, ownKeys);
    const inner = [...scores];
    for (let f = 0; f < k; f++) {
      const train = rows.filter((_, j) => fold[j] !== f);
      if (!train.some((i) => examples[i]!.delivered) || !train.some((i) => !examples[i]!.delivered)) continue;
      const w = fitLogistic(train.map((i) => X[i]!), train.map(y));
      rows.forEach((i, j) => {
        if (fold[j] === f) inner[j] = sigmoid(dot(w, X[i]!));
      });
    }
    scores = inner;
  }
  return { weights, threshold: chooseThreshold(scores, rows.map((i) => examples[i]!.delivered), targetPrecision) };
}

function crossValidated(
  escalated: readonly boolean[],
  scores: readonly number[],
  delivered: readonly boolean[],
  folds: number,
  protocol: typeof ROUTER_PROTOCOL | typeof MESSAGE_ROUTER_PROTOCOL = ROUTER_PROTOCOL,
  unscored = 0,
): RouterEvaluation {
  const botches = delivered.filter((d) => !d).length;
  const tp = escalated.filter((e, i) => e && !delivered[i]).length;
  const fp = escalated.filter((e, i) => e && delivered[i]).length;
  const correct = escalated.filter((e, i) => e === !delivered[i]).length;
  return {
    heldOut: delivered.length,
    escalationRecall: botches === 0 ? 1 : tp / botches,
    escalationPrecision: tp + fp === 0 ? 1 : tp / (tp + fp),
    accuracy: delivered.length === 0 ? 0 : correct / delivered.length,
    missedBotches: botches - tp,
    baselines: trivialBaselines(delivered),
    protocol,
    folds,
    ...(unscored > 0 ? { unscored } : {}),
    auc: areaUnderCurve(scores, delivered),
    escalated: tp + fp,
    chance: chanceOfAtLeast(tp, tp + fp, botches, delivered.length),
    recallInterval: wilsonInterval(tp, botches),
    precisionInterval: wilsonInterval(tp, tp + fp),
  };
}

export async function trainRouter(
  examples: RouterExample[],
  embed: Embedder,

  opts: { forClass?: ModelClass; targetPrecision?: number; boundTo?: string; scope?: RouterScope } = {},
): Promise<TrainOutcome> {
  const forClass = opts.forClass ?? "small";
  const targetPrecision = opts.targetPrecision ?? 0.8;
  const delivered = examples.filter((e) => e.delivered).length;
  const notDelivered = examples.length - delivered;
  if (examples.length < MIN_EXAMPLES || delivered < MIN_PER_LABEL || notDelivered < MIN_PER_LABEL) {
    return {
      kind: "insufficient",
      have: examples.length,
      need: MIN_EXAMPLES,
      delivered,
      notDelivered,
      reason: whyInsufficient(forClass, examples.length, delivered, notDelivered, opts.scope),
    };
  }

  const keys = questionKeys(examples.map((example) => example.task));
  const distinctMissed = distinctQuestions(examples, false, keys);
  const distinctDelivered = distinctQuestions(examples, true, keys);
  const folds = Math.min(MAX_FOLDS, distinctMissed, distinctDelivered);
  if (folds < 3) {
    return {
      kind: "insufficient",
      have: examples.length,
      need: MIN_EXAMPLES,
      delivered,
      notDelivered,
      reason:
        `the ${count(examples.length, opts.scope === "message" ? "judged run" : "labelled example")} are ` +
        `${count(distinctDelivered, "distinct question")} that ${opts.scope === "message" ? "were answered" : "delivered"} ` +
        `and ${distinctMissed} that missed, a question asked again in other words counting once; a router is tested ` +
        "on questions it was not fitted on, which needs at least 3 of each",
    };
  }

  const scored = examples.map((example) => example.inferred !== true);
  const unscored = scored.filter((s) => !s).length;
  if (unscored > 0) {
    const scoredMissed = new Set(keys.filter((_, i) => scored[i] && !examples[i]!.delivered)).size;
    const scoredDelivered = new Set(keys.filter((_, i) => scored[i] && examples[i]!.delivered)).size;
    if (Math.min(scoredMissed, scoredDelivered) < 3) {
      return {
        kind: "insufficient",
        have: examples.length,
        need: MIN_EXAMPLES,
        delivered,
        notDelivered,
        reason:
          `${unscored} of the ${count(examples.length, opts.scope === "message" ? "judged run" : "labelled example")} ` +
          `${unscored === 1 ? "was" : "were"} labelled only by the message after ${unscored === 1 ? "it" : "them"}, which a router is ` +
          `fitted on and not scored on; the rest are ${count(scoredDelivered, "distinct question")} answered and ${scoredMissed} ` +
          "missed, and a router is scored on at least 3 of each",
      };
    }
  }
  const protocol = protocolFor(opts.scope);
  const scoredOnly = <T>(values: readonly T[]): T[] => values.filter((_, i) => scored[i]);

  const featuresOnly = examples.map((e) => [...e.features, 1]);
  const candidates: Array<{ X: number[][]; embeddingDim: number }> = [
    { X: featuresOnly, embeddingDim: 0 },
  ];
  try {
    const vectors = await embed(examples.map((e) => `classification: ${e.task}`));
    if (vectors.length === examples.length && (vectors[0]?.length ?? 0) > 0) {
      candidates.push({
        X: examples.map((e, i) => {
          const v = vectors[i]!;
          const norm = Math.hypot(...v) || 1;
          return [...v.map((x) => x / norm), ...e.features, 1];
        }),
        embeddingDim: vectors[0]!.length,
      });
    }
  } catch {

  }

  const fold = foldsFor(examples, folds, keys);
  const labels = examples.map((e) => e.delivered);
  let best: { X: number[][]; embeddingDim: number; evaluation: RouterEvaluation } | undefined;
  for (const candidate of candidates) {
    const scores = new Array<number>(examples.length).fill(1);
    const escalated = new Array<boolean>(examples.length).fill(false);
    for (let f = 0; f < folds; f++) {
      const train = examples.map((_, i) => i).filter((i) => fold[i] !== f);

      if (!train.some((i) => labels[i]) || !train.some((i) => !labels[i])) continue;
      const fitted = fitWithThreshold(candidate.X, examples, train, targetPrecision, keys);
      examples.forEach((_, i) => {
        if (fold[i] !== f) return;
        scores[i] = sigmoid(dot(fitted.weights, candidate.X[i]!));
        escalated[i] = scores[i]! < fitted.threshold;
      });
    }
    const evaluation = crossValidated(scoredOnly(escalated), scoredOnly(scores), scoredOnly(labels), folds, protocol, unscored);
    if (best && (evaluation.auc ?? 0.5) <= (best.evaluation.auc ?? 0.5)) continue;
    best = { X: candidate.X, embeddingDim: candidate.embeddingDim, evaluation };
  }
  const chosen = best!;
  const evaluation = chosen.evaluation;

  const scoredOn = unscored > 0 ? " a person or the run itself labelled" : "";

  if (evaluation.escalationRecall < MIN_ESCALATION_RECALL) {
    const consulting = chosen.embeddingDim > 0
      ? "it would cost an embedding call per task"
      : `it would be consulted on every ${opts.scope === "message" ? "routed message" : "delegated piece"}`;
    return {
      kind: "useless",
      evaluation,
      reason:
        `escalation recall ${evaluation.escalationRecall.toFixed(2)} is below ${MIN_ESCALATION_RECALL}: ` +
        `of ${count(evaluation.heldOut, "held-out example")}${scoredOn} it let ${pluralise(evaluation.missedBotches, "botch", "botches")} through. ` +
        `Not saved — ${consulting} and change nothing.`,
    };
  }

  if ((evaluation.chance ?? 1) > ROUTER_SIGNIFICANCE) {
    const tp = Math.round(evaluation.escalationPrecision * (evaluation.escalated ?? 0));
    return {
      kind: "useless",
      evaluation,
      reason:
        `its ${count(evaluation.escalated ?? 0, "held-out escalation")} ${tp === 1 ? "was" : "were"} needed ${tp} ` +
        `${tp === 1 ? "time" : "times"}; escalating as many at random would have done as well ` +
        `${Math.round((evaluation.chance ?? 1) * 100)}% of the time. Not saved — it cannot be told from chance on ` +
        `${count(evaluation.heldOut, "example")}${scoredOn}.`,
    };
  }
  const final = fitWithThreshold(chosen.X, examples, examples.map((_, i) => i), targetPrecision, keys);
  const model: RouterModel = {
    weights: final.weights,
    embeddingDim: chosen.embeddingDim,
    featureDim: examples[0]!.features.length,
    threshold: final.threshold,
    targetPrecision,
    trainedOn: examples.length,
    forClass,
    ...(opts.boundTo ? { boundTo: opts.boundTo } : {}),
  };
  return { kind: "trained", model, evaluation };
}

export class RouterStaleError extends Error {}

export function areaUnderCurve(scores: readonly number[], delivered: readonly boolean[]): number {
  const positive = scores.filter((_, i) => delivered[i]);
  const negative = scores.filter((_, i) => !delivered[i]);
  if (positive.length === 0 || negative.length === 0) return 0.5;
  let wins = 0;
  for (const a of positive) for (const b of negative) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (positive.length * negative.length);
}

export async function routeTask(model: RouterModel, task: string, features: number[], embed: Embedder): Promise<{ score: number; escalate: boolean }> {

  if (model.featureDim !== features.length) {
    throw new RouterStaleError(
      `this router was fitted for ${model.featureDim} features and the runtime now presents ` +
        `${features.length}. Retrain it; scoring across the change would be meaningless.`,
    );
  }
  const x =
    model.embeddingDim === 0
      ? [...features, 1]
      : await (async () => {
          const [v] = await embed([`classification: ${task}`]);
          const norm = Math.hypot(...v!) || 1;
          return [...v!.map((n) => n / norm), ...features, 1];
        })();
  const score = sigmoid(dot(model.weights, x));
  return { score, escalate: score < model.threshold };
}

export function ollamaEmbedder(baseUrl = "http://127.0.0.1:11434", model = "nomic-embed-text"): Embedder {
  return async (texts) => {
    const out: number[][] = [];
    for (const prompt of texts) {
      const res = await fetch(`${baseUrl}/api/embeddings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, prompt }),
      });
      if (!res.ok) throw new Error(`embedding failed: ${res.status}`);
      out.push(((await res.json()) as { embedding: number[] }).embedding);
    }
    return out;
  };
}

export function renderTrainOutcome(o: TrainOutcome): string {

  if (o.kind === "useless") return [`Router not saved. ${o.reason}`, ...evaluationLines(o.evaluation)].join("\n");
  if (o.kind === "insufficient") {

    const oneSided = o.delivered === 0 || o.notDelivered === 0;
    const advice = oneSided ? "" : " Collect more traces; do not fit noise.";
    return `router: not trained — ${o.reason} (${o.delivered} delivered / ${o.notDelivered} not).${advice}`;
  }
  return [
    `router for ${o.model.forClass}: trained on ${o.model.trainedOn}, held out ${o.evaluation.heldOut}`,
    ...evaluationLines(o.evaluation, o.model.targetPrecision),
  ].join("\n");
}

function evaluationLines(e: RouterEvaluation, targetPrecision?: number): string[] {
  const interval = (range: [number, number] | undefined): string =>
    range ? `, 95% interval ${(range[0] * 100).toFixed(0)}–${(range[1] * 100).toFixed(0)}%` : "";
  return [
    ...(e.protocol === ROUTER_PROTOCOL || e.protocol === MESSAGE_ROUTER_PROTOCOL
      ? [`  cross-validated over ${e.folds} folds: each of the ${e.heldOut + (e.unscored ?? 0)} examples was held out once` +
          (e.unscored ? `, and the ${e.unscored} labelled only by the message after them were not scored` : "")]
      : []),
    `  escalation recall    ${(e.escalationRecall * 100).toFixed(0)}%   ← the number that matters${interval(e.recallInterval)}`,
    `  escalation precision ${(e.escalationPrecision * 100).toFixed(0)}%` +
      (targetPrecision !== undefined ? `   (target ${(targetPrecision * 100).toFixed(0)}%)` : "") +
      interval(e.precisionInterval),
    ...(e.chance !== undefined
      ? [`  as good by chance    ${(e.chance * 100).toFixed(1)}% of the time (escalating ${e.escalated} at random)`]
      : []),
    `  missed botches       ${e.missedBotches} of ${e.heldOut}`,
    `  accuracy             ${(e.accuracy * 100).toFixed(0)}%   (context only; never-escalate can score high here)`,

    ...(e.baselines
      ? [
          `  ─ against the policies that need no model ─`,
          `  always escalate      ${(e.baselines.alwaysEscalate.recall * 100).toFixed(0)}% recall at ` +
            `${(e.baselines.alwaysEscalate.precision * 100).toFixed(0)}% precision`,
          `  never escalate       0% recall (what no router at all does)`,
          e.escalationRecall < e.baselines.alwaysEscalate.recall
            ? `  → escalating everything catches more, at the cost of ` +
              `${(100 - e.baselines.alwaysEscalate.precision * 100).toFixed(0)}% wasted escalations. ` +
              `Whether this model earns its embedding call is a judgement about that trade.`
            : `  → this model beats both, which is the case it was fitted for.`,
        ]
      : []),
  ];
}

import { mkdir, readFile as readFileFs, rename as renameFs, writeFile as writeFileFs } from "node:fs/promises";
import { dirname, join as joinPath } from "node:path";

export type RouterScope = "delegation" | "message";

export function routerPath(workspaceRoot: string, forClass: ModelClass, scope: RouterScope = "delegation"): string {
  return joinPath(workspaceRoot, ".imbra-gateway", "routers", scope === "delegation" ? `${forClass}.json` : `${scope}-${forClass}.json`);
}

export async function saveRouter(workspaceRoot: string, model: RouterModel, evaluation: RouterEvaluation, scope: RouterScope = "delegation"): Promise<string> {
  const path = routerPath(workspaceRoot, model.forClass, scope);
  await mkdir(dirname(path), { recursive: true });
  await writeFileFs(`${path}.tmp`, JSON.stringify({ model, evaluation, savedAt: new Date().toISOString() }, null, 1), "utf8");
  await renameFs(`${path}.tmp`, path);
  return path;
}

export async function retireRouter(workspaceRoot: string, forClass: ModelClass, scope: RouterScope = "delegation"): Promise<boolean> {
  const path = routerPath(workspaceRoot, forClass, scope);
  try {
    await renameFs(path, path.replace(/\.json$/, ".retired.json"));
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

export async function loadRouter(
  workspaceRoot: string,
  forClass: ModelClass,
  scope: RouterScope = "delegation",
  opts: { legacy?: boolean } = {},
): Promise<{ model: RouterModel; evaluation: RouterEvaluation; savedAt?: string } | undefined> {
  try {
    const raw = JSON.parse(await readFileFs(routerPath(workspaceRoot, forClass, scope), "utf8")) as {
      model: RouterModel;
      evaluation: RouterEvaluation;
      savedAt?: string;
    };
    if (!raw.model || !Array.isArray(raw.model.weights)) return undefined;
    return opts.legacy || raw.evaluation?.protocol === protocolFor(scope) ? raw : undefined;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

export function taskFeatures(task: string, ctx: { needs: number; files: number; knowledge: number; produces: number }): number[] {
  const numbers = (task.match(/\d+(\.\d+)?/g) ?? []).length;
  const operators = (task.match(/[+\-*/%]|plus|minus|times|divided|percent|discount/gi) ?? []).length;
  return [

    ctx.needs / 4,
    ctx.files / 4,
    ctx.knowledge / 4,
    ctx.produces ? 1 : 0,

    Math.min(task.length / 400, 1),
    Math.min(numbers / 5, 1),
    Math.min(operators / 3, 1),
    /\bthen\b|\bafter\b|\bfirst\b|\bnext\b/i.test(task) ? 1 : 0,
    /json|comma separated|exactly|only|decimals|format/i.test(task) ? 1 : 0,
    /\bcount\b|how many/i.test(task) ? 1 : 0,
  ];
}

export function liveFeatures(task: string, ctx: { needs: number; files: number; knowledge: number; produces: number }): number[] {
  return taskFeatures(task, ctx);
}

export async function precheckEscalation(
  workspaceRoot: string,
  forClass: ModelClass,
  task: string,
  ctx: { needs: number; files: number; knowledge: number; produces: number },
  embed: Embedder,
): Promise<{ escalate: boolean; score: number; threshold: number; trainedOn: number } | undefined> {
  const loaded = await loadRouter(workspaceRoot, forClass);
  if (!loaded) return undefined;
  try {
    const { score, escalate } = await routeTask(loaded.model, task, liveFeatures(task, ctx), embed);
    return { escalate, score, threshold: loaded.model.threshold, trainedOn: loaded.model.trainedOn };
  } catch {
    return undefined;
  }
}
