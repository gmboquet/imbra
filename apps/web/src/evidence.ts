import { asNumber, compare, fusePrecision, produced, type Check } from "./derivation.js";
import { canonicalNumber, numbersIn, type ToolCallEntry } from "./tool-call.js";
import { exponentIn, locale, type LocaleCode } from "./i18n.js";

/**
 * Combining independent estimates, shown as the operation it is.
 *
 * A distinct thing from the general computation panel, because this operation has a distinct failure
 * mode: it will happily produce a *confident* number out of sources that disagree. The posterior
 * variance falls as more estimates arrive whether or not they agree, so the one output a reader
 * naturally reads as a measure of confidence gets tighter exactly when it should not.
 *
 * Three things this model exists to keep visible.
 *
 * **The arithmetic.** The identity is four lines of algebra and reproduces the tool exactly in every
 * recorded run, so the view does it independently and reports whether the two agree. A panel that
 * simply reprints `fused_mean` has checked nothing.
 *
 * **The weights, as reported *and* as recomputed.** The tool surfaces `precision_weights` from an
 * upstream library, and in the reference run they are not normalised precisions: `1.8035` against
 * `0.0423` is a ratio of 42.6 where the precisions stand at 11.0. They also sum to 1.85 rather than
 * 1, and omit the prior entirely. Whatever the library means by them, a reader who assumes
 * "precision weighting" will misread the result — so both columns are carried and neither is
 * rendered under the other's name.
 *
 * **The abstain test.** The tool's own note says a fused number should not be used when the sources
 * disagree beyond their stated uncertainty. That makes it a rule, not a remark, and `usable` here is
 * what a view keys off so the number is not merely annotated but withheld.
 */

/* ------------------------------------------------------------------------------------- a source */

export interface Source {
  label: string;
  value: number;
  variance: number;
  /** √variance, the unit a reader can compare against a difference of means. */
  sigma: number;
  /** 1/variance. */
  precision: number;
  /** This source's share of the total precision: what "precision weighting" would actually mean. */
  recomputedWeight: number;
  /**
   * The weight the tool reported for it, or `null` when it reported none.
   *
   * Never filled in from the recomputed column. The whole point of carrying both is that in the
   * reference run they disagree.
   */
  reportedWeight: number | null;
  /** The prior is a source like any other; saying which one it is stops it reading as data. */
  isPrior: boolean;
  /**
   * The call whose result contains this value, when one does.
   *
   * Found by matching the literal number, which is a guess with a shelf life — `binding` says so.
   * The runtime records no dataflow into a tool's arguments, and inventing one here would put a
   * provenance arrow on screen that nothing measured.
   */
  fromCallID: string | null;
  modality: string | null;
}

/** How a source was tied to a call. `literal-match` is a guess; `none` is an honest failure. */
export type SourceBinding = "literal-match" | "none";

/* ---------------------------------------------------------------------------- the abstain test */

export interface AbstainTest {
  /** The widest disagreement between any two sources, in σ, as the tool measured it. */
  disagreementSigma: number | null;
  thresholdSigma: number | null;
  /** The tool's own verdict. `null` when it did not reach one. */
  abstained: boolean | null;
  /**
   * Whether a fused number may be shown at all.
   *
   * False when the tool abstained. The note says the number should not be used, which makes hiding
   * it the panel's job rather than the reader's — an annotated number is still a number somebody
   * copies.
   */
  usable: boolean;
  note: string | null;
}

export interface FlaggedPair {
  a: string;
  b: string;
  sigma: number | null;
}

/* ------------------------------------------------------------------------- the arithmetic, shown */

export interface FusionStep {
  /** What this line computes, in words. */
  name: string;
  /** The algebra, with the numbers in it. */
  expression: string;
  value: number;
}

/* ---------------------------------------------------------------------------------- one fusion */

/** Whether the reported weights are normalised precisions, and how it was determined. */
export type WeightVerdict = "match" | "differ" | "not-reported";

export interface Weights {
  /** A local formula comparison, not the producer's scientific verdict. */
  readonly scope: "local-diagnostic";
  verdict: WeightVerdict;
  /** What the reported weights add up to. Normalised weights add to 1; these add to 1.85. */
  reportedSum: number | null;
  /** Sources the tool reported no weight for. The prior, in the reference run. */
  unweighted: string[];
  /** What a reader must be told before reading either column. */
  why: string;
}

export interface Fusion {
  /** Scope of mean/variance, checks, steps and recomputed weights; reported fields stay separate. */
  readonly diagnosticScope: "local-diagnostic";
  callID: string;
  sequence: number;
  tool: string;
  sources: Source[];
  binding: SourceBinding;
  /** What the tool said. */
  reportedMean: number | null;
  reportedVariance: number | null;
  reportedSd: number | null;
  /** What this view computes from the same inputs. `null` when it cannot. */
  mean: number | null;
  variance: number | null;
  precisionTotal: number | null;
  meanCheck: Check;
  varianceCheck: Check;
  steps: FusionStep[];
  weights: Weights;
  abstain: AbstainTest;
  flaggedPairs: FlaggedPair[];
}

/* --------------------------------------------------------------------------------------- reading */

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const numbers = (value: unknown): number[] =>
  Array.isArray(value) ? value.flatMap((item) => (asNumber(item) === null ? [] : [asNumber(item)!])) : [];

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item : String(item))) : [];

/**
 * The tools this reads, by name.
 *
 * Recognition by name, because the contract carries no declaration of what a tool computes. Adding a
 * `derivation` block to the tool-call contract would replace this with something that cannot go
 * stale; until then, the guess is narrow and every panel says it is one.
 */
const FUSION_TOOLS = new Set(["fuse_estimates", "fuse_evidence", "combine_estimates"]);

/**
 * Strip the revision suffix a weight key carries.
 *
 * `computed_impoundment_2956m@1` names revision 1 of that claim. Matching on the whole key would
 * report every weight as belonging to no source, which reads as a tool that reported no weights —
 * the opposite of the finding.
 */
const weightLabel = (key: string): string => {
  const at = key.lastIndexOf("@");
  return at > 0 ? key.slice(0, at) : key;
};

function reportedWeights(result: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!isObject(result)) return out;
  const raw = result["precision_weights"] ?? result["weights"];
  if (!isObject(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    const weight = asNumber(value);
    if (weight !== null) out.set(weightLabel(key), weight);
  }
  return out;
}

/**
 * Which earlier call's result contains this number.
 *
 * The same literal match the answer's figures use, and with the same caveat: a number appearing in
 * two results binds to the first, and a number that was rounded on the way in binds to nothing. The
 * last call that produced it is preferred, because a value fused at step 92 came from the most
 * recent computation of it and not from a coincidence at step 4.
 */
function bindSource(
  value: number,
  before: readonly ToolCallEntry[],
): { callID: string; modality: string | null } | null {
  const wanted = canonicalNumber(value);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const call = before[i]!;
    if (!produced(call)) continue;
    if (numbersIn(call.result).has(wanted)) return { callID: call.callID, modality: call.modality };
  }
  return null;
}

/* -------------------------------------------------------------------------------------- the read */

export function fusionsIn(calls: readonly ToolCallEntry[]): Fusion[] {
  const out: Fusion[] = [];
  for (const [index, call] of calls.entries()) {
    if (!FUSION_TOOLS.has(call.tool)) continue;
    const fusion = readFusion(call, calls.slice(0, index));
    if (fusion !== null) out.push(fusion);
  }
  return out;
}

function readFusion(call: ToolCallEntry, before: readonly ToolCallEntry[]): Fusion | null {
  const args = call.args;
  const values = numbers(args["values"]);
  const variances = numbers(args["variances"]);
  if (values.length === 0 || variances.length !== values.length) return null;
  const labels = strings(args["labels"]);
  const priorMean = asNumber(args["prior_mean"]);
  const priorVariance = asNumber(args["prior_variance"]);
  const result = isObject(call.result) ? call.result : {};
  const weightsByLabel = reportedWeights(call.result);

  const fitted = fusePrecision(values, variances, priorMean, priorVariance);
  const total = fitted === null ? null : fitted.precisions.reduce((sum, p) => sum + p, 0);

  const rows: Array<{ label: string; value: number; variance: number; isPrior: boolean }> = values.map(
    (value, i) => ({
      label: labels[i] ?? `source ${i + 1}`,
      value,
      variance: variances[i]!,
      isPrior: false,
    }),
  );
  if (priorMean !== null && priorVariance !== null && priorVariance > 0) {
    rows.push({ label: "prior", value: priorMean, variance: priorVariance, isPrior: true });
  }

  let bound = 0;
  const sources: Source[] = rows.map((row) => {
    const precision = row.variance > 0 ? 1 / row.variance : 0;
    // The prior is not something a call returned, so it is not searched for one.
    const from = row.isPrior ? null : bindSource(row.value, before);
    if (from !== null) bound += 1;
    return {
      label: row.label,
      value: row.value,
      variance: row.variance,
      sigma: Math.sqrt(Math.max(row.variance, 0)),
      precision,
      recomputedWeight: total !== null && total > 0 ? precision / total : 0,
      reportedWeight: weightsByLabel.get(row.label) ?? null,
      isPrior: row.isPrior,
      fromCallID: from?.callID ?? null,
      modality: from?.modality ?? null,
    };
  });

  const reportedMean = asNumber(result["fused_mean"]);
  const reportedVariance = asNumber(result["fused_variance"]);

  return {
    diagnosticScope: "local-diagnostic",
    callID: call.callID,
    sequence: call.sequence,
    tool: call.tool,
    sources,
    binding: bound > 0 ? "literal-match" : "none",
    reportedMean,
    reportedVariance,
    reportedSd: asNumber(result["fused_sd"]),
    mean: fitted?.mean ?? null,
    variance: fitted?.variance ?? null,
    precisionTotal: total,
    meanCheck: compare(reportedMean, fitted?.mean ?? null),
    varianceCheck: compare(reportedVariance, fitted?.variance ?? null),
    steps: stepsOf(sources, total, fitted?.mean ?? null, fitted?.variance ?? null),
    weights: judgeWeights(sources),
    abstain: readAbstain(result),
    flaggedPairs: readFlagged(result["flagged_pairs"]),
  };
}

/**
 * The algebra, with this call's numbers substituted in.
 *
 * Written out rather than summarised, because "fused" is not an operation a reader can check and
 * `Σπᵢxᵢ / Σπᵢ` is. Four lines is the whole of it; the panel that hides them is hiding nothing
 * complicated, only the part that could be disagreed with.
 */
function stepsOf(
  sources: readonly Source[],
  total: number | null,
  mean: number | null,
  variance: number | null,
): FusionStep[] {
  const steps: FusionStep[] = sources.map((source) => ({
    name: `precision · ${source.label}`,
    expression: `1 / ${short(source.variance)}`,
    value: source.precision,
  }));
  if (total !== null) {
    steps.push({
      name: "posterior precision",
      expression: `Σ πᵢ = ${sources.map((s) => short(s.precision)).join(" + ")}`,
      value: total,
    });
  }
  if (variance !== null && total !== null) {
    steps.push({ name: "posterior variance", expression: `1 / ${short(total)}`, value: variance });
  }
  if (mean !== null && total !== null) {
    steps.push({
      name: "posterior mean",
      expression: `(${sources.map((s) => `${short(s.precision)}·${short(s.value)}`).join(" + ")}) / ${short(total)}`,
      value: mean,
    });
  }
  return steps;
}

/**
 * Four significant figures, and exponent notation where a decimal expansion would be unreadable.
 *
 * In the reader's own decimal convention, with no grouping. The arithmetic on screen sits beside numbers
 * formatted for the reader, and a German reader was shown a variance of "10.000" two lines above
 * "(1.000e-4·769 + …) / 9.681e-4 = 683,813" — the same point meaning thousands in one place and a
 * decimal in the other.
 */
export function short(value: number, code: LocaleCode = locale()): string {
  if (!Number.isFinite(value)) return "—";
  const magnitude = Math.abs(value);
  if (magnitude !== 0 && (magnitude < 1e-3 || magnitude >= 1e7)) return exponentIn(value, code);
  const rounded = Number(value.toPrecision(4));
  try {
    return new Intl.NumberFormat(code, { maximumFractionDigits: 20, useGrouping: false }).format(rounded);
  } catch {
    return String(rounded);
  }
}

/* ------------------------------------------------------------------------------------- weights */

/**
 * Whether the reported weights are the normalised precisions a reader will assume they are.
 *
 * Three independent signals, and in the reference run all three fire: the ratios disagree (42.6
 * against 11.0), the reported weights sum to 1.85 rather than 1, and the prior — which carries a
 * quarter as much precision as the second source — is given no weight at all.
 */
function judgeWeights(sources: readonly Source[]): Weights {
  const reported = sources.filter((source) => source.reportedWeight !== null);
  const unweighted = sources.filter((source) => source.reportedWeight === null).map((s) => s.label);
  if (reported.length === 0) {
    return {
      scope: "local-diagnostic",
      verdict: "not-reported",
      reportedSum: null,
      unweighted,
      why: "This call reported no weights, so only the precision shares this view computed are shown.",
    };
  }
  const reportedSum = reported.reduce((sum, source) => sum + (source.reportedWeight ?? 0), 0);
  // Compared as shares of their own column, so the two are on the same footing before being judged.
  const differs = reported.some((source) => {
    const asShare = reportedSum > 0 ? (source.reportedWeight ?? 0) / reportedSum : 0;
    const mine = sources.reduce((sum, s) => sum + (s.reportedWeight === null ? 0 : s.recomputedWeight), 0);
    const share = mine > 0 ? source.recomputedWeight / mine : 0;
    return Math.abs(asShare - share) > 0.01;
  });
  return {
    scope: "local-diagnostic",
    verdict: differs ? "differ" : "match",
    reportedSum,
    unweighted,
    why: differs
      ? "The reported weights are not this view's normalised precisions. Both columns are shown as " +
        "they are; a reader assuming precision weighting would misread the reported one."
      : "The reported weights agree with normalised precisions, to within a hundredth.",
  };
}

/* ------------------------------------------------------------------------------- abstain, flagged */

function readAbstain(result: Record<string, unknown>): AbstainTest {
  const abstained = typeof result["abstained"] === "boolean" ? (result["abstained"] as boolean) : null;
  return {
    disagreementSigma: asNumber(result["max_pairwise_disagreement_sigma"]),
    thresholdSigma: asNumber(result["abstain_threshold_sigma"]),
    abstained,
    // Only an explicit abstention withholds the number. A tool that ran no test has not refused, and
    // suppressing its result would be this view inventing a verdict.
    usable: abstained !== true,
    note: typeof result["note"] === "string" ? (result["note"] as string) : null,
  };
}

function readFlagged(raw: unknown): FlaggedPair[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): FlaggedPair[] => {
    if (Array.isArray(entry) && entry.length >= 2) {
      return [{ a: String(entry[0]), b: String(entry[1]), sigma: asNumber(entry[2]) }];
    }
    if (!isObject(entry)) return [];
    const a = entry["a"] ?? entry["left"];
    const b = entry["b"] ?? entry["right"];
    if (a === undefined || b === undefined) return [];
    return [{ a: String(a), b: String(b), sigma: asNumber(entry["sigma"] ?? entry["disagreement_sigma"]) }];
  });
}

/* ------------------------------------------------------------------------------------- what-if */

export interface WhatIf {
  readonly scope: "local-diagnostic";
  mean: number | null;
  variance: number | null;
  /** Which sources were changed, and from what. So the reader can see what they did. */
  changed: Array<{ label: string; from: number; to: number }>;
  /**
   * Always true, and read by the view.
   *
   * A what-if is not a result. It is not citable, it does not replace the recorded number, and it
   * carries this flag so that no code path can render it as though the tool had produced it.
   */
  hypothetical: true;
}

/**
 * The posterior under variances somebody typed, beside the one the tool recorded.
 *
 * Never over it. Editing a variance is how a reader asks "how much of this conclusion is the second
 * source?", and the answer is only worth anything if the recorded result is still on screen to
 * compare against.
 */
export function whatIf(fusion: Fusion, overrides: ReadonlyMap<string, number>): WhatIf {
  const changed: Array<{ label: string; from: number; to: number }> = [];
  const values: number[] = [];
  const variances: number[] = [];
  let priorMean: number | null = null;
  let priorVariance: number | null = null;
  for (const source of fusion.sources) {
    const override = overrides.get(source.label);
    const variance = override !== undefined && override > 0 ? override : source.variance;
    if (variance !== source.variance) changed.push({ label: source.label, from: source.variance, to: variance });
    if (source.isPrior) {
      priorMean = source.value;
      priorVariance = variance;
    } else {
      values.push(source.value);
      variances.push(variance);
    }
  }
  const fitted = fusePrecision(values, variances, priorMean, priorVariance);
  return {
    scope: "local-diagnostic",
    mean: fitted?.mean ?? null,
    variance: fitted?.variance ?? null,
    changed,
    hypothetical: true,
  };
}
