export class HypothesisError extends Error {}

export interface Hypothesis {
  id: string;

  statement: string;

  prior: number;
}

export interface Evidence {
  id: string;
  what: string;

  likelihoods: Record<string, number>;

  sourceGroup?: string;
}

export interface Posterior {
  id: string;
  statement: string;
  prior: number;
  posterior: number;

  movedBy: number;
  because: string;
}

export interface Belief {
  posteriors: Posterior[];

  remainder: number;
  exhaustive: boolean;

  damped: string[];
  says: string;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

export function updateBelief(
  hypotheses: readonly Hypothesis[],
  evidence: readonly Evidence[],
  options: { exhaustive?: boolean } = {},
): Belief {
  if (hypotheses.length === 0) throw new HypothesisError("there are no hypotheses to hold belief over");
  const ids = new Set(hypotheses.map((h) => h.id));
  if (ids.size !== hypotheses.length) throw new HypothesisError("two hypotheses share an id, so their beliefs cannot be told apart");

  const exhaustive = options.exhaustive === true;
  const priorMass = hypotheses.reduce((sum, h) => sum + clamp01(h.prior), 0);
  if (exhaustive && Math.abs(priorMass - 1) > 1e-6) {
    throw new HypothesisError(
      `An exhaustive set's priors must sum to 1; these sum to ${priorMass.toPrecision(4)}. ` +
      "Either they are not exhaustive, or one of them is mis-stated.",
    );
  }
  if (priorMass > 1 + 1e-6) {
    throw new HypothesisError(
      `These priors sum to ${priorMass.toPrecision(4)}, which is more than all the belief there is. ` +
      "Mutually exclusive alternatives cannot together be more than certain.",
    );
  }

  const damped: string[] = [];
  const groups = new Map<string, Evidence[]>();
  for (const [n, item] of evidence.entries()) {
    const key = item.sourceGroup ?? `independent:${n}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  const weight = new Map(hypotheses.map((h) => [h.id, clamp01(h.prior)]));
  const moved = new Map(hypotheses.map((h) => [h.id, 1]));

  for (const [, group] of groups) {
    if (group.length > 1) damped.push(...group.slice(1).map((e) => e.id));
    for (const hypothesis of hypotheses) {

      const stated = group
        .map((item) => item.likelihoods[hypothesis.id])
        .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0);
      if (stated.length === 0) continue;
      const likelihood = Math.max(...stated);
      weight.set(hypothesis.id, weight.get(hypothesis.id)! * likelihood);
      moved.set(hypothesis.id, moved.get(hypothesis.id)! * likelihood);
    }
  }

  const total = [...weight.values()].reduce((a, b) => a + b, 0);

  const listedPrior = priorMass;
  const remainderPrior = exhaustive ? 0 : Math.max(0, 1 - listedPrior);
  const meanLikelihood = hypotheses.length === 0
    ? 1
    : [...moved.values()].reduce((a, b) => a + b, 0) / hypotheses.length;
  const remainderWeight = remainderPrior * meanLikelihood;
  const mass = total + remainderWeight;

  if (mass <= 0) {
    throw new HypothesisError(
      "Every hypothesis was ruled out by this evidence, which means the set is wrong rather than the " +
      "world being impossible. Either a likelihood is mis-stated or the true explanation is not listed.",
    );
  }

  const posteriors = hypotheses.map((h): Posterior => {
    const posterior = weight.get(h.id)! / mass;
    const movedBy = moved.get(h.id)!;
    return {
      id: h.id,
      statement: h.statement,
      prior: clamp01(h.prior),
      posterior,
      movedBy,
      because: movedBy === 1
        ? "Nothing here bears on it, so its belief changed only because the others moved."
        : `Evidence made this ${movedBy > 1 ? `${movedBy.toPrecision(3)} times more` : `${(1 / movedBy).toPrecision(3)} times less`} likely than before.`,
    };
  }).sort((a, b) => b.posterior - a.posterior);

  const remainder = remainderWeight / mass;
  const best = posteriors[0]!;
  return {
    posteriors,
    remainder,
    exhaustive,
    damped,
    says:
      `${best.statement} is the most probable at ${(best.posterior * 100).toFixed(0)}%` +
      `${posteriors.length > 1 ? `, against ${(posteriors[1]!.posterior * 100).toFixed(0)}% for ${posteriors[1]!.statement}` : ""}. ` +
      (exhaustive
        ? "The set was declared exhaustive, so these are all the explanations there are."
        : `${(remainder * 100).toFixed(0)}% of belief is left for explanations nobody listed.`) +
      (damped.length > 0
        ? ` ${damped.length} piece${damped.length === 1 ? "" : "s"} of evidence shared a source with another and ${damped.length === 1 ? "was" : "were"} counted once rather than twice.`
        : ""),
  };
}

export interface Prediction {

  under: Record<string, number>;
  what: string;
  unit?: string;
}

export interface Averaged {

  expected: number;

  betweenModel: number;

  ifBest: number;
  bestID: string;

  range: [number, number];

  unpredicted: string[];

  uncovered: number;
  says: string;
}

export function averageOver(belief: Belief, prediction: Prediction): Averaged {
  const covered = belief.posteriors.filter((p) => typeof prediction.under[p.id] === "number");
  if (covered.length === 0) {
    throw new HypothesisError(
      `Nothing predicts ${prediction.what}: none of the ${belief.posteriors.length} hypotheses says what it would be.`,
    );
  }
  const mass = covered.reduce((sum, p) => sum + p.posterior, 0);

  const expected = covered.reduce((sum, p) => sum + p.posterior * prediction.under[p.id]!, 0) / mass;
  const variance = covered.reduce(
    (sum, p) => sum + p.posterior * (prediction.under[p.id]! - expected) ** 2, 0,
  ) / mass;
  const values = covered.map((p) => prediction.under[p.id]!);
  const best = belief.posteriors[0]!;
  const unpredicted = belief.posteriors.filter((p) => typeof prediction.under[p.id] !== "number").map((p) => p.id);
  const uncovered = belief.remainder + belief.posteriors
    .filter((p) => typeof prediction.under[p.id] !== "number")
    .reduce((sum, p) => sum + p.posterior, 0);
  const ifBest = prediction.under[best.id];
  const unit = prediction.unit === undefined ? "" : ` ${prediction.unit}`;

  return {
    expected,
    betweenModel: Math.sqrt(variance),
    ifBest: ifBest ?? expected,
    bestID: best.id,
    range: [Math.min(...values), Math.max(...values)],
    unpredicted,
    uncovered,
    says:
      `${prediction.what}: ${expected.toPrecision(4)}${unit} expected, averaging over which explanation is true. ` +
      (typeof ifBest === "number" && Math.abs(ifBest - expected) > 1e-9
        ? `The single most probable explanation alone predicts ${ifBest.toPrecision(4)}${unit}; the difference is what averaging is for. `
        : "") +
      `The hypotheses disagree by ${Math.sqrt(variance).toPrecision(3)}${unit} (they span ` +
      `${Math.min(...values).toPrecision(4)} to ${Math.max(...values).toPrecision(4)}${unit}), and no amount of ` +
      "measuring the same thing more precisely reduces that. " +
      (uncovered > 0.005
        ? `${(uncovered * 100).toFixed(0)}% of belief predicts nothing here, so this average is over the rest.`
        : ""),
  };
}
