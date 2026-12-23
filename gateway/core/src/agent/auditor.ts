import type { DelegationTrace } from "./distillation.js";

export interface AuditEvidence {

  artifacts: Array<{ path: string; state: string }>;

  check?: { command: string; passed: boolean; output?: string };

  toolArtifacts: Array<{ id: string; tool: string; basis: "observed" | "claimed"; bytes: number }>;

  failed: boolean;
}

export interface AuditVerdict {

  ok: boolean;

  reason: string;
}

export type Auditor = (evidence: AuditEvidence) => Promise<AuditVerdict>;

export const ruleBaseline: Auditor = async (e) => {
  if (e.failed) return { ok: false, reason: "the delegate reported failure" };
  if (e.check) {
    return e.check.passed
      ? { ok: true, reason: `the postcondition \`${e.check.command}\` passed` }
      : { ok: false, reason: `the postcondition \`${e.check.command}\` failed` };
  }
  if (e.artifacts.length > 0) {
    const changed = e.artifacts.filter((a) => a.state === "created" || a.state === "modified");
    return changed.length === e.artifacts.length
      ? { ok: true, reason: `every declared artifact changed (${changed.map((a) => a.path).join(", ")})` }
      : {
          ok: false,
          reason: `declared artifacts did not change: ${e.artifacts
            .filter((a) => a.state !== "created" && a.state !== "modified")
            .map((a) => `${a.path} ${a.state}`)
            .join(", ")}`,
        };
  }
  return { ok: false, reason: "nothing was checked, so nothing is established" };
};

export interface AuditorScore {

  n: number;
  agreed: number;

  falsePositives: number;

  falseNegatives: number;
  agreement: number | null;

  failureRecall: number | null;
}

export async function scoreAuditor(
  auditor: Auditor,
  traces: DelegationTrace[],
  evidenceOf: (t: DelegationTrace) => AuditEvidence,
): Promise<AuditorScore> {
  const labelled = traces.filter((t) => t.outcome === "verified" || t.outcome === "unverified");
  let agreed = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let failures = 0;
  let failuresCaught = 0;

  for (const t of labelled) {
    const truth = t.outcome === "verified";
    if (!truth) failures++;
    const verdict = await auditor(evidenceOf(t));
    if (verdict.ok === truth) {
      agreed++;
      if (!truth) failuresCaught++;
    } else if (verdict.ok) {
      falsePositives++;
    } else {
      falseNegatives++;
    }
  }

  return {
    n: labelled.length,
    agreed,
    falsePositives,
    falseNegatives,

    agreement: labelled.length === 0 ? null : agreed / labelled.length,
    failureRecall: failures === 0 ? null : failuresCaught / failures,
  };
}

export const MIN_AGREEMENT = 0.9;
export const MIN_FAILURE_RECALL = 0.8;
export const MIN_AUDIT_SAMPLE = 20;

export interface AuditorAcceptance {
  accept: boolean;
  reason: string;
}

export function acceptAuditor(score: AuditorScore): AuditorAcceptance {
  if (score.n < MIN_AUDIT_SAMPLE) {
    return { accept: false, reason: `measured on ${score.n} cases, below the minimum of ${MIN_AUDIT_SAMPLE}` };
  }
  if (score.agreement == null || score.agreement < MIN_AGREEMENT) {
    return { accept: false, reason: `agrees with the runtime ${((score.agreement ?? 0) * 100).toFixed(0)}% of the time` };
  }
  if (score.failureRecall == null) {
    return { accept: false, reason: "no failures in the sample, so its ability to catch one is untested" };
  }
  if (score.failureRecall < MIN_FAILURE_RECALL) {
    return {
      accept: false,
      reason: `catches only ${(score.failureRecall * 100).toFixed(0)}% of the failures the runtime caught`,
    };
  }
  return {
    accept: true,
    reason: `${((score.agreement ?? 0) * 100).toFixed(0)}% agreement and ${(score.failureRecall * 100).toFixed(0)}% failure recall on ${score.n} cases`,
  };
}

export function auditEvidenceFrom(trace: DelegationTrace): AuditEvidence {
  return {
    artifacts: trace.artifacts ?? [],
    toolArtifacts: [],
    failed: trace.outcome === "failed",
  };
}

export function auditableTraces(traces: readonly DelegationTrace[]): DelegationTrace[] {
  return traces.filter(
    (t) => (t.outcome === "verified" || t.outcome === "unverified") && (t.artifacts?.length ?? 0) > 0,
  );
}

export async function auditorReadiness(traces: readonly DelegationTrace[]): Promise<{
  baseline: AuditorScore;
  acceptance: AuditorAcceptance;
  cases: number;
  verdict: string;
}> {
  const cases = auditableTraces(traces);
  const baseline = await scoreAuditor(ruleBaseline, [...cases], auditEvidenceFrom);
  const acceptance = acceptAuditor(baseline);

  const withheld = traces.filter(
    (t) => (t.outcome === "verified" || t.outcome === "unverified") && (t.artifacts?.length ?? 0) === 0,
  ).length;
  const alsoSaying = withheld === 0
    ? ""
    : ` ${withheld} other ${withheld === 1 ? "piece was" : "pieces were"} judged by a postcondition alone,` +
      ` which leaves an auditor nothing to look at; only pieces that named a file can score one.`;
  if (cases.length < MIN_AUDIT_SAMPLE) {
    return {
      baseline,
      acceptance,
      cases: cases.length,
      verdict:
        `${cases.length} scorable ${cases.length === 1 ? "piece" : "pieces"} against the ` +
        `${MIN_AUDIT_SAMPLE} needed. Nothing can be said about an auditor here yet, trained or otherwise.` +
        alsoSaying,
    };
  }
  const agreement = baseline.agreement === null ? "unmeasured" : `${Math.round(baseline.agreement * 100)}%`;
  const recall = baseline.failureRecall === null ? "no failures to catch" : `${Math.round(baseline.failureRecall * 100)}% of failures caught`;
  return {
    baseline,
    acceptance,
    cases: cases.length,

    verdict:
      `The rules alone agree ${agreement} over ${cases.length} scorable pieces, ${recall}. ` +
      `A trained auditor has to beat that.${alsoSaying}`,
  };
}
