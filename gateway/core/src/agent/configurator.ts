import type { Nomination } from "./curriculum.js";
import type { TrainingJob } from "./training.js";
import { count } from "../plural.js";

const SEP = "\u001f";

export interface ScoredNomination {
  persona: string;
  modelClass: string;

  corpusDigest: string;
  because: string;

  outcome?: { jobId: string; promoted: boolean; reason: string };
}

export interface ConfiguratorRecord {

  acted: number;

  promoted: number;

  pending: number;

  accuracy: number | null;
  verdict: string;
}

export const MIN_SCORED_NOMINATIONS = 10;

export function scoreNominations(
  nominations: readonly Nomination[],
  jobs: readonly TrainingJob[],
): ScoredNomination[] {
  const byCohort = new Map<string, TrainingJob>();
  for (const job of jobs) {
    const stamp = job.nominatedFor;
    if (!stamp) continue;
    byCohort.set([stamp.persona, stamp.modelClass, stamp.corpusDigest].join(SEP), job);
  }
  return nominations.map((nomination) => {
    const key = [nomination.cohort.persona, nomination.cohort.modelClass, nomination.corpusDigest].join(SEP);
    const job = byCohort.get(key);
    const scored: ScoredNomination = {
      persona: nomination.cohort.persona,
      modelClass: nomination.cohort.modelClass,
      corpusDigest: nomination.corpusDigest,
      because: nomination.because,
    };

    if (job && job.status === "succeeded" && job.decision) {
      scored.outcome = { jobId: job.id, promoted: job.decision.promote, reason: job.decision.reason };
    }
    return scored;
  });
}

export function configuratorRecord(scored: readonly ScoredNomination[]): ConfiguratorRecord {
  const acted = scored.filter((s) => s.outcome !== undefined);
  const promoted = acted.filter((s) => s.outcome?.promoted).length;
  const pending = scored.length - acted.length;
  if (acted.length < MIN_SCORED_NOMINATIONS) {
    return {
      acted: acted.length,
      promoted,
      pending,
      accuracy: null,
      verdict:
        `${count(acted.length, "nomination")} reached the gate, against the ` +
        `${MIN_SCORED_NOMINATIONS} needed before this proposer's record means anything. ` +
        `${count(pending, "proposal")} outstanding.`,
    };
  }
  const accuracy = promoted / acted.length;
  return {
    acted: acted.length,
    promoted,
    pending,
    accuracy: Number(accuracy.toFixed(3)),
    verdict:
      `${promoted} of ${acted.length} nominations produced a model the gate promoted ` +
      `(${Math.round(accuracy * 100)}%). ${count(pending, "proposal")} outstanding.`,
  };
}
