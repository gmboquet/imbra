import { canonicalNumber, numbersIn, type ToolCallEntry } from "./tool-call.js";

/**
 * A recorded quantity and an independent local arithmetic diagnostic.
 *
 * Diagnostics have no scientific authority: this module reads call records, produces display models,
 * and never submits Data, Knowledge, qualifications or admission decisions. The recorded producer
 * result and producer holdout verdict remain separate from every locally recomputed number.
 *
 * Every panel before this one shows the number and hides the derivation. A run's findings are not
 * measurements — they are the output of an operator applied to operands that came from other calls —
 * and a reader who cannot see that has to take the number on trust. This reads the derivation back
 * out of the recorded call so it can be shown, and, where the operator is closed form, **recomputed**.
 *
 * The recomputation is not decoration. A panel wired to the wrong field is the dominant defect in
 * this codebase, and an independent arithmetic check is the only thing that catches it — so a
 * derivation the view can reproduce carries the residual, and one it cannot says `not independently
 * checked` rather than showing a tick it did not earn.
 *
 * **How derivations are found, stated because it will otherwise rot.** The contract does not carry
 * `derivation` on a call (§9.6 of the specification), so this recognises them by tool name against a
 * declared table. That is guesswork with a shelf life, and every derivation says which way it was
 * identified — `declared` when the runtime said so, `by-tool-name` when this table did.
 */

export type DerivationBasis = "declared" | "by-tool-name";

export interface Operand {
  label: string;
  /** The values, as numbers. A tool that returns a number as text is still returning a number. */
  values: number[];
  unit: string;
  /**
   * Which calls produced these values.
   *
   * The point of the panel: three arrival times that came from three separate waveform decodes on
   * three networks make the cross-modal join visible at the place it actually happens, which
   * execution-order adjacency can only approximate. Empty is not "none" — see `binding`.
   */
  fromCallIDs: string[];
  /**
   * How the operands were tied to calls: by matching the literal value, or not at all.
   *
   * The runtime records no dataflow into a tool's arguments, so this is a match and not a
   * declaration. A panel that drew these as provenance arrows without saying so would be asserting
   * something nobody measured.
   */
  binding: OperandBinding;
  /** The modality the producing calls agree on, or `null` when they do not or none was found. */
  modality: string | null;
  /**
   * How many calls could have produced this, when more than one could.
   *
   * `0` unless the binding is ambiguous. Carried instead of a list of candidate ids, because a list
   * on the page is a list a reader follows, and following it would mean treating four maybes as four
   * sources. A count says the true thing — that the value is not distinctive enough to place — in a
   * form nobody can mistake for provenance.
   */
  candidates: number;
}

/**
 * How an operand reached its calls.
 *
 * Four outcomes rather than found-or-not, because three of them are ways of *not* knowing and they
 * are not the same. `ambiguous` is the one that had to be added after looking at the panel: a
 * 168-point precipitation series of zeroes and tenths matched nine earlier weather calls, and the row
 * drew nine provenance arrows for a coincidence. A number that appears in half the run identifies
 * nothing, and saying so is the difference between a join and a guess.
 */
export type OperandBinding = "literal-match" | "ambiguous" | "partial" | "none";

/**
 * Whether the unit the operator implies is the unit the result is labelled with.
 *
 * Not a dimensional-analysis engine — a comparison between two strings, one composed from the
 * operands by the reader that knows the operator and one attached to the result. That is enough to
 * catch the failure it is for: a panel reading the wrong field, or an operand arriving in minutes
 * where the fit assumes seconds, which turns `km/s` into `km/min` and nothing else notices.
 */
export interface UnitCheck {
  /** A client diagnostic, never a scientific verdict or admission receipt. */
  readonly scope: "local-diagnostic";
  state: "balances" | "does-not-balance" | "not-checked";
  /** What the operands imply, when the operator has a unit algebra worth stating. */
  expected: string | null;
  actual: string;
  why: string;
}

/**
 * A fit's performance on data it was not fitted to, when the tool measured it.
 *
 * `discover_empirical_law` in one reference run returned `train_r2 = 0.873, holdout_r2 = 0.0,
 * passed = false`. A panel showing 0.873 alone has published a law the tool itself rejected — the
 * training score is the one number a fit will always have and the one that says least.
 */
export interface Holdout {
  trainR2: number | null;
  holdoutR2: number | null;
  /** The tool's own verdict. `null` when it reached none. */
  passed: boolean | null;
}

/** What the view made of the operator when it tried to reproduce the result. */
export type CheckState = "agrees" | "differs" | "not-checked";

export interface Check {
  /** A client diagnostic, never a scientific verdict or admission receipt. */
  readonly scope: "local-diagnostic";
  state: CheckState;
  /** What the tool reported, and what recomputing the operator gave. */
  reported: number | null;
  recomputed: number | null;
  residual: number | null;
  /** Why it was not checked, when it was not. Never blank on `not-checked`. */
  why: string;
}

export interface Derivation {
  callID: string;
  sequence: number;
  tool: string;
  basis: DerivationBasis;
  /** The operator in words, and written out where it is closed form. */
  operator: string;
  expression: string | null;
  operands: Operand[];
  resultLabel: string;
  resultValue: number | null;
  resultUnit: string;
  check: Check;
  units: UnitCheck;
  /** Present only on derivations that are fits, and only when the tool scored one. */
  holdout: Holdout | null;
  ok: boolean;
  /** What the tool said went wrong, when it refused. `null` when it produced a result. */
  refusal: string | null;
  /**
   * The call that redid this one after it failed.
   *
   * Deleting a failed derivation deletes the reasoning: in the reference run `apparent_velocity` was
   * called with two stations, returned "need at least 3 stations", and the model went and fetched a
   * third 1,311 km away. Both rows belong on screen, the first marked superseded.
   */
  supersededBy: string | null;
}

/** A number however the tool spelled it: `769`, `"769.0"`, `"1.1913802e+09"`. */
export function asNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) && value.trim() !== "" ? parsed : null;
}

const numbers = (value: unknown): number[] =>
  Array.isArray(value) ? value.map(asNumber).filter((n): n is number => n !== null) : [];

const field = (call: ToolCallEntry, key: string): unknown =>
  typeof call.result === "object" && call.result !== null
    ? (call.result as Record<string, unknown>)[key]
    : undefined;

/**
 * A traced outline, from a tool result field of the same shape a sweep's `geometry` needs.
 *
 * All of it or none of it, the same rule `map-layers.ts` applies to a supplied ring: a shoreline
 * missing one vertex is not a shorter shoreline, and one malformed point drops the whole thing rather
 * than closing a polygon over the gap.
 */
function readOutline(raw: unknown): Array<[number, number]> | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const points = raw.map((entry) =>
    Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "number" && typeof entry[1] === "number"
      ? ([entry[0], entry[1]] as [number, number])
      : null,
  );
  return points.every((p): p is [number, number] => p !== null) ? points : null;
}

/**
 * Every number each call's result contains, computed once per run.
 *
 * Built up as the run is walked rather than recomputed per operand: a 168-value series against 130
 * earlier calls is twenty thousand set lookups, and `numbersIn` walks whole waveform arrays to build
 * each set.
 */
export class NumberIndex {
  private readonly sets = new Map<string, Set<string>>();
  private readonly order: ToolCallEntry[] = [];

  add(call: ToolCallEntry): void {
    if (!produced(call)) return;
    this.sets.set(call.callID, numbersIn(call.result));
    this.order.push(call);
  }

  /** Every call whose result carries this number, in execution order. */
  holders(value: number): ToolCallEntry[] {
    const wanted = canonicalNumber(value);
    return this.order.filter((call) => this.sets.get(call.callID)?.has(wanted) === true);
  }
}

/**
 * The calls whose results contain these values, and how much that is worth.
 *
 * Every value has to be found, and found in exactly one place. Both halves matter and each was
 * learned from a row on screen:
 *
 *   - **All of them.** Three arrival times of which two are located would draw two arrows and leave a
 *     reader to assume the third came from the same place, which is precisely the join this panel
 *     exists to make honest.
 *   - **Exactly one place each.** A precipitation series of zeroes and tenths matches every weather
 *     call in the run. Nine arrows off one operand is not provenance, it is the pigeonhole principle,
 *     and it is worse than no arrows because it looks like an answer.
 */
function bindOperand(
  values: readonly number[],
  index: NumberIndex,
): Pick<Operand, "fromCallIDs" | "binding" | "modality" | "candidates"> {
  const nowhere = (binding: OperandBinding, candidates = 0) => ({
    fromCallIDs: [],
    binding,
    modality: null,
    candidates,
  });
  if (values.length === 0) return nowhere("none");

  const found: ToolCallEntry[] = [];
  let missing = 0;
  for (const value of values) {
    const holders = index.holders(value);
    if (holders.length === 0) missing += 1;
    // One number in half the run identifies nothing. Ambiguity is reported rather than resolved by
    // taking the most recent, which would be this view choosing a provenance and not finding one.
    else if (holders.length > 1) return nowhere("ambiguous", holders.length);
    else found.push(holders[0]!);
  }
  if (missing === values.length) return nowhere("none");
  if (missing > 0) return nowhere("partial");

  const modalities = new Set(found.map((call) => call.modality));
  return {
    fromCallIDs: [...new Set(found.map((call) => call.callID))],
    binding: "literal-match" as const,
    // Only when they agree. Naming one modality for operands drawn from several would hide the
    // cross-modal join rather than show it.
    modality: modalities.size === 1 ? (found[0]!.modality ?? null) : null,
    candidates: 0,
  };
}

const operand = (label: string, values: number[], unit: string, index: NumberIndex): Operand => ({
  label,
  values,
  unit,
  ...bindOperand(values, index),
});

/** The units balance when the operator's algebra gives back the unit the result carries. */
function unitsBalance(expected: string | null, actual: string): UnitCheck {
  if (expected === null) {
    return {
      scope: "local-diagnostic",
      state: "not-checked",
      expected: null,
      actual,
      why: "This operator has no unit algebra this view can state, so the result's unit is taken as given.",
    };
  }
  const same = expected.replace(/\s+/g, "") === actual.replace(/\s+/g, "");
  return {
    scope: "local-diagnostic",
    state: same ? "balances" : "does-not-balance",
    expected,
    actual,
    why: same
      ? `${expected} from the operands, and the result is labelled ${actual}.`
      : `This view infers ${expected} from the operand labels; the recorded result is labelled ${actual}. The producer must resolve the difference.`,
  };
}


/**
 * Whether a call actually produced anything.
 *
 * `ok` is what the harness recorded, and it records the *call* returning rather than the tool
 * succeeding. In the reference run `apparent_velocity` was invoked with two stations and returned
 * `{"error": "need at least 3 stations", "n": 2}` with `ok` true — a failure the trace calls a
 * success. A derivation whose result is an error is not a derivation, and treating it as one puts a
 * row on screen with no numbers in it and no explanation.
 */
export function produced(call: ToolCallEntry): boolean {
  if (!call.ok) return false;
  const error = field(call, "error");
  return !(typeof error === "string" && error.trim() !== "");
}

/** What the tool said went wrong, when it said anything. */
export function refusal(call: ToolCallEntry): string | null {
  const error = field(call, "error");
  return typeof error === "string" && error.trim() !== "" ? error.trim() : null;
}

/* ----------------------------------------------------------------------- recomputing the operator */

/**
 * Least squares through the origin: `t = d/v`.
 *
 * Through the origin and not with an intercept, because the onset times are already *after origin* —
 * the origin time has been subtracted before the tool ever sees them, so a fitted intercept would be
 * fitting a quantity that has been removed.
 *
 * Worth recording how this was settled, because it is what the recomputation is for. The first
 * version fitted an intercept and disagreed with the tool: 4.0049 against its 4.058, on the reference
 * run's three stations. That is a mismatch of the exact kind §7.5 exists to surface — and here it was
 * the *view* that was wrong, not the tool. Fitting through the origin reproduces 4.0586 against the
 * tool's 4.058. A check that had been tuned until it agreed would be worthless; a check that made the
 * disagreement visible is what sent somebody to look.
 *
 * Written out rather than called from a library, because the point is to reach the tool's answer by a
 * route sharing no code with it. A check that calls the same function the tool called checks nothing.
 */
export function fitVelocity(
  distances: readonly number[],
  times: readonly number[],
): { velocity: number; rSquared: number } | null {
  const n = Math.min(distances.length, times.length);
  if (n < 2) return null;
  let sumDT = 0;
  let sumDD = 0;
  for (let i = 0; i < n; i += 1) {
    sumDT += distances[i]! * times[i]!;
    sumDD += distances[i]! ** 2;
  }
  if (sumDD === 0 || sumDT === 0) return null;
  // Regressing t on d gives 1/v as the slope, so the velocity is its reciprocal.
  const slope = sumDT / sumDD;
  const velocity = 1 / slope;

  let residual = 0;
  let total = 0;
  const meanT = times.slice(0, n).reduce((sum, value) => sum + value, 0) / n;
  for (let i = 0; i < n; i += 1) {
    residual += (times[i]! - slope * distances[i]!) ** 2;
    total += (times[i]! - meanT) ** 2;
  }
  return { velocity, rSquared: total === 0 ? 1 : 1 - residual / total };
}

const near = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) <= tolerance;

/**
 * Compare what the tool said with what the operator gives, at the precision the tool reported.
 *
 * A tool that rounds to four figures cannot be held to twelve, so the tolerance follows the reported
 * value's own precision. Anything looser would call a real mismatch agreement.
 */
export function compare(reported: number | null, recomputed: number | null): Check {
  if (reported === null || recomputed === null) {
    return {
      scope: "local-diagnostic",
      state: "not-checked",
      reported,
      recomputed,
      residual: null,
      why: "the tool reported no comparable number",
    };
  }
  const magnitude = Math.max(Math.abs(reported), 1e-12);
  const tolerance = Math.max(magnitude * 1e-3, 1e-9);
  const residual = recomputed - reported;
  return {
    scope: "local-diagnostic",
    state: near(reported, recomputed, tolerance) ? "agrees" : "differs",
    reported,
    recomputed,
    residual,
    why: "",
  };
}

const unchecked = (why: string, reported: number | null): Check => ({
  scope: "local-diagnostic",
  state: "not-checked",
  reported,
  recomputed: null,
  residual: null,
  why,
});

/* ------------------------------------------------------------------------------ reading the calls */

/**
 * The tools whose calls are derivations, and how to read each.
 *
 * A table rather than an inference, and named as guesswork in the type: without `derivation` on the
 * call there is no honest alternative, and a table that is out of date is at least a table somebody
 * can read.
 */
/**
 * Precision-weighted fusion, written out.
 *
 * The prior is a source like any other — that is what makes it a prior rather than a nudge — so it
 * enters the sum with its own precision and is not treated specially.
 */
export function fusePrecision(
  values: readonly number[],
  variances: readonly number[],
  priorMean: number | null,
  priorVariance: number | null,
): { mean: number; variance: number; precisions: number[] } | null {
  const xs = [...values];
  const vs = [...variances];
  if (priorMean !== null && priorVariance !== null && priorVariance > 0) {
    xs.push(priorMean);
    vs.push(priorVariance);
  }
  const n = Math.min(xs.length, vs.length);
  if (n === 0) return null;
  const precisions: number[] = [];
  let total = 0;
  let weighted = 0;
  for (let i = 0; i < n; i += 1) {
    const variance = vs[i]!;
    if (!(variance > 0)) return null;
    const precision = 1 / variance;
    precisions.push(precision);
    total += precision;
    weighted += precision * xs[i]!;
  }
  if (total === 0) return null;
  return { mean: weighted / total, variance: 1 / total, precisions };
}

type Read = (
  call: ToolCallEntry,
  index: NumberIndex,
) => Omit<
  Derivation,
  "callID" | "sequence" | "tool" | "basis" | "supersededBy" | "refusal" | "units"
> & { expectedUnit: string | null };

const READERS: Record<string, Read> = {
  apparent_velocity(call, index) {
    const distances = numbers(call.args["distances_km"]);
    const times = numbers(call.args["onset_times_s"]);
    const reported = asNumber(field(call, "apparent_velocity_km_s"));
    const fitted = fitVelocity(distances, times);
    const d = operand("d", distances, "km", index);
    const t = operand("t", times, "s", index);
    return {
      operator: "least squares",
      expression: "t = d/v, fitted through the origin",
      operands: [d, t],
      resultLabel: "v",
      resultValue: reported,
      resultUnit: "km/s",
      // Distance over time. An operand arriving in minutes would give km/min and be caught here.
      expectedUnit: `${d.unit}/${t.unit}`,
      check:
        fitted === null
          ? unchecked("fewer than two stations, so there is no line to fit", reported)
          : compare(reported, fitted.velocity),
      holdout: null,
      ok: produced(call),
    };
  },

  fuse_estimates(call, index) {
    const values = numbers(call.args["values"]);
    const variances = numbers(call.args["variances"]);
    const reported = asNumber(field(call, "fused_mean"));
    const fused = fusePrecision(
      values,
      variances,
      asNumber(call.args["prior_mean"]),
      asNumber(call.args["prior_variance"]),
    );
    const x = operand("x", values, "Mm³", index);
    return {
      operator: "precision-weighted fusion",
      expression: "μ = (Σ πᵢxᵢ)/Σπᵢ, πᵢ = 1/σᵢ²",
      operands: [x, operand("σ²", variances, "Mm³²", index)],
      resultLabel: "μ",
      resultValue: reported,
      resultUnit: "Mm³",
      // A weighted mean is in the unit of the thing being averaged.
      expectedUnit: x.unit,
      check: fused === null ? unchecked("no usable variances", reported) : compare(reported, fused.mean),
      holdout: null,
      ok: produced(call),
    };
  },

  compute_impoundment(call, index) {
    const level = asNumber(call.args["water_level_m"]);
    const volume = asNumber(field(call, "volume_Mm3"));
    return {
      operator: "flood fill over the elevation grid",
      // Not closed form: it counts cells in a raster, and the panel has no raster to count.
      expression: null,
      operands: [operand("water level", level === null ? [] : [level], "m", index)],
      resultLabel: "volume",
      resultValue: volume,
      resultUnit: "Mm³",
      // A volume out of a level and a grid this view does not hold: nothing to balance against.
      expectedUnit: null,
      check: unchecked("the operator fills a raster this view does not hold", volume),
      holdout: null,
      ok: produced(call),
    };
  },

  /**
   * Sixteen calls in the reference run, and every one of them reproducible.
   *
   * The cheapest operator here and the most worth checking: a total, a maximum and a mean over a
   * series the call carries in its own arguments. Nothing about it needs a model or a raster, so a
   * disagreement can only mean the view read the wrong field or the tool computed the wrong thing —
   * which is exactly the defect class the recomputation exists to catch.
   */
  summarise_series(call, index) {
    const values = numbers(call.args["values"]);
    const reported = asNumber(field(call, "total"));
    const unit = typeof call.args["unit"] === "string" ? (call.args["unit"] as string) : "";
    const x = operand("values", values, unit, index);
    const total = values.reduce((sum, value) => sum + value, 0);
    return {
      operator: "sum, maximum and mean over the series",
      expression: `Σx over n = ${values.length}`,
      operands: [x],
      resultLabel: "total",
      resultValue: reported,
      resultUnit: unit,
      expectedUnit: unit === "" ? null : unit,
      check:
        values.length === 0
          ? unchecked("the call carries no series to add up", reported)
          : compare(reported, total),
      holdout: null,
      ok: produced(call),
    };
  },

  /**
   * A fitted law, reported by the number that decides whether it is one.
   *
   * A fit always has a training score and it always looks like a result. `discover_empirical_law` in
   * one reference run returned `train_r2 = 0.873` with `holdout_r2 = 0.0` and `passed = false`; a
   * panel showing the first of those has published a law the tool itself threw out.
   */
  discover_empirical_law(call, index) {
    const xs = numbers(call.args["x"] ?? call.args["inputs"]);
    const ys = numbers(call.args["y"] ?? call.args["outputs"]);
    const passed = typeof field(call, "passed") === "boolean" ? (field(call, "passed") as boolean) : null;
    const holdoutR2 = asNumber(field(call, "holdout_r2"));
    return {
      operator: "fitted law",
      expression:
        typeof field(call, "expression") === "string" ? (field(call, "expression") as string) : null,
      operands: [
        operand("x", xs, String(call.args["x_unit"] ?? ""), index),
        operand("y", ys, String(call.args["y_unit"] ?? ""), index),
      ],
      resultLabel: "holdout R²",
      // The holdout score is the headline, because it is the one a failed law cannot fake.
      resultValue: holdoutR2,
      resultUnit: "",
      expectedUnit: null,
      check: unchecked(
        "refitting the law would be a second opinion from the same data, not a check",
        holdoutR2,
      ),
      holdout: {
        trainR2: asNumber(field(call, "train_r2")),
        holdoutR2,
        passed,
      },
      // A law the tool rejected did not produce a law, whatever else the call returned.
      ok: produced(call) && passed !== false,
    };
  },
};

/**
 * Every derivation in a run, in execution order.
 *
 * A failed derivation is kept and paired with whatever redid it. Dropping it would drop the reasoning
 * — the reference run's velocity fit failed on two stations, and the model's response was to go and
 * find a third 1,311 km away, which is the most interesting thing it did.
 */
export function derivationsIn(calls: readonly ToolCallEntry[]): Derivation[] {
  const out: Derivation[] = [];
  // Grown as the run is walked, so a call can only be an operand's source if it ran first.
  const index = new NumberIndex();
  for (const call of calls) {
    const read = READERS[call.tool];
    if (!read) {
      index.add(call);
      continue;
    }
    const { expectedUnit, ...parts } = read(call, index);
    index.add(call);
    out.push({
      callID: call.callID,
      sequence: call.sequence,
      tool: call.tool,
      basis: "by-tool-name",
      supersededBy: null,
      ...parts,
      units: unitsBalance(expectedUnit, parts.resultUnit),
      refusal: refusal(call),
    });
  }
  // A failure is superseded by the next call of the same tool that worked. Same rule as a retry, and
  // stated for the same reason: it is a guess about intent, and the panel says so on the row.
  for (const [index, derivation] of out.entries()) {
    if (derivation.ok) continue;
    const later = out.slice(index + 1).find((other) => other.tool === derivation.tool && other.ok);
    if (later) derivation.supersededBy = later.callID;
  }
  return out;
}

/* ------------------------------------------------------------------------------------- the sweeps */

export interface SweepPoint {
  x: number;
  y: number;
  /**
   * Every call that computed this point.
   *
   * More than one is normal — the reference run computes three Amber water levels twice each — and
   * plotting them as separate points hides three of them exactly underneath three others.
   */
  callIDs: string[];
  /**
   * Whether calls at this same setting returned different answers.
   *
   * The reason repeats are collapsed by value rather than merely deduplicated: two calls at 2,956 m
   * returning different volumes is a serious finding about the tool, and overplotted dots are the one
   * rendering in which it would be invisible.
   */
  disagrees: boolean;
  /** The differing values, when they differ. Empty otherwise. */
  values: number[];
  /**
   * The outline this step computed, if it computed one.
   *
   * Nothing in the reference run populates this — eleven water levels, eleven volumes, not one
   * outline — but a tool that does trace a shoreline needs somewhere to put it that is not another
   * number, or a lake with a shape ends up reported only as an area. `null` means what it means
   * everywhere else in this file: nobody computed a shape for this step.
   */
  geometry: Array<[number, number]> | null;
}

export interface Sweep {
  tool: string;
  /** What was varied, and in what unit. */
  parameter: string;
  parameterUnit: string;
  resultLabel: string;
  resultUnit: string;
  points: SweepPoint[];
  /** Whether the curve rises throughout. A stage–volume curve that does not is a finding. */
  monotonic: boolean;
  /** How many calls the curve was built from, which is not how many points it has. */
  calls: number;
}

/**
 * A repeated call with one argument varied is one derivation, not n of them.
 *
 * Ten `compute_impoundment` calls at ten water levels are a stage–volume curve; rendering them as ten
 * rows hides the shape, and the shape — that it rises, and how steeply — is the thing a reader can
 * actually check.
 */
export function sweepsIn(calls: readonly ToolCallEntry[]): Sweep[] {
  const groups = new Map<string, ToolCallEntry[]>();
  for (const call of calls) {
    if (call.tool !== "compute_impoundment" || !produced(call)) continue;
    // Grouped by everything except the swept argument, so two cases are two curves rather than one
    // curve that jumps between them.
    const key = `${call.tool}:${String(call.args["case"] ?? "")}`;
    const held = groups.get(key) ?? [];
    held.push(call);
    groups.set(key, held);
  }
  const out: Sweep[] = [];
  for (const [key, group] of groups) {
    if (group.length < 3) continue;
    const samples = group.flatMap((call) => {
      const x = asNumber(call.args["water_level_m"]);
      const y = asNumber(field(call, "volume_Mm3"));
      const geometry = readOutline(field(call, "outline_lonlat"));
      return x === null || y === null ? [] : [{ x, y, callID: call.callID, geometry }];
    });
    // Collapsed by the swept value, so a level computed twice is one point carrying two calls.
    const byX = new Map<number, Array<{ y: number; callID: string; geometry: Array<[number, number]> | null }>>();
    for (const sample of samples) {
      byX.set(sample.x, [
        ...(byX.get(sample.x) ?? []),
        { y: sample.y, callID: sample.callID, geometry: sample.geometry },
      ]);
    }
    const points: SweepPoint[] = [...byX.entries()]
      .map(([x, held]) => {
        const values = [...new Set(held.map((item) => item.y))];
        return {
          x,
          // The first answer when they disagree, with the disagreement flagged rather than averaged:
          // a mean of two contradictory volumes is a third number nothing computed.
          y: values[0]!,
          callIDs: held.map((item) => item.callID),
          disagrees: values.length > 1,
          values: values.length > 1 ? values : [],
          // The same call as `y`: the first one at this setting, rather than a shape stitched onto a
          // number from a different repeat that may not even agree with it.
          geometry: held[0]!.geometry,
        };
      })
      .sort((a, b) => a.x - b.x);
    if (points.length < 3) continue;
    out.push({
      tool: `${group[0]!.tool} · ${key.split(":")[1] ?? ""}`,
      parameter: "water level",
      parameterUnit: "m",
      resultLabel: "volume",
      resultUnit: "Mm³",
      points,
      monotonic: points.every((point, index) => index === 0 || point.y >= points[index - 1]!.y),
      calls: samples.length,
    });
  }
  return out;
}
