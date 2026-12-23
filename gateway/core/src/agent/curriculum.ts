import { createHash } from "node:crypto";
import type { DelegationTrace } from "./distillation.js";
import type { ModelClass } from "./tiers.js";

export interface Cohort {
  persona: string;
  modelClass: ModelClass;
}

export interface CohortEvidence extends Cohort {

  labelled: number;
  verified: number;

  distinctTasks: number;

  verifiedRate: number | null;
}

export interface Nomination {
  cohort: Cohort;
  evidence: CohortEvidence;

  corpusDigest: string;

  because: string;
}

export interface Refusal {
  cohort: Cohort;
  evidence: CohortEvidence;
  because: string;
}

export interface CurriculumPolicy {

  minimumLabelled: number;

  minimumDistinctTasks: number;

  goodEnoughRate: number;

  hopelessRate: number;
}

export const DEFAULT_POLICY: CurriculumPolicy = {
  minimumLabelled: 30,
  minimumDistinctTasks: 12,
  goodEnoughRate: 0.9,
  hopelessRate: 0.2,
};

function cohortKey(cohort: Cohort): string {
  return `${cohort.persona}\u0000${cohort.modelClass}`;
}

function digestOf(traces: readonly DelegationTrace[]): string {
  const hash = createHash("sha256");
  for (const id of traces.map((t) => `${t.task}:${t.outcome}:${t.recordedAt}`).sort()) {
    hash.update(id);
    hash.update("\u0000");
  }
  return hash.digest("hex").slice(0, 16);
}

export function summarizeCohorts(traces: readonly DelegationTrace[]): CohortEvidence[] {
  const groups = new Map<string, { cohort: Cohort; traces: DelegationTrace[] }>();
  for (const trace of traces) {
    if (trace.outcome !== "verified" && trace.outcome !== "unverified" && trace.outcome !== "failed") continue;
    const cohort: Cohort = { persona: trace.persona, modelClass: trace.modelClass };
    const key = cohortKey(cohort);
    const existing = groups.get(key);
    if (existing) existing.traces.push(trace);
    else groups.set(key, { cohort, traces: [trace] });
  }

  return [...groups.values()].map(({ cohort, traces: mine }) => {
    const verified = mine.filter((t) => t.outcome === "verified").length;
    return {
      ...cohort,
      labelled: mine.length,
      verified,
      distinctTasks: new Set(mine.map((t) => t.task)).size,
      verifiedRate: mine.length === 0 ? null : verified / mine.length,
    };
  });
}

export function nominate(
  traces: readonly DelegationTrace[],
  policy: CurriculumPolicy = DEFAULT_POLICY,
  alreadyTrained: ReadonlySet<string> = new Set(),
): { nominations: Nomination[]; refusals: Refusal[] } {
  const nominations: Nomination[] = [];
  const refusals: Refusal[] = [];

  for (const evidence of summarizeCohorts(traces)) {
    const cohort: Cohort = { persona: evidence.persona, modelClass: evidence.modelClass };
    const mine = traces.filter(
      (t) => t.persona === evidence.persona && t.modelClass === evidence.modelClass,
    );
    const corpusDigest = digestOf(mine);
    const refuse = (because: string): void => void refusals.push({ cohort, evidence, because });

    if (evidence.labelled < policy.minimumLabelled) {
      refuse(
        `${evidence.labelled} labelled trace(s), and ${policy.minimumLabelled} are needed. Not a ` +
          `judgement about the work — there is simply not enough of it to learn from yet.`,
      );
      continue;
    }
    if (evidence.distinctTasks < policy.minimumDistinctTasks) {

      refuse(
        `${evidence.distinctTasks} distinct task(s) across ${evidence.labelled} traces, and ` +
          `${policy.minimumDistinctTasks} are needed. Repetition is volume, not evidence.`,
      );
      continue;
    }
    const rate = evidence.verifiedRate ?? 0;
    if (rate >= policy.goodEnoughRate) {
      refuse(
        `already passes ${(rate * 100).toFixed(0)}% of what is checked. Training this would spend real ` +
          `cost to chase noise and replace something known-good with something unknown.`,
      );
      continue;
    }
    if (rate < policy.hopelessRate) {

      refuse(
        `passes only ${(rate * 100).toFixed(0)}% of what is checked, which is too little to imitate. ` +
          `Nearly every example would be a failure. Something upstream is wrong, and training over it ` +
          `would hide that rather than fix it.`,
      );
      continue;
    }
    if (alreadyTrained.has(corpusDigest)) {
      refuse(
        `this exact corpus has already been trained on (${corpusDigest}). The same evidence produces ` +
          `the same model and costs the same again.`,
      );
      continue;
    }

    nominations.push({
      cohort,
      evidence,
      corpusDigest,
      because:
        `${evidence.verified} of ${evidence.labelled} checked pieces passed ` +
        `(${(rate * 100).toFixed(0)}%) across ${evidence.distinctTasks} distinct tasks. Enough ` +
        `evidence to learn from, and enough failure left to be worth learning.`,
    });
  }

  nominations.sort((a, b) => (a.evidence.verifiedRate ?? 0) - (b.evidence.verifiedRate ?? 0));
  return { nominations, refusals };
}

export function describePass(result: { nominations: Nomination[]; refusals: Refusal[] }): string {
  const { nominations, refusals } = result;
  if (nominations.length === 0 && refusals.length === 0) {
    return "No cohort has any checked work yet, so there is nothing to judge.";
  }
  if (nominations.length === 0) {
    return `Nothing nominated. ${refusals.length} cohort(s) considered: ${refusals
      .map((r) => `${r.cohort.persona}/${r.cohort.modelClass} (${r.because.split(".")[0]})`)
      .join("; ")}.`;
  }
  return `${nominations.length} nominated, ${refusals.length} passed over. First: ${
    nominations[0]!.cohort.persona
  }/${nominations[0]!.cohort.modelClass} — ${nominations[0]!.because}`;
}
