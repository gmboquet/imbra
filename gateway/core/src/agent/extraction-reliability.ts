import { count } from "../plural.js";

export interface Observations {

  checked: number;

  passed: number;
}

export interface Reliability {

  estimate: number;

  low: number;
  high: number;

  checked: number;

  provisional: boolean;
}

export class ReliabilityError extends Error {}

export const PRIOR = { passed: 3, failed: 2 } as const;

export const PROVISIONAL_BELOW = 10;

export function reliabilityFrom(observations: Observations): Reliability {
  const { checked, passed } = observations;
  if (!Number.isInteger(checked) || !Number.isInteger(passed) || checked < 0 || passed < 0) {
    throw new ReliabilityError("observations must be non-negative integers");
  }
  if (passed > checked) {
    throw new ReliabilityError("more passes than checks: the counts disagree with each other");
  }

  const a = PRIOR.passed + passed;
  const b = PRIOR.failed + (checked - passed);
  const n = a + b;
  const mean = a / n;

  const sd = Math.sqrt((a * b) / (n * n * (n + 1)));
  return {
    estimate: round(mean),
    low: round(Math.max(0, mean - 2 * sd)),
    high: round(Math.min(1, mean + 2 * sd)),
    checked,
    provisional: checked < PROVISIONAL_BELOW,
  };
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}

export function reliabilitySummary(reliability: Reliability): string {
  if (reliability.checked === 0) return "nothing has been checked on it here, so this is the prior";
  return `estimated check pass rate: ${Math.round(reliability.estimate * 100)}% (` +
    `${count(reliability.checked, "historical check")}; prior-adjusted` +
    `${reliability.provisional ? "; limited evidence" : ""})`;
}

export type ExtractionBasis = "checked" | "observed" | "decoded" | "recognized" | "described" | "claimed";

export function extractionConfidence(
  basis: ExtractionBasis,
  extractor: Reliability,

  signal?: number,
): { value: number; because: string } {
  if (basis === "checked") {
    return { value: 0.95, because: "a postcondition passed, so the extractor's own record is moot" };
  }
  if (basis === "observed") {
    return { value: 0.85, because: "an artifact changed as described, independently of what was said" };
  }
  if (basis === "decoded") {

    return { value: 0.9, because: "parsed from the file itself, so it can be checked against it" };
  }
  if (basis === "recognized") {

    const claimed = typeof signal === "number" && signal > 0 && signal <= 1 ? signal : null;
    if (claimed === null) {
      return {
        value: Math.min(0.85, extractor.estimate),
        because: "recognised from a picture, with no per-page confidence to price it by",
      };
    }
    return {
      value: Math.round(Math.min(0.85, claimed * extractor.estimate) * 1000) / 1000,
      because:
        `recognised from a picture; the engine put this page at ${Math.round(claimed * 100)}%; ` +
        reliabilitySummary(extractor),
    };
  }
  if (basis === "described") {

    return {
      value: extractor.estimate,
      because: `a model read this from an image; ${reliabilitySummary(extractor)}`,
    };
  }
  return {
    value: extractor.estimate,
    because: `nothing checked this; ${reliabilitySummary(extractor)}`,
  };
}

export function combined(inputs: readonly number[]): number {
  if (inputs.length === 0) return 1;
  for (const value of inputs) {
    if (!(value >= 0 && value <= 1)) throw new ReliabilityError(`confidence ${value} is outside [0, 1]`);
  }
  return round(inputs.reduce((product, value) => product * value, 1));
}

export function answerExceedsNoise(input: {

  signal: number;

  errorPerValue: number;

  values: number;
}): { ok: boolean; because: string } {
  const { signal, errorPerValue, values } = input;
  if (errorPerValue < 0 || values < 1) {
    throw new ReliabilityError("error must be non-negative and at least one value must be involved");
  }

  const noise = errorPerValue * Math.sqrt(values);
  if (noise === 0) return { ok: true, because: "the inputs carry no stated error" };
  const ratio = Math.abs(signal) / noise;
  if (ratio >= 3) {
    return { ok: true, because: `the answer is ${ratio.toFixed(1)}× the combined error of its inputs` };
  }
  return {
    ok: false,
    because:
      `the answer is ${Math.abs(signal)} and the combined error of its inputs is about ${round(noise)} ` +
      `(${ratio.toFixed(1)}×). It is within the noise of the values it was computed from.`,
  };
}
