import { produced, refusal } from "./derivation.js";
import type { ResearchRun } from "./research-run.js";
import type { ToolCallEntry } from "./tool-call.js";

/**
 * How far a run got, measured against something that can actually be reached.
 *
 * Progress here has been one bar over call count, which is the one denominator that cannot work: in
 * every reference run the model executed *more* calls than it planned — 137 against 116, 160 against
 * 136, 143 against 110 — so a plan-denominated bar sails past 100% and a call-denominated bar has no
 * known end. Neither tells a reader the thing they came for, which is whether the work that was
 * planned happened.
 *
 * So this counts sub-tasks, and it counts the three outcomes separately: attempted, completed, and
 * **never attempted**. The last is the number that decides whether an answer is worth anything, and it
 * is the one nobody shows.
 *
 * Nothing here is drawn from a quantity the run did not record. Where the run has no timing — and the
 * reference run has none at all, 137 calls and not one duration — the panel says so and falls back to
 * a basis it names, rather than drawing a strip of equal bars that a reader will take for measurement.
 */

/* ------------------------------------------------------------------------------- plan coverage */

export interface PlanCoverage {
  /** Sub-tasks actually present in the plan. */
  listed: number;
  /** The run's own count of them, which is not always the same number. */
  declared: number | null;
  /** Steps with at least one call behind them. */
  attempted: number;
  /** Attempted, and every call behind them produced something. */
  completed: number;
  /** Attempted, and at least one call behind them failed or refused. */
  withFailures: number;
  /** Named a tool, and no call in the run used it. The number that matters. */
  neverAttempted: number;
  /** Named no tool, so the trace cannot say either way. Not folded into either of the others. */
  undetermined: number;
  /**
   * Whether the run's own count disagrees with what it listed.
   *
   * A plan that grew after it was counted, or a count that went stale, is a fact about the record
   * either way, and picking one number silently would make the bar's denominator a choice nobody could
   * see. This run's declared and listed counts happen to agree; a run whose model miscounted its own
   * plan is the case this exists for.
   */
  countsDisagree: boolean;
}

export function planCoverage(run: ResearchRun): PlanCoverage {
  let attempted = 0;
  let completed = 0;
  let withFailures = 0;
  for (const step of run.plan) {
    if (step.state !== "ran") continue;
    attempted += 1;
    const calls = step.callIDs.map((id) => run.byCallID.get(id)).filter((c): c is ToolCallEntry => !!c);
    // A step whose tool returned `{"error": …}` did not complete, whatever `ok` says about it.
    if (calls.length > 0 && calls.every(produced)) completed += 1;
    else withFailures += 1;
  }
  const listed = run.plan.length;
  return {
    listed,
    declared: run.plannedCount,
    attempted,
    completed,
    withFailures,
    neverAttempted: run.plan.filter((step) => step.state === "not_run").length,
    undetermined: run.plan.filter((step) => step.state === "unlinked").length,
    countsDisagree: run.plannedCount !== null && run.plannedCount !== listed,
  };
}

/* -------------------------------------------------------------------------------------- phases */

export type SegmentState = "pending" | "running" | "done" | "done-with-failures";

export interface PhaseSegment {
  name: string;
  calls: number;
  /** Calls the runtime marked failed. */
  failed: number;
  /**
   * Calls it marked successful whose result is an error.
   *
   * Kept apart here for the same reason it is kept apart in `Failures`, and because the strip is where
   * they would quietly merge: a chip reading `5 FAILED` over four failures and one refusal overstates
   * what the platform detected, in the one place a reader is skimming for exactly that number.
   */
  refused: number;
  /** Seconds inside this segment, or `null` when nothing in it was timed. */
  seconds: number | null;
  state: SegmentState;
  /** Fraction of the strip, on whatever basis `Phases.widthBasis` names. Sums to 1. */
  share: number;
  callIDs: string[];
}

/** Whether the runtime declared these divisions or the view grouped the calls itself. */
export type PhaseBasis = "declared" | "by-modality";
/** What the segment widths are proportional to. */
export type WidthBasis = "elapsed" | "call-count";

export interface Phases {
  segments: PhaseSegment[];
  basis: PhaseBasis;
  widthBasis: WidthBasis;
  /**
   * How many times the run left one segment for another.
   *
   * The reference run does it twenty-one times across nine kinds of data. Drawn as twenty-one slivers
   * the strip is unreadable, and drawn as nine tidy blocks it looks like a run that proceeded in
   * order — which it did not. So the strip is one segment per kind and the thrash is a number beside
   * it, which is legible and does not pretend the order was clean.
   */
  switches: number;
  /** How to read the strip, in words, because both bases above are choices a reader must see. */
  why: string;
}

/**
 * Segments, from whatever the run recorded.
 *
 * This runtime records no phases. It records a modality per call, which is a real division and not the
 * same one — so it is grouped by that and says which, in the same way the chain panel refuses to let
 * execution order pass for dependency.
 */
export function phasesOf(run: ResearchRun, inFlightCallID: string | null = null): Phases {
  const order: string[] = [];
  const grouped = new Map<string, ToolCallEntry[]>();
  let switches = 0;
  let previous: string | null = null;
  for (const call of run.calls) {
    const name = call.modality ?? "not stated";
    if (previous !== null && name !== previous) switches += 1;
    previous = name;
    if (!grouped.has(name)) {
      grouped.set(name, []);
      order.push(name);
    }
    grouped.get(name)!.push(call);
  }

  const timed = run.calls.some((call) => call.durationSeconds !== null);
  const widthBasis: WidthBasis = timed ? "elapsed" : "call-count";
  const weigh = (calls: readonly ToolCallEntry[]): number =>
    timed
      ? calls.reduce((total, call) => total + (call.durationSeconds ?? 0), 0)
      : calls.length;
  const whole = run.calls.length === 0 ? 0 : order.reduce((total, name) => total + weigh(grouped.get(name)!), 0);

  const segments = order.map((name): PhaseSegment => {
    const calls = grouped.get(name)!;
    const failed = calls.filter((call) => !call.ok).length;
    const refused = calls.filter((call) => call.ok && refusal(call) !== null).length;
    const running = inFlightCallID !== null && calls.some((call) => call.callID === inFlightCallID);
    return {
      name,
      calls: calls.length,
      failed,
      refused,
      seconds: timed ? weigh(calls) : null,
      // A tool that said no leaves the segment marked, because the work did not happen — but it is
      // named as a refusal rather than counted into the failures.
      state: running ? "running" : failed + refused > 0 ? "done-with-failures" : "done",
      // An equal split when there is no weight to divide, rather than a division by zero that renders
      // as an empty strip a reader would read as "nothing ran".
      share: whole > 0 ? weigh(calls) / whole : order.length > 0 ? 1 / order.length : 0,
      callIDs: calls.map((call) => call.callID),
    };
  });

  return {
    segments,
    basis: "by-modality",
    widthBasis,
    switches,
    why:
      `Grouped by the modality each call declared; this run records no phases. Widths follow ` +
      (timed ? "measured time inside each group." : "call count, because this run timed no calls."),
  };
}

/* ----------------------------------------------------------------------------------- the clock */

export interface TimeSplit {
  toolSeconds: number | null;
  elapsedSeconds: number | null;
  /** Wall clock that was not inside a tool: the model and the verifier. */
  otherSeconds: number | null;
  /** Tool time as a fraction of the run, or `null` when either half is unmeasured. */
  toolFraction: number | null;
  /** Why the bar cannot be drawn, when it cannot. `null` when it can. */
  why: string | null;
}

/**
 * Tool time against everything else.
 *
 * The gap is the model and the verifier, and it is usually the majority — 62% of one reference run,
 * 76.5% of another. It is the single most decision-relevant number about what a run cost and it
 * appears nowhere else in this application.
 *
 * Both halves have to be measured. A percentage computed from an absent numerator is exactly the sort
 * of figure that gets quoted back, so an unmeasured run gets a sentence instead of a bar.
 */
export function timeSplit(run: ResearchRun): TimeSplit {
  const { toolSeconds, elapsedSeconds } = run;
  if (toolSeconds === null || elapsedSeconds === null || elapsedSeconds <= 0) {
    return {
      toolSeconds,
      elapsedSeconds,
      otherSeconds: null,
      toolFraction: null,
      why:
        toolSeconds === null
          ? `This run timed none of its ${run.calls.length} calls, so how much of it was tool execution is not known.`
          : "This run records no wall clock, so tool time cannot be put against it.",
    };
  }
  // Clamped: overlapping calls can sum past the wall clock, and a bar wider than its own track is a
  // rendering bug that reads as a measurement.
  const inTools = Math.min(toolSeconds, elapsedSeconds);
  return {
    toolSeconds,
    elapsedSeconds,
    otherSeconds: elapsedSeconds - inTools,
    toolFraction: inTools / elapsedSeconds,
    why: null,
  };
}

/* --------------------------------------------------------------------------------- what failed */

export interface Failures {
  /** Calls the runtime marked failed. */
  count: number;
  /**
   * Calls the runtime marked successful whose result is an error.
   *
   * Kept apart from the count above because they are different events with the same consequence: one
   * is the platform saying a call broke, the other is a tool saying it would not do the work. Folding
   * them together would overstate what the runtime detected; dropping them understates what happened.
   */
  refused: number;
  of: number;
  callIDs: string[];
  refusals: Array<{ callID: string; tool: string; why: string }>;
}

export function failuresOf(run: ResearchRun): Failures {
  const refusals = run.calls.flatMap((call) => {
    const why = call.ok ? refusal(call) : null;
    return why === null ? [] : [{ callID: call.callID, tool: call.tool, why }];
  });
  return {
    count: run.calls.filter((call) => !call.ok).length,
    refused: refusals.length,
    of: run.calls.length,
    callIDs: run.calls.filter((call) => !call.ok).map((call) => call.callID),
    refusals,
  };
}

/* ---------------------------------------------------------------------------- what the verifier said */

export type VerificationState = "passed" | "rejected" | "not-verified" | "unknown";

export interface Verification {
  state: VerificationState;
  claims: number;
  unsupported: number;
  stoppedReason: string | null;
  line: string;
  /**
   * What the verdict counted, without the word in front of it.
   *
   * The strip draws the word as a chip, so the line it drew beside that chip repeated it — "REJECTED
   * rejected · 16 of 38 claims unsupported", and for a run nobody checked, "NO VERDICT no verdict
   * recorded". Null where there is nothing counted, which is exactly when the chip already says all
   * of it.
   */
  detail: string | null;
}

/**
 * The verdict, in the words the panel shows.
 *
 * A rejected run must not render as a finished one. Whether it *ran to completion* and whether its
 * answer *survived checking* are different questions, and a workspace that answers only the first has
 * told a reader the run is done and left out that its answer was thrown away.
 */
export function verificationOf(run: ResearchRun, running = false): Verification {
  const unsupported = run.claims.filter((claim) => claim.verdict === "unsupported").length;
  const state: VerificationState =
    run.verdictPassed === true
      ? "passed"
      : run.verdictPassed === false
        ? "rejected"
        : running
          ? "not-verified"
          : "unknown";
  const detail =
    state === "passed"
      ? `${run.claims.length} claims checked`
      : state === "rejected"
        ? `${unsupported} of ${run.claims.length} claims unsupported`
        : state === "not-verified"
          ? "still running"
          : null;
  const line =
    state === "passed"
      ? `passed · ${detail}`
      : state === "rejected"
        ? `rejected · ${detail}`
        : state === "not-verified"
          ? "not yet verified — still running"
          : "no verdict recorded";
  return { state, claims: run.claims.length, unsupported, stoppedReason: run.stoppedReason, line, detail };
}

/* ------------------------------------------------------------------------------------ in flight */

export interface InFlight {
  callID: string;
  tool: string;
  /** How long it has been waiting, when the run says when it started. */
  elapsedSeconds: number | null;
}

/**
 * The call that started and has not come back.
 *
 * A started-at with no duration. The started-at is what makes it a finding rather than an artefact of
 * a run that timed nothing — in that run *every* call has no duration, and calling the last one
 * in-flight would put a live indicator on a run that finished twenty minutes ago.
 *
 * This is how a seventy-five-second dead socket becomes visible while it is happening. The reference
 * run has four of them, each sitting on the platform's default connect timeout and returning nothing,
 * and every existing view draws that identically to five minutes of work.
 */
export function inFlightOf(run: ResearchRun, nowSeconds: number | null = null): InFlight | null {
  const open = run.calls.filter((call) => call.startedAtSeconds !== null && call.durationSeconds === null);
  const last = open[open.length - 1];
  if (last === undefined) return null;
  return {
    callID: last.callID,
    tool: last.tool,
    elapsedSeconds: nowSeconds === null ? null : Math.max(0, nowSeconds - (last.startedAtSeconds ?? 0)),
  };
}

/* -------------------------------------------------------------------------------------- the whole */

export interface Progress {
  coverage: PlanCoverage;
  phases: Phases;
  time: TimeSplit;
  failures: Failures;
  verification: Verification;
  inFlight: InFlight | null;
}

export function progressOf(run: ResearchRun, nowSeconds: number | null = null): Progress {
  const inFlight = inFlightOf(run, nowSeconds);
  return {
    coverage: planCoverage(run),
    phases: phasesOf(run, inFlight?.callID ?? null),
    time: timeSplit(run),
    failures: failuresOf(run),
    verification: verificationOf(run, inFlight !== null),
    inFlight,
  };
}
