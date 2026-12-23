export class QualificationError extends Error {}

export type Population = Readonly<Record<string, string>>;

export interface EvaluationSet {

  name: string;

  caseDigests: readonly string[];

  population: Population;
}

export interface Evaluation {

  metric: string;

  score: number;

  n: number | null;
  on: EvaluationSet;
  at: string | null;
}

export interface TrainingProvenance {

  caseDigests: readonly string[] | null;

  base: string | null;

  population: Population;
  method: string | null;
  at: string | null;
}

export interface Qualification {
  capabilityID: string;

  training: TrainingProvenance | null;

  evaluation: Evaluation | null;
}

export const MINIMUM_EVALUATION_CASES = 20;

export interface Contamination {

  checked: "clean" | "contaminated" | "unknown" | "not_fitted";

  overlap: number | null;

  share: number | null;
  because: string;
}

export function contaminationOf(qualification: Qualification): Contamination | null {
  const { training, evaluation } = qualification;
  if (evaluation === null) return null;
  if (training === null) {
    return {
      checked: "not_fitted", overlap: null, share: null,
      because: "Nothing was fitted, so there is no training set for the evaluation to overlap.",
    };
  }
  if (training.caseDigests === null) {
    return {
      checked: "unknown", overlap: null, share: null,
      because: "This was fitted and nothing records on what, so whether the evaluation overlaps its " +
        "training data cannot be computed — unknown, not zero.",
    };
  }
  const cases = evaluation.on.caseDigests;
  if (cases.length === 0) {
    return {
      checked: "unknown", overlap: null, share: null,
      because: "The evaluation set does not say which cases it used, so its overlap with the " +
        `${training.caseDigests.length} training cases cannot be computed — unknown, not zero.`,
    };
  }
  const trained = new Set(training.caseDigests);
  const overlap = cases.filter((digest) => trained.has(digest)).length;
  const share = overlap / cases.length;
  return {
    checked: overlap === 0 ? "clean" : "contaminated",
    overlap,
    share,
    because: overlap === 0
      ? `None of the ${cases.length} evaluation cases appear in training, so the score measures something the capability had not seen.`
      : `${overlap} of ${cases.length} evaluation cases (${(share * 100).toFixed(0)}%) were also training cases, ` +
        "so the score is partly a measure of what it memorised.",
  };
}

export type Standing = "established" | "not_established" | "contaminated" | "unchecked" | "unevaluated";

export interface Judgement {
  standing: Standing;

  needs: string[];
  because: string;
}

export function standingOf(qualification: Qualification): Judgement {
  const { evaluation } = qualification;
  if (evaluation === null) {
    return {
      standing: "unevaluated",
      needs: ["an evaluation on cases this capability was not fitted from"],
      because: `Nothing records an evaluation of ${qualification.capabilityID}, so its output has no established accuracy — ` +
        "not a poor one, an unmeasured one.",
    };
  }
  const contamination = contaminationOf(qualification);
  if (contamination !== null && contamination.checked === "contaminated") {
    return {
      standing: "contaminated",
      needs: [`an evaluation set disjoint from the ${qualification.training?.caseDigests?.length ?? 0} training cases`],
      because: `${evaluation.metric} ${evaluation.score} is not an evaluation: ${contamination.because}`,
    };
  }
  if (contamination !== null && contamination.checked === "unknown") {

    return {
      standing: "unchecked",
      needs: ["the identities of the evaluation cases, so overlap with training can be computed"],
      because: `${evaluation.metric} ${evaluation.score} over ${evaluation.n ?? "an unrecorded number of"} cases. ` +
        contamination.because,
    };
  }
  const needs: string[] = [];
  if (evaluation.n === null) needs.push("the number of cases the score was measured over");
  else if (evaluation.n < MINIMUM_EVALUATION_CASES) {
    needs.push(`at least ${MINIMUM_EVALUATION_CASES} evaluation cases; there are ${evaluation.n}`);
  }
  if (needs.length > 0) {
    return {
      standing: "not_established",
      needs,
      because: `${evaluation.metric} ${evaluation.score} was measured over ` +
        `${evaluation.n === null ? "an unrecorded number of" : evaluation.n} case${evaluation.n === 1 ? "" : "s"}, ` +
        "which is too few to tell the capability apart from luck.",
    };
  }

  return {
    standing: "established",
    needs: [],
    because: `${evaluation.metric} was measured at ${evaluation.score} over ${evaluation.n} uncontaminated cases ` +
      `from ${evaluation.on.name} — a sound measurement, which is not the same as a good score.`,
  };
}

export type Reach = "covered" | "untested" | "outside";

export interface Transfer {
  reach: Reach;

  shared: string[];

  differs: { dimension: string; establishedOn: string; asked: string }[];

  unknown: string[];
  because: string;
}

export function transferTo(qualification: Qualification, target: Population): Transfer {
  const evaluation = qualification.evaluation;
  if (evaluation === null) {
    return {
      reach: "untested", shared: [], differs: [], unknown: Object.keys(target),
      because: "Nothing was established anywhere, so nothing transfers here.",
    };
  }
  const on = evaluation.on.population;
  const shared: string[] = [];
  const differs: Transfer["differs"] = [];
  const unknown: string[] = [];

  for (const [dimension, asked] of Object.entries(target)) {
    const establishedOn = on[dimension];
    if (establishedOn === undefined) unknown.push(dimension);
    else if (establishedOn.trim().toLowerCase() === asked.trim().toLowerCase()) shared.push(dimension);
    else differs.push({ dimension, establishedOn, asked });
  }

  if (differs.length > 0) {
    const first = differs[0]!;
    return {
      reach: "outside", shared, differs, unknown,
      because: `Established on ${first.dimension} ${first.establishedOn}; this is ${first.asked}. ` +
        `${differs.length === 1 ? "That difference means" : `${differs.length} such differences mean`} ` +
        "the accuracy measured there has not been shown to hold here — which is not the same as knowing it does not.",
    };
  }
  if (unknown.length > 0) {
    return {
      reach: "untested", shared, differs, unknown,
      because: `The evaluation population says nothing about ${unknown.join(", ")}, ` +
        `so whether it covers this case cannot be decided${shared.length > 0 ? ` from the ${shared.length} dimension${shared.length === 1 ? "" : "s"} that do match` : ""}.`,
    };
  }
  if (shared.length === 0) {
    return {
      reach: "untested", shared, differs, unknown,
      because: "Neither the establishment nor the case describes a population, so there is nothing to compare.",
    };
  }
  return {
    reach: "covered", shared, differs, unknown,
    because: `Established on the same ${shared.join(", ")}, over ${evaluation.n ?? 0} cases from ${evaluation.on.name}.`,
  };
}

export function qualificationInWords(qualification: Qualification, target: Population | null): string {
  const standing = standingOf(qualification);
  if (target === null || Object.keys(target).length === 0) return standing.because;
  const transfer = transferTo(qualification, target);
  if (standing.standing !== "established") return `${standing.because} ${transfer.because}`;
  return transfer.reach === "covered"
    ? standing.because
    : `${standing.because} But applied here: ${transfer.because}`;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const population = (v: unknown): Population => {
  if (typeof v !== "object" || v === null) return {};
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>)
      .filter(([, value]) => typeof value === "string" && value.trim() !== "")
      .map(([k, value]) => [k, (value as string).trim()]),
  );
};
const digests = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];

export function readQualification(raw: unknown): Qualification | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const capabilityID = str(r["capabilityID"]);
  if (capabilityID === null) return null;

  const t = typeof r["training"] === "object" && r["training"] !== null ? r["training"] as Record<string, unknown> : null;
  const e = typeof r["evaluation"] === "object" && r["evaluation"] !== null ? r["evaluation"] as Record<string, unknown> : null;
  const on = e !== null && typeof e["on"] === "object" && e["on"] !== null ? e["on"] as Record<string, unknown> : null;

  return {
    capabilityID,
    training: t === null ? null : {
      caseDigests: digests(t["caseDigests"]),
      base: str(t["base"]),
      population: population(t["population"]),
      method: str(t["method"]),
      at: str(t["at"]),
    },

    evaluation: e === null || str(e["metric"]) === null || typeof e["score"] !== "number" ? null : {
      metric: str(e["metric"])!,
      score: e["score"],
      n: typeof e["n"] === "number" && Number.isFinite(e["n"]) ? e["n"] : null,
      on: {
        name: (on === null ? null : str(on["name"])) ?? "an unnamed set",
        caseDigests: on === null ? [] : digests(on["caseDigests"]),
        population: on === null ? {} : population(on["population"]),
      },
      at: str(e["at"]),
    },
  };
}
