import { terms } from "./recall.js";
import type { ToolCallExample } from "./tool-trace.js";
import { count } from "../plural.js";
import { typedByAPerson } from "./harness-history.js";

export function rewardOf(example: ToolCallExample): number {

  if (example.approved === false) return 0;
  if (!example.wellFormed) return 0;
  return example.succeeded ? 1 : 0;
}

export interface Episode {

  features: string[];

  tool: string;

  reward: number;
  at: string;

  underPolicy?: boolean;
}

export function episodesOf(examples: readonly ToolCallExample[]): Episode[] {

  return examples
    .filter((e) => typedByAPerson(e.task))
    .map((e) => ({
      features: [...terms(e.task)],
      tool: e.tool,
      reward: rewardOf(e),
      at: e.recordedAt,
      ...(e.underPolicy === true ? { underPolicy: true } : {}),
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

export interface ToolPolicy {

  weights: Record<string, Record<string, number>>;

  bias: Record<string, number>;

  tools: string[];

  episodes: number;
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

function scoreWith(policy: ToolPolicy, tool: string, features: readonly string[]): number {
  const w = policy.weights[tool] ?? {};
  let z = policy.bias[tool] ?? 0;
  for (const f of features) z += w[f] ?? 0;
  return sigmoid(z);
}

export function valueOf(policy: ToolPolicy, features: readonly string[]): Array<{ tool: string; value: number }> {
  return policy.tools
    .map((tool) => ({ tool, value: scoreWith(policy, tool, features) }))
    .sort((a, b) => b.value - a.value || a.tool.localeCompare(b.tool));
}

export function chooseTool(policy: ToolPolicy, features: readonly string[]): string | undefined {
  return valueOf(policy, features)[0]?.tool;
}

export interface FitOptions {
  learningRate?: number;
  passes?: number;
}

export function fitToolPolicy(episodes: readonly Episode[], options: FitOptions = {}): ToolPolicy {
  const rate = options.learningRate ?? 0.2;
  const passes = options.passes ?? 8;
  const tools = [...new Set(episodes.map((e) => e.tool))].sort();
  const policy: ToolPolicy = {
    weights: Object.fromEntries(tools.map((t) => [t, {} as Record<string, number>])),
    bias: Object.fromEntries(tools.map((t) => [t, 0])),
    tools,
    episodes: episodes.length,
  };
  for (let pass = 0; pass < passes; pass++) {
    for (const episode of episodes) {
      const predicted = scoreWith(policy, episode.tool, episode.features);
      const error = episode.reward - predicted;
      policy.bias[episode.tool] = (policy.bias[episode.tool] ?? 0) + rate * error;
      const w = policy.weights[episode.tool]!;
      for (const f of episode.features) w[f] = (w[f] ?? 0) + rate * error;
    }
  }
  return policy;
}

export interface ReplayEstimate {

  matched: number;

  total: number;

  value: number | null;

  logged: number | null;

  coverage: number;

  verdict: string;
}

export const MIN_REPLAY_MATCHES = 20;

export function replayValue(policy: ToolPolicy, all: readonly Episode[]): ReplayEstimate {

  const setAside = all.filter((e) => e.underPolicy === true).length;
  const episodes = setAside === 0 ? all : all.filter((e) => e.underPolicy !== true);
  const matched = episodes.filter((e) => chooseTool(policy, e.features) === e.tool);
  const coverage = episodes.length === 0 ? 0 : matched.length / episodes.length;
  const aside = setAside === 0
    ? ""
    : ` ${count(setAside, "episode")} made under this policy's own ordering ${setAside === 1 ? "was" : "were"} ` +
      "set aside, because scoring a policy on the calls it influenced measures the influence.";
  const mean = (rows: readonly Episode[]) =>
    rows.length === 0 ? null : rows.reduce((a, e) => a + e.reward, 0) / rows.length;

  if (matched.length < MIN_REPLAY_MATCHES) {

    const shortfall = episodes.length < MIN_REPLAY_MATCHES * 3
      ? `Only ${count(episodes.length, "episode")} to draw on.`
      : `Coverage is ${Math.round(coverage * 100)}% over ${count(episodes.length, "episode")}: a ` +
        "deterministic policy rarely agrees with a log written by a model choosing, so more traffic " +
        "raises the count and leaves the rate where it is.";
    return {
      matched: matched.length,
      total: episodes.length,
      value: null,
      logged: null,
      coverage: Number(coverage.toFixed(3)),
      verdict:
        `The policy agreed with the log on ${count(matched.length, "episode")}, against the ` +
        `${MIN_REPLAY_MATCHES} needed. Nothing can be said about whether it is any better. ${shortfall}${aside}`,
    };
  }
  const value = mean(matched);
  const logged = mean(episodes);
  return {
    matched: matched.length,
    total: episodes.length,
    value: value === null ? null : Number(value.toFixed(3)),
    logged: logged === null ? null : Number(logged.toFixed(3)),
    coverage: Number(coverage.toFixed(3)),
    verdict:
      `On the ${Math.round(coverage * 100)}% of episodes where this policy would have done what was ` +
      `done, reward averaged ${value?.toFixed(3)} against ${logged?.toFixed(3)} across the whole log. ` +
      "The log was written by a model choosing, not by a random draw, so this is biased by however " +
      `that model's preferences differed from uniform, in a direction nobody here can measure.${aside}`,
  };
}

export function mayRoute(estimate: ReplayEstimate): { ok: boolean; because: string } {
  if (estimate.value === null || estimate.logged === null) {
    return { ok: false, because: estimate.verdict };
  }
  if (estimate.coverage < 0.2) {
    return {
      ok: false,
      because:
        `evaluated on ${Math.round(estimate.coverage * 100)}% of episodes, which is too thin a slice ` +
        "of the work it would be doing to say anything about the rest",
    };
  }
  if (estimate.value <= estimate.logged) {
    return {
      ok: false,
      because: `scored ${estimate.value} against the log's ${estimate.logged}, so it is not an improvement`,
    };
  }

  const spread = Math.sqrt(Math.max(0, estimate.value * (1 - estimate.value)) / Math.max(1, estimate.matched));
  const margin = estimate.value - estimate.logged;
  if (margin < 2 * spread) {
    return {
      ok: false,
      because:
        `scored ${estimate.value} against the log's ${estimate.logged}, a margin of ${margin.toFixed(4)} ` +
        `against a standard error of ${spread.toFixed(4)} on ${count(estimate.matched, "matched episode")}. ` +
        "A difference smaller than the uncertainty of the number it is read from is not an improvement, " +
        "it is the same number twice.",
    };
  }
  return {
    ok: true,
    because:
      `scored ${estimate.value} against the log's ${estimate.logged} on ${Math.round(estimate.coverage * 100)}% ` +
      "coverage, though that estimate carries the logging bias described above",
  };
}

export interface Headroom {

  failures: number;

  repeated: number;

  diverged: number;

  available: number;
  verdict: string;
}

export function headroomOf(policy: ToolPolicy, episodes: readonly Episode[]): Headroom {
  const failures = episodes.filter((e) => e.reward === 0);
  const repeated = failures.filter((e) => chooseTool(policy, e.features) === e.tool).length;
  const diverged = failures.length - repeated;
  const logged = episodes.length === 0 ? 1 : episodes.reduce((a, e) => a + e.reward, 0) / episodes.length;
  const available = Number((1 - logged).toFixed(4));

  if (episodes.length === 0) {
    return { failures: 0, repeated: 0, diverged: 0, available: 0, verdict: "No held-out episodes to look at." };
  }
  if (failures.length === 0) {
    return {
      failures: 0,
      repeated: 0,
      diverged: 0,
      available,
      verdict:
        "Every held-out call succeeded, so there is nothing here for a policy to improve on. That is a " +
        "fact about the log rather than about the policy.",
    };
  }
  return {
    failures: failures.length,
    repeated,
    diverged,
    available,
    verdict:
      `${count(failures.length, "held-out call")} failed, which is the whole of what a policy could ` +
      `win here — ${(available * 100).toFixed(1)} points on the mean. This one would have made the ` +
      `same choice on ${repeated} of them and a different one on ${diverged}. A different choice is ` +
      `the chance of doing better, not the fact of it: nothing observed what the other tool would ` +
      `have done, and this runtime does not guess at untaken branches.`,
  };
}

export interface PolicyEvaluation {
  policy: ToolPolicy;
  estimate: ReplayEstimate;

  headroom: Headroom;

  weighted: WeightedEstimate;

  trained: number;
  heldOut: number;
  verdict: { ok: boolean; because: string };
}

export function evaluateToolPolicy(
  episodes: readonly Episode[],
  options: FitOptions & { holdOut?: number } = {},
): PolicyEvaluation {
  const share = options.holdOut ?? 0.3;
  const ordered = [...episodes].sort((a, b) => a.at.localeCompare(b.at));
  const cut = Math.max(0, Math.floor(ordered.length * (1 - share)));
  const train = ordered.slice(0, cut);
  const test = ordered.slice(cut);
  const policy = fitToolPolicy(train, options);
  const estimate = replayValue(policy, test);
  const weighted = weightedValue(policy, test);
  return {
    policy,
    estimate,
    headroom: headroomOf(policy, test),
    weighted,
    trained: train.length,
    heldOut: test.length,

    verdict: mayRoute(estimate),
  };
}

export function probabilityOf(
  policy: ToolPolicy,
  features: readonly string[],
  tool: string,
  temperature = 0.5,
): number {
  const values = valueOf(policy, features);
  if (values.length === 0) return 0;
  const t = Math.max(1e-6, temperature);
  const scaled = values.map((v) => Math.exp(v.value / t));
  const total = scaled.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(total) || total <= 0) return 1 / values.length;
  const index = values.findIndex((v) => v.tool === tool);
  return index === -1 ? 0 : (scaled[index] as number) / total;
}

export interface WeightedEstimate {

  n: number;

  value: number | null;

  logged: number | null;

  agreement: number;
  verdict: string;
}

export function weightedValue(
  policy: ToolPolicy,
  episodes: readonly Episode[],
  temperature = 0.5,
): WeightedEstimate {
  if (episodes.length === 0) {
    return { n: 0, value: null, logged: null, agreement: 0, verdict: "No episodes to weigh." };
  }
  let weighted = 0;
  let mass = 0;
  let logged = 0;
  for (const episode of episodes) {
    const p = probabilityOf(policy, episode.features, episode.tool, temperature);
    weighted += p * episode.reward;
    mass += p;
    logged += episode.reward;
  }
  const value = mass === 0 ? null : weighted / mass;
  const loggedMean = logged / episodes.length;
  const agreement = mass / episodes.length;
  return {
    n: episodes.length,
    value: value === null ? null : Number(value.toFixed(3)),
    logged: Number(loggedMean.toFixed(3)),
    agreement: Number(agreement.toFixed(3)),
    verdict:
      value === null
        ? "This policy would have taken none of the logged actions, so the log says nothing about it."
        : `Weighting every episode by how likely this policy was to do what was done, reward averages ` +
          `${value.toFixed(3)} against the log's ${loggedMean.toFixed(3)} over ${count(episodes.length, "episode")}. ` +
          "It cannot credit the policy for actions nobody took, so where its improvement is in choosing " +
          "differently this understates it.",
  };
}
