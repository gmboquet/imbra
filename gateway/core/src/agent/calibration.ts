import type { DelegationTrace } from "./distillation.js";
import type { ModelClass } from "./tiers.js";
import { count } from "../plural.js";

export interface Prediction {
  modelClass: ModelClass;

  predicted: number;

  priorChecks: number;

  passed: boolean;
  at: string;
}

export const UNINFORMED_PRIOR = 0.5;

export function prequentialPredictions(traces: readonly DelegationTrace[]): Prediction[] {
  const checked = traces
    .filter((t) => t.outcome === "verified" || t.outcome === "unverified")
    .slice()
    .sort((a, b) => (a.recordedAt ?? "").localeCompare(b.recordedAt ?? ""));

  const seen = new Map<ModelClass, { checks: number; passes: number }>();
  const out: Prediction[] = [];
  for (const trace of checked) {
    const held = seen.get(trace.modelClass) ?? { checks: 0, passes: 0 };
    out.push({
      modelClass: trace.modelClass,
      predicted: held.checks === 0 ? UNINFORMED_PRIOR : held.passes / held.checks,
      priorChecks: held.checks,
      passed: trace.outcome === "verified",
      at: trace.recordedAt ?? "",
    });
    held.checks += 1;
    if (trace.outcome === "verified") held.passes += 1;
    seen.set(trace.modelClass, held);
  }
  return out;
}

export interface CalibrationBin {

  from: number;
  to: number;
  n: number;

  predicted: number;

  observed: number;
}

export interface Calibration {

  n: number;
  bins: CalibrationBin[];

  ece: number | null;

  brier: number | null;

  verdict: string;
}

export const MIN_CALIBRATION_SAMPLE = 20;

function binsOf(predictions: readonly Prediction[], width = 0.2): CalibrationBin[] {
  const edges: CalibrationBin[] = [];
  for (let from = 0; from < 1; from = Number((from + width).toFixed(10))) {
    const to = Number(Math.min(1, from + width).toFixed(10));
    const mine = predictions.filter((p) => (to >= 1 ? p.predicted >= from : p.predicted >= from && p.predicted < to));
    if (mine.length === 0) continue;
    edges.push({
      from,
      to,
      n: mine.length,
      predicted: mine.reduce((a, p) => a + p.predicted, 0) / mine.length,
      observed: mine.filter((p) => p.passed).length / mine.length,
    });
  }
  return edges;
}

export function calibration(
  traces: readonly DelegationTrace[],
  also: readonly Prediction[] = [],
): Calibration {
  const predictions = [...prequentialPredictions(traces), ...also].sort((a, b) => a.at.localeCompare(b.at));
  const bins = binsOf(predictions);
  const n = predictions.length;
  if (n < MIN_CALIBRATION_SAMPLE) {
    return {
      n,
      bins,
      ece: null,
      brier: null,

      verdict:
        `${count(n, "checked piece")} against a minimum of ${MIN_CALIBRATION_SAMPLE}. ` +
        "Nothing here is calibrated yet, and the confidence numbers remain ordinal — they can be " +
        "compared with each other but not read as probabilities. A piece becomes checked when someone " +
        "corrects a claim in the Knowledge panel, which is the only thing that moves this.",
    };
  }
  const ece = bins.reduce((acc, b) => acc + (b.n / n) * Math.abs(b.observed - b.predicted), 0);
  const brier = predictions.reduce((acc, p) => acc + (p.predicted - (p.passed ? 1 : 0)) ** 2, 0) / n;
  return {
    n,
    bins,
    ece: Number(ece.toFixed(3)),
    brier: Number(brier.toFixed(3)),
    verdict: describeCalibration(ece, n),
  };
}

function describeCalibration(ece: number, n: number): string {
  const over = `over ${count(n, "checked piece")}`;

  const gap = count(Number((ece * 100).toFixed(0)), "point");
  if (ece <= 0.05) return `Predictions land within ${gap} of outcomes ${over}. These may be quoted.`;
  if (ece <= 0.15) {
    return `Predictions are off by about ${gap} ${over}: usable for ranking, not for quoting.`;
  }
  return (
    `Predictions are off by about ${gap} ${over}. ` +
    "Treat the confidence numbers as ordinal only, and do not report them as probabilities."
  );
}

export function renderCalibration(c: Calibration): string {
  if (c.bins.length === 0) return "Nothing has been checked yet, so there is nothing to calibrate.";
  const rows = c.bins.map(
    (b) =>
      `  ${b.from.toFixed(1)}-${b.to.toFixed(1)}: predicted ${(b.predicted * 100).toFixed(0)}%, ` +
      `observed ${(b.observed * 100).toFixed(0)}% over ${count(b.n, "piece")}`,
  );
  const head =
    c.ece === null
      ? c.verdict
      : `${c.verdict} (ECE ${c.ece}, Brier ${c.brier})`;
  return [head, ...rows].join("\n");
}
