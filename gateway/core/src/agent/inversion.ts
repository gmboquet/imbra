export class InversionError extends Error {}

export interface Observation {

  value: number;

  sigma: number;

  sensitivity: number[];
  id?: string;
}

export interface Fit {

  parameters: number[];

  uncertainty: number[];

  chiSquared: number;

  degreesOfFreedom: number;

  reduced: number | null;

  resolution: number[];

  unconstrained: number[];

  tradeoffs: { a: number; b: number; correlation: number }[];

  damping: { lambda: number; because: string } | null;
  says: string;
}

function solveSPD(matrix: number[][], rhs: number[]): { x: number[]; inverse: number[][] } | null {
  const n = matrix.length;
  const L = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let sum = matrix[i]![j]!;
      for (let k = 0; k < j; k += 1) sum -= L[i]![k]! * L[j]![k]!;
      if (i === j) {

        if (sum <= 1e-12) return null;
        L[i]![j] = Math.sqrt(sum);
      } else {
        L[i]![j] = sum / L[j]![j]!;
      }
    }
  }
  const forward = (b: number[]): number[] => {
    const y = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i += 1) {
      let sum = b[i]!;
      for (let k = 0; k < i; k += 1) sum -= L[i]![k]! * y[k]!;
      y[i] = sum / L[i]![i]!;
    }
    return y;
  };
  const backward = (y: number[]): number[] => {
    const x = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i -= 1) {
      let sum = y[i]!;
      for (let k = i + 1; k < n; k += 1) sum -= L[k]![i]! * x[k]!;
      x[i] = sum / L[i]![i]!;
    }
    return x;
  };
  const x = backward(forward(rhs));

  const inverse = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let c = 0; c < n; c += 1) {
    const unit = new Array<number>(n).fill(0);
    unit[c] = 1;
    const column = backward(forward(unit));
    for (let r = 0; r < n; r += 1) inverse[r]![c] = column[r]!;
  }
  return { x, inverse };
}

export function invert(
  observations: readonly Observation[],
  parameterCount: number,
  options: { damping?: number } = {},
): Fit {
  if (observations.length === 0) throw new InversionError("there are no observations to fit");
  if (parameterCount < 1) throw new InversionError("a model with no parameters cannot be fitted");
  for (const [n, observation] of observations.entries()) {
    if (!(observation.sigma > 0)) {
      throw new InversionError(
        `Observation ${observation.id ?? n} has no positive uncertainty. ` +
        "Without one it cannot be weighted against the others, and treating them all as equal is what " +
        "lets a single bad measurement decide the model.",
      );
    }
    if (observation.sensitivity.length !== parameterCount) {
      throw new InversionError(
        `Observation ${observation.id ?? n} states ${observation.sensitivity.length} sensitivities for ` +
        `${parameterCount} parameters, so it does not describe this model.`,
      );
    }
  }

  const normal = Array.from({ length: parameterCount }, () => new Array<number>(parameterCount).fill(0));
  const rhs = new Array<number>(parameterCount).fill(0);
  for (const observation of observations) {
    const w = 1 / (observation.sigma * observation.sigma);
    for (let i = 0; i < parameterCount; i += 1) {
      rhs[i]! += w * observation.sensitivity[i]! * observation.value;
      for (let j = 0; j < parameterCount; j += 1) {
        normal[i]![j]! += w * observation.sensitivity[i]! * observation.sensitivity[j]!;
      }
    }
  }

  let lambda = options.damping ?? 0;
  const scale = Math.max(...normal.map((row, i) => Math.abs(row[i]!)), 1e-30);
  const attempt = (l: number): ReturnType<typeof solveSPD> => {
    const damped = normal.map((row, i) => row.map((v, j) => (i === j ? v + l * scale : v)));
    return solveSPD(damped, rhs);
  };

  let solved = attempt(lambda);
  let automatic = false;
  if (solved === null) {

    automatic = true;
    for (const candidate of [1e-10, 1e-8, 1e-6, 1e-4, 1e-2, 1e-1, 1]) {
      solved = attempt(candidate);
      if (solved !== null) { lambda = candidate; break; }
    }
  }
  if (solved === null) {
    throw new InversionError(
      "These observations do not constrain this model at all: the system stays singular under heavy " +
      "damping, which means one or more parameters have no effect on anything that was measured.",
    );
  }

  const parameters = solved.x;
  const covariance = solved.inverse;
  const uncertainty = covariance.map((row, i) => Math.sqrt(Math.max(0, row[i]!)));

  let chiSquared = 0;
  for (const observation of observations) {
    const predicted = observation.sensitivity.reduce((sum, s, i) => sum + s * parameters[i]!, 0);
    chiSquared += ((observation.value - predicted) / observation.sigma) ** 2;
  }
  const degreesOfFreedom = observations.length - parameterCount;
  const reduced = degreesOfFreedom > 0 ? chiSquared / degreesOfFreedom : null;

  const resolution = Array.from({ length: parameterCount }, (_, i) => {
    let value = 0;
    for (let k = 0; k < parameterCount; k += 1) value += covariance[i]![k]! * normal[k]![i]!;
    return Math.min(1, Math.max(0, value));
  });

  const unconstrained = Array.from({ length: parameterCount }, (_, i) => i)
    .filter((i) => normal[i]!.every((v) => Math.abs(v) < 1e-30));

  const poorlyResolved = resolution.flatMap((r, i) =>
    (r <= 0.5 + 1e-9 && !unconstrained.includes(i) ? [i] : []));

  const tradeoffs: Fit["tradeoffs"] = [];
  for (let i = 0; i < parameterCount; i += 1) {
    for (let j = i + 1; j < parameterCount; j += 1) {
      const denom = Math.sqrt(covariance[i]![i]! * covariance[j]![j]!);
      if (denom <= 0) continue;
      const correlation = covariance[i]![j]! / denom;

      if (Math.abs(correlation) > 0.9) tradeoffs.push({ a: i, b: j, correlation });
    }
  }

  const damping = lambda > 0
    ? {
        lambda,
        because: automatic
          ? "The observations do not determine this model on their own, so the smallest damping that " +
            "made it solvable was applied. That damping assumes the parameters are small — an " +
            "assumption the data did not make, and one the answer now depends on."
          : "Damping was applied as asked. It pulls the answer toward zero, which is an assumption " +
            "about the model rather than something the observations said.",
      }
    : null;

  const fitWord = reduced === null
    ? `${observations.length} observations for ${parameterCount} parameters, so the fit is exact and untestable — ` +
      "it says nothing about whether the model is right."
    : reduced > 3
      ? `The fit is poor: chi-squared per degree of freedom is ${reduced.toPrecision(3)}, so the model misses the ` +
        "data by far more than the stated uncertainties allow. Either the model is wrong or the uncertainties are understated."
      : reduced < 0.3
        ? `The fit is suspiciously good: chi-squared per degree of freedom is ${reduced.toPrecision(3)}. ` +
          "Either the uncertainties are overstated or the model has enough freedom to follow the noise."
        : `The fit is consistent with the stated uncertainties (chi-squared per degree of freedom ${reduced.toPrecision(3)}).`;

  return {
    parameters, uncertainty, chiSquared, degreesOfFreedom, reduced, resolution, unconstrained, tradeoffs, damping,
    says:
      `${fitWord}` +
      (unconstrained.length > 0
        ? ` Parameter${unconstrained.length === 1 ? " " : "s "}${unconstrained.join(", ")} ` +
          `${unconstrained.length === 1 ? "is" : "are"} invisible to these observations — nothing measured changes when ` +
          `${unconstrained.length === 1 ? "it changes" : "they change"}, so ${unconstrained.length === 1 ? "its" : "their"} ` +
          "fitted value is entirely the regularisation and means nothing."
        : "") +

      (poorlyResolved.length > 0
        ? ` Parameter${poorlyResolved.length === 1 ? " " : "s "}${poorlyResolved.join(", ")} ` +
          `${poorlyResolved.length === 1 ? "is" : "are"} at most half determined by the data — the rest of ` +
          `${poorlyResolved.length === 1 ? "that number" : "those numbers"} is the damping's assumption, not a measurement.`
        : "") +
      (tradeoffs.length > 0
        ? ` ${tradeoffs.length} parameter pair${tradeoffs.length === 1 ? "" : "s"} the data cannot separate: ` +
          tradeoffs.map((t) => `${t.a} and ${t.b} (correlation ${t.correlation.toFixed(2)})`).join(", ") +
          " — their combination is determined and they individually are not."
        : "") +
      (damping !== null ? ` ${damping.because}` : ""),
  };
}

export interface State {

  value: number;

  sigma: number;
}

export interface Assimilated {
  state: State;

  innovation: number;

  gain: number;

  consistent: boolean;
  because: string;
}

export function assimilate(prior: State, observation: State): Assimilated {
  if (!(prior.sigma > 0)) throw new InversionError("a prior state with no uncertainty cannot be updated: nothing could ever change it");
  if (!(observation.sigma > 0)) throw new InversionError("an observation with no uncertainty would overwrite the state entirely");

  const priorVariance = prior.sigma ** 2;
  const observationVariance = observation.sigma ** 2;
  const gain = priorVariance / (priorVariance + observationVariance);
  const innovation = observation.value - prior.value;
  const value = prior.value + gain * innovation;
  const variance = (1 - gain) * priorVariance;

  const spread = Math.sqrt(priorVariance + observationVariance);
  const consistent = Math.abs(innovation) <= 3 * spread;

  return {
    state: { value, sigma: Math.sqrt(variance) },
    innovation,
    gain,
    consistent,
    because: consistent
      ? `The observation differed from the prediction by ${innovation.toPrecision(3)}, within what both ` +
        `uncertainties allow. ${(gain * 100).toFixed(0)}% of that difference was taken, because the model ` +
        `was ${gain > 0.5 ? "less" : "more"} certain than the observation.`
      : `The observation differs from the prediction by ${innovation.toPrecision(3)}, which is ` +
        `${(Math.abs(innovation) / spread).toPrecision(3)} times what both uncertainties together allow. ` +
        "The state was updated anyway, and it should not be trusted: either the model is wrong, the " +
        "instrument is wrong, or an uncertainty is understated. A filter absorbs this silently, which " +
        "is why it is reported.",
  };
}
