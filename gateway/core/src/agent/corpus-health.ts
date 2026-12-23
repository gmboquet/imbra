import type { DelegationTrace } from "./distillation.js";

export interface CorpusHealth {
  traces: number;

  labelled: number;

  unchecked: number;

  skipped: number;

  verified: number;

  diagnosis: string;
}

export const NEEDED_LABELLED = 20;
export const NEEDED_PER_LABEL = 5;

export function corpusHealth(traces: readonly DelegationTrace[]): CorpusHealth {
  const labelledTraces = traces.filter((t) => t.outcome === "verified" || t.outcome === "unverified");
  const verified = traces.filter((t) => t.outcome === "verified").length;
  const unchecked = traces.filter((t) => t.outcome === "completed").length;
  const skipped = traces.filter((t) => t.outcome === "skipped").length;
  const labelled = labelledTraces.length;
  const notVerified = labelled - verified;

  return {
    traces: traces.length,
    labelled,
    unchecked,
    skipped,
    verified,
    diagnosis: diagnose({ total: traces.length, labelled, unchecked, verified, notVerified }),
  };
}

function diagnose(n: {
  total: number;
  labelled: number;
  unchecked: number;
  verified: number;
  notVerified: number;
}): string {
  if (n.total === 0) {
    return (
      "Nothing has been delegated yet. Traces come only from work that gets broken into pieces — a " +
      "question answered directly leaves none, which is correct and also why casual use does not " +
      "accumulate a corpus."
    );
  }

  if (n.unchecked > n.labelled * 2 && n.unchecked >= 5) {
    return (
      `${n.unchecked} of ${n.total} pieces declared nothing to check, so they carry no label and cannot ` +
      `train anything. More work will not fix this: the decomposition has to say what each piece ` +
      `produces, and the runtime has to be able to look at it. Until then the corpus grows and stays ` +
      `unusable.`
    );
  }

  if (n.labelled === 0 && n.unchecked > 0) {
    return (
      `${n.total} piece${n.total === 1 ? "" : "s"} delegated and none labelled: not one declared what ` +
      `it would produce or a command to check itself by, so nothing can be scored. A piece that names ` +
      `a file in \`produces\`, or a shell command in \`check\`, becomes an example; one that names ` +
      `neither cannot, however many of them there are.`
    );
  }
  if (n.labelled < NEEDED_LABELLED) {
    return `${n.labelled} labelled of ${n.total}; ${NEEDED_LABELLED} are needed. More decomposed work will get there.`;
  }
  if (n.verified < NEEDED_PER_LABEL) {
    return (
      `${n.verified} success(es) among ${n.labelled} labelled, and ${NEEDED_PER_LABEL} are needed. ` +
      `A router cannot learn what "good enough" looks like from failures alone.`
    );
  }
  if (n.notVerified < NEEDED_PER_LABEL) {
    return (
      `${n.notVerified} failure(s) among ${n.labelled} labelled, and ${NEEDED_PER_LABEL} are needed. ` +
      `Everything checked has passed, so there is nothing to route away from — which is a good problem, ` +
      `and means the cheap class is not being stretched.`
    );
  }
  return `${n.labelled} labelled traces, ${n.verified} passed and ${n.notVerified} did not. Enough to train on.`;
}

export function renderHealth(health: CorpusHealth): string {
  return (
    `${health.labelled} labelled of ${health.traces} trace(s)` +
    (health.unchecked > 0 ? `, ${health.unchecked} unchecked` : "") +
    `. ${health.diagnosis}`
  );
}
