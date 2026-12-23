import { derivationsIn } from "./derivation.js";
import { bboxOf, type ResearchRun } from "./research-run.js";
import type { RunReply } from "./run-reply.js";

export const JOURNEY_STAGES = ["overview", "data", "analysis", "map", "knowledge", "review"] as const;
export type JourneyStage = typeof JOURNEY_STAGES[number];

/**
 * What the run on screen is, which decides what the workbench shows for it.
 *
 * `research` has something a stage can show: a call, loaded data, a map layer, a claim, a gap, stored
 * knowledge, a plan or a verdict. `reply` only answered — a chat reply, a picture, a refusal. `nothing`
 * has not run. Every run was drawn as `research`, so a picture request or a one-line answer got a case
 * template, six stage tabs and a sidebar of zeros around a reply it never showed.
 */
export type RunShape = "nothing" | "reply" | "research";

export function runShape(run: ResearchRun | null, reply: RunReply | null): RunShape {
  if (run && (run.calls.length || run.renderables.length || run.wells.length || run.sections.length || run.volumes?.length ||
    run.observations.length || run.matrices.length || run.map_layers.length || run.scenes?.length || run.claims.length ||
    run.gaps.length || run.knowledgeItems.length || run.plan.length || run.verdictPassed !== null)) return "research";
  if (run?.answer.trim() || reply?.text || reply?.picture || reply?.ended || reply?.outcome || reply?.model ||
      reply?.evidenceBrief !== undefined || reply?.evidenceReview !== undefined) return "reply";
  return "nothing";
}

/** The stages this run has something for, in order. Overview always; a stage with nothing to show is not offered. */
export function stagesWithContent(run: ResearchRun | null): JourneyStage[] {
  if (!run) return ["overview"];
  const has: Record<Exclude<JourneyStage, "overview">, boolean> = {
    data: run.renderables.length + run.wells.length + run.sections.length + (run.volumes?.length ?? 0) +
      run.observations.length + run.matrices.length > 0,
    analysis: run.calls.length > 0,
    map: run.map_layers.length + (run.scenes?.length ?? 0) > 0 || run.calls.some((call) => bboxOf(call) !== null),
    knowledge: run.knowledgeItems.length > 0,
    review: run.claims.length > 0 || run.answer.trim() !== "" || run.gaps.length > 0 || run.verdictPassed !== null ||
      run.validation !== undefined,
  };
  return JOURNEY_STAGES.filter((stage) => stage === "overview" || has[stage]);
}

/** Counts describe records available to this client, never completeness of the scientific search. */
export function journeyFacts(run: ResearchRun | null) {
  const derivations = derivationsIn(run?.calls ?? []);
  return {
    calls: run?.calls.length ?? 0,
    assets: (run?.renderables.length ?? 0) + (run?.observations.length ?? 0) + (run?.wells.length ?? 0) + (run?.sections.length ?? 0) + (run?.volumes?.length ?? 0),
    layers: run?.map_layers.length ?? 0,
    claims: run?.claims.length ?? 0,
    supported: run?.claims.filter(claim => claim.verdict === "supported").length ?? 0,
    unsupported: run?.claims.filter(claim => claim.verdict === "unsupported").length ?? 0,
    unchecked: run?.claims.filter(claim => claim.verdict === null).length ?? 0,
    unlinked: run?.claims.filter(claim => claim.supportingCallIDs === null).length ?? 0,
    failed: run?.calls.filter(call => !call.ok).length ?? 0,
    unattempted: run?.plan.filter(step => step.state === "not_run").length ?? 0,
    gaps: run?.gaps.length ?? 0,
    derivations,
    recomputed: derivations.filter(item => item.check.state === "agrees").length,
    differs: derivations.filter(item => item.check.state === "differs").length,
    verdict: run?.verdictPassed === true ? "passed" : run?.verdictPassed === false ? "rejected" : "unknown",
  };
}

/** Same-run heartbeats with no new evidence should not rebuild the reader's focused control. */
export function journeyRevision(run: ResearchRun | null, objective: string, reply: RunReply | null = null): string {
  if (!run) return JSON.stringify([objective, null, reply]);
  return JSON.stringify([objective, reply, run.runID, run.calls, run.plan, run.answer, run.claims,
    run.verdictPassed, run.decision, run.stoppedReason, run.renderables.map(item => item.id),
    run.map_layers, run.observations, run.gaps, run.volumes, run.wells, run.validation]);
}
