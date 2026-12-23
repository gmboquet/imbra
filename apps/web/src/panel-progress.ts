import {
  chip,
  element,
  emptyState,
  formatSeconds,
  label,
  type PanelDefinition,
} from "./panel-frame.js";
import { t } from "./i18n.js";
import { count } from "./presentation.js";
import {
  progressOf,
  type PhaseSegment,
  type Phases,
  type PlanCoverage,
  type Progress,
  type TimeSplit,
} from "./progress.js";
import type { ResearchRun } from "./research-run.js";

/**
 * How far a run got, in the five numbers that decide whether its answer is worth reading.
 *
 * Every one of them is a denominator the existing progress bar does not have. Call count has no known
 * end — the model runs more calls than it planned, every time. Plan count is passed before the run
 * finishes. So this counts outcomes instead, and puts the one that matters first: sub-tasks that named
 * a tool nobody ever called.
 *
 * The strip is small on purpose. It is meant to sit above the work, be read in a glance, and be
 * correct — which mostly means saying nothing where the run measured nothing, rather than drawing a
 * bar whose length is a decision the view made.
 */

export const progressPanel: PanelDefinition = {
  type: "progress",
  get name() { return t("panel.progress"); },
  minWidth: 240,
  minHeight: 120,
  expresses: ["call"],
  mount(body, context) {
    const run = context.run;
    const stage = element("div", "wb-stage wb-progress");
    /*
     * Pinned under the title bar rather than docked as a tab, which is what it was written to be.
     *
     * The blocks run across instead of down, and the whole thing is two lines tall — a strip a reader
     * takes in without deciding to. As a tab it was a panel somebody had to choose, and how far a run
     * got is the question every reading of one starts with.
     */
    if (context.params["strip"] === true) stage.classList.add("is-strip");
    body.append(stage);

    if (run === null || run.calls.length === 0) {
      stage.append(
        emptyState(run?.absences["chain"] ?? t("panels.noRunIsLoadedSo4")),
      );
      return { subtitle: () => "no run" };
    }

    /*
     * Which nodes light up for which call, declared as they are built rather than scraped back out.
     *
     * Scraping was how this went wrong once already: the map was read with `querySelectorAll` against
     * `dataset["callID"]`, which the DOM writes as `data-call-i-d`, so it matched nothing and every
     * highlight in this panel was quietly dead. Registering each node as it is made cannot drift from
     * the markup, because it *is* the markup.
     */
    const marked = new Map<string, HTMLElement[]>();
    const register = (callID: string, node: HTMLElement): void => {
      marked.set(callID, [...(marked.get(callID) ?? []), node]);
    };

    const progress = progressOf(run);
    if (context.params["strip"] === true) {
      stripBody(stage, progress, run, context.instanceID, context.bus, register, (id) => mark(id, false));
    } else {
      stage.append(
        verdictLine(progress),
        coverageBlock(progress.coverage),
        // Every call in a segment reaches its segment, not only the first: selecting call-30 elsewhere
        // should light the block it happened in.
        phaseBlock(progress, register),
        timeBlock(progress.time),
        failureBlock(progress, run, context.instanceID, context.bus, register, (id) => mark(id, false)),
      );
    }
    if (progress.inFlight !== null) {
      const waiting = waitingLine(progress);
      stage.append(waiting);
      register(progress.inFlight.callID, waiting);
    }

    /*
     * Also called from this panel's own click handlers.
     *
     * The workspace does not deliver a selection back to the panel that published it — a panel that
     * scrolls on react would otherwise fight the click that caused it. Which leaves a button that
     * lights up everywhere except where somebody pressed it, and reads as a button that did nothing.
     */
    function mark(callID: string | null, scroll: boolean): void {
      for (const nodes of marked.values()) {
        for (const node of nodes) node.classList.remove("is-selected");
      }
      if (callID === null) return;
      for (const node of marked.get(callID) ?? []) {
        node.classList.add("is-selected");
        // Absent in the test fixture's DOM, and a panel is not worth crashing over a scroll.
        if (scroll && typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" });
      }
    }

    return {
      subtitle: () => subtitleOf(progress),
      compact: () => compactOf(progress),
      react: (selection) => mark(selection?.kind === "call" ? selection.callID : null, true),
    };
  },
};

function subtitleOf(progress: Progress): string {
  const { coverage } = progress;
  const never = coverage.neverAttempted;
  return [
    `${coverage.completed}/${coverage.listed} complete`,
    never > 0 ? `${never} never attempted` : null,
    progress.verification.state === "rejected" ? "rejected" : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

function compactOf(progress: Progress): string {
  const { coverage, failures } = progress;
  return (
    `${coverage.completed} of ${coverage.listed} planned sub-tasks completed, ` +
    `${coverage.neverAttempted} never attempted; ${failures.count} of ${failures.of} calls failed. ` +
    progress.verification.line
  );
}

/* --------------------------------------------------------------------------------- as a strip */

/**
 * The same findings in two lines, because pinned above the dock is where this belongs.
 *
 * Not the panel's blocks squeezed. Squeezing them put four full-width sections above the workspace
 * and pushed the panels off the bottom of the screen — a strip taking the room the thing it describes
 * needed. So the strip is its own rendering: the numbers, the two meters, and nothing that explains
 * itself in a sentence. Every explanation is still a pointer away, in the `title` of its block.
 */
function stripBody(
  stage: HTMLElement,
  progress: Progress,
  run: ResearchRun,
  origin: string,
  bus: { publish(selection: { kind: "call"; callID: string } | null, origin?: string): void },
  register: (callID: string, node: HTMLElement) => void,
  mark: (callID: string) => void,
): void {
  const { coverage, phases, time, failures, verification } = progress;

  const verdict = element("span", "wb-strip-verdict");
  if (verification.state === "rejected") {
    verdict.classList.add("is-rejected");
    verdict.append(chip("REJECTED", "bad"));
  } else if (verification.state === "passed") {
    verdict.append(chip("PASSED", "good"));
  } else {
    verdict.append(chip(verification.state === "not-verified" ? "RUNNING" : "NO VERDICT", "warn"));
  }
  /*
   * The chip carries the word and the span carries the count, because together they were saying it
   * twice: "REJECTED rejected · 16 of 38 claims unsupported", and on a run nobody checked, "NO
   * VERDICT no verdict recorded". A verdict with nothing counted says it once, on the chip, and
   * keeps the sentence one hover away like everything else on this strip.
   */
  verdict.title = verification.line;
  if (verification.detail !== null) verdict.append(element("span", "wb-strip-text", verification.detail));

  const plan = element("div", "wb-strip-cell");
  plan.title = coverage.countsDisagree
    ? t("panels.subTasksListedTheRun", { listed: coverage.listed, declared: String(coverage.declared) })
    : t("panels.subTasksListed", { listed: coverage.listed });
  plan.append(label("plan"));
  plan.append(coverageTrack(coverage));
  plan.append(element("span", "wb-strip-text", t("panels.done", { completed: coverage.completed, listed: coverage.listed })));
  // The one nobody shows, so it is marked rather than given a place in a list.
  if (coverage.neverAttempted > 0) plan.append(chip(`${coverage.neverAttempted} NEVER ATTEMPTED`, "bad"));
  if (coverage.undetermined > 0) {
    plan.append(element("span", "wb-dim wb-strip-text", t("panels.cannotBeTold", { undetermined: coverage.undetermined })));
  }

  const phaseCell = element("div", "wb-strip-cell");
  phaseCell.title = phases.why;
  phaseCell.append(label("phases"));
  phaseCell.append(phaseTrack(phases, register));
  phaseCell.append(
    element("span", "wb-dim wb-strip-text", t("panels.switches", { count: count(phases.segments.length, t("panels.kind")), switches: phases.switches })),
  );

  const timeCell = element("div", "wb-strip-cell");
  timeCell.title = time.why ?? t("panels.toolTimeAgainstTheRun");
  timeCell.append(label("time"));
  timeCell.append(element("span", "wb-strip-text", formatSeconds(time.elapsedSeconds)));
  // Not a zero and not a blank: this run measured no tool time, and the strip says which.
  if (time.toolFraction === null) timeCell.append(chip("TOOL TIME NOT MEASURED", "plain"));
  else timeCell.append(element("span", "wb-strip-text", t("panels.tools2", { toFixed: (time.toolFraction * 100).toFixed(0) })));

  const failCell = element("div", "wb-strip-cell");
  failCell.append(label("failures"));
  if (failures.count === 0 && failures.refused === 0) {
    failCell.append(element("span", "wb-dim wb-strip-text", t("panels.noneOf2", { of: failures.of })));
  } else {
    for (const callID of failures.callIDs.slice(0, 4)) {
      const button = element("button", "wb-link wb-progress-link", callID);
      (button as HTMLButtonElement).type = "button";
      button.title = run.byCallID.get(callID)?.tool ?? callID;
      button.addEventListener("click", () => {
        bus.publish({ kind: "call", callID }, origin);
        mark(callID);
      });
      register(callID, button);
      failCell.append(button);
    }
    if (failures.callIDs.length > 4) {
      failCell.append(element("span", "wb-dim wb-strip-text", `+${failures.callIDs.length - 4}`));
    }
    // Kept apart here as everywhere: a tool that said no is not a call that broke.
    if (failures.refused > 0) failCell.append(chip(`${failures.refused} REFUSED`, "warn"));
  }

  stage.append(verdict, plan, phaseCell, timeCell, failCell);
}

/** The coverage meter alone, for the strip. */
function coverageTrack(coverage: PlanCoverage): HTMLElement {
  const track = element("div", "wb-strip wb-strip-inline");
  const parts: Array<[string, number]> = [
    ["good", coverage.completed],
    ["warn", coverage.withFailures],
    ["bad", coverage.neverAttempted],
    ["none", coverage.undetermined],
  ];
  const whole = Math.max(parts.reduce((total, [, n]) => total + n, 0), 1);
  for (const [tone, n] of parts) {
    if (n === 0) continue;
    const seg = element("span", `wb-strip-part is-${tone}`);
    seg.style.width = `${((n / whole) * 100).toFixed(3)}%`;
    track.append(seg);
  }
  return track;
}

/** The phase strip alone, for the strip. */
function phaseTrack(phases: Phases, register: (callID: string, node: HTMLElement) => void): HTMLElement {
  const track = element("div", "wb-strip wb-strip-phases wb-strip-inline");
  for (const segment of phases.segments) {
    const seg = element("span", `wb-strip-part is-phase is-${segment.state}`);
    seg.style.width = `${(segment.share * 100).toFixed(3)}%`;
    seg.title = phaseTitle(segment, phases.widthBasis);
    for (const callID of segment.callIDs) register(callID, seg);
    track.append(seg);
  }
  return track;
}

/* ------------------------------------------------------------------------------------- verdict */

/**
 * The verdict first, and in a colour a passing run does not get.
 *
 * A run that finished and a run whose answer survived checking are different findings, and a strip
 * that reports only the first has told the reader the work is done while leaving out that its
 * conclusion was thrown away.
 */
function verdictLine(progress: Progress): HTMLElement {
  const { verification } = progress;
  const box = element("div", "wb-verdict wb-progress-verdict");
  if (verification.state === "rejected") {
    box.classList.add("is-rejected");
    box.append(chip("REJECTED", "bad"));
  } else if (verification.state === "passed") {
    box.classList.add("is-passed");
    box.append(chip("PASSED", "good"));
  } else if (verification.state === "not-verified") {
    box.append(chip("RUNNING", "warn"));
  } else {
    box.append(chip("NO VERDICT", "warn"));
  }
  box.append(element("span", "wb-verdict-why", verification.line));
  if (verification.stoppedReason !== null) {
    box.append(element("span", "wb-verdict-count", verification.stoppedReason));
  }
  return box;
}

/* ------------------------------------------------------------------------------ plan coverage */

/**
 * The plan, as four outcomes rather than a fraction.
 *
 * `Never attempted` is given its own segment and its own colour because it is the finding: a run can
 * complete every step it started and still have skipped the one that would have changed the answer.
 * `Undetermined` gets a fourth segment rather than being folded into either neighbour — a step that
 * named no tool cannot be scored, and scoring it anyway invents a result.
 */
function coverageBlock(coverage: PlanCoverage): HTMLElement {
  const box = element("div", "wb-progress-block");
  const head = element("div", "wb-progress-head");
  head.append(label("plan coverage"));
  head.append(
    element("span", "wb-progress-head-note", t("panels.listed", { count: count(coverage.listed, t("panels.subTask")) })),
  );
  box.append(head);

  const track = element("div", "wb-strip");
  const parts: Array<[string, number, string]> = [
    ["good", coverage.completed, "completed"],
    ["warn", coverage.withFailures, "attempted, with failures"],
    ["bad", coverage.neverAttempted, "never attempted"],
    ["none", coverage.undetermined, "cannot be told from the trace"],
  ];
  const whole = parts.reduce((total, [, n]) => total + n, 0);
  for (const [tone, n, why] of parts) {
    if (n === 0) continue;
    const seg = element("span", `wb-strip-part is-${tone}`);
    seg.style.width = `${((n / Math.max(whole, 1)) * 100).toFixed(3)}%`;
    seg.title = `${n} ${why}`;
    track.append(seg);
  }
  box.append(track);

  const legend = element("div", "wb-progress-legend");
  for (const [tone, n, why] of parts) {
    const item = element("span", "wb-progress-legend-item");
    item.append(element("span", `wb-swatch is-${tone}`), element("span", "wb-num", String(n)));
    item.append(element("span", "wb-progress-legend-text", why));
    if (n === 0) item.classList.add("wb-dim");
    legend.append(item);
  }
  box.append(legend);

  /*
   * The run's own count, when it disagrees with what the run listed.
   *
   * Rendering either number alone would make the denominator a choice the reader cannot see, and the
   * disagreement is itself a fact about the record worth reading. This run's counts agree, so the
   * paragraph below does not appear for it; it exists for the run whose model miscounted its own plan.
   */
  if (coverage.countsDisagree) {
    box.append(
      element(
        "p",
        "wb-note",
        t("panels.theRunSOwnPlan", { declared: String(coverage.declared), listed: coverage.listed }) +
          t("panels.bothAreShownTheBar"),
      ),
    );
  }
  return box;
}

/* ------------------------------------------------------------------------------------- phases */

function phaseBlock(
  progress: Progress,
  register: (callID: string, node: HTMLElement) => void,
): HTMLElement {
  const { phases } = progress;
  const box = element("div", "wb-progress-block");
  const head = element("div", "wb-progress-head");
  head.append(label("phases"));
  head.append(
    element(
      "span",
      "wb-progress-head-note",
      // The thrash as a number. A strip drawn with one segment per switch is unreadable at this
      // width; a strip drawn per kind looks like a run that proceeded in order, which it did not.
      t("panels.ofDataMovedBetweenThem", { count: count(phases.segments.length, t("panels.kind")), switches: phases.switches }),
    ),
  );
  box.append(head);

  const track = element("div", "wb-strip wb-strip-phases");
  for (const segment of phases.segments) {
    const seg = element("span", `wb-strip-part is-phase is-${segment.state}`);
    seg.style.width = `${(segment.share * 100).toFixed(3)}%`;
    seg.title = phaseTitle(segment, phases.widthBasis);
    for (const callID of segment.callIDs) register(callID, seg);
    track.append(seg);
  }
  box.append(track);

  const legend = element("div", "wb-progress-legend");
  for (const segment of phases.segments) {
    const item = element("span", "wb-progress-legend-item");
    item.append(element("span", `wb-swatch is-${segment.state}`));
    item.append(element("span", "wb-progress-legend-text", segment.name));
    item.append(element("span", "wb-num wb-dim", String(segment.calls)));
    if (segment.failed > 0) item.append(chip(`${segment.failed} FAILED`, "bad"));
    if (segment.refused > 0) item.append(chip(`${segment.refused} REFUSED`, "warn"));
    item.title = phaseTitle(segment, phases.widthBasis);
    legend.append(item);
  }
  box.append(legend, element("p", "wb-note", phases.why));
  return box;
}

function phaseTitle(segment: PhaseSegment, widthBasis: string): string {
  const time = segment.seconds === null ? t("panels.untimed") : formatSeconds(segment.seconds);
  const trouble = [
    segment.failed > 0 ? `${segment.failed} failed` : null,
    segment.refused > 0 ? `${segment.refused} refused` : null,
  ].filter((part): part is string => part !== null);
  return [
    segment.name,
    count(segment.calls, t("panels.call")),
    time,
    ...trouble,
    t("panels.widthBy", { widthBasis }),
  ].join(" · ");
}

/* --------------------------------------------------------------------------------- the clock */

/**
 * Tool time against everything else, when both were measured.
 *
 * The gap is the model and the verifier and it is usually the majority of the run — the number that
 * decides what a run costs, and one this application has never shown. When either half is unmeasured
 * the bar is replaced by the sentence saying so: a percentage over an absent numerator is exactly the
 * figure that ends up quoted.
 */
function timeBlock(time: TimeSplit): HTMLElement {
  const box = element("div", "wb-progress-block");
  const head = element("div", "wb-progress-head");
  head.append(label("where the time went"));
  head.append(
    element("span", "wb-progress-head-note", t("panels.wallClock", { formatSeconds: formatSeconds(time.elapsedSeconds) })),
  );
  box.append(head);

  if (time.toolFraction === null) {
    box.append(element("p", "wb-note", time.why ?? t("panels.notMeasured")));
    return box;
  }

  const track = element("div", "wb-strip");
  const tools = element("span", "wb-strip-part is-tools");
  tools.style.width = `${(time.toolFraction * 100).toFixed(3)}%`;
  tools.title = t("panels.insideTools", { formatSeconds: formatSeconds(time.toolSeconds) });
  const other = element("span", "wb-strip-part is-other");
  other.style.width = `${((1 - time.toolFraction) * 100).toFixed(3)}%`;
  other.title = t("panels.inTheModelAndThe", { formatSeconds: formatSeconds(time.otherSeconds) });
  track.append(tools, other);
  box.append(track);

  const legend = element("div", "wb-progress-legend");
  const percent = (fraction: number): string => `${(fraction * 100).toFixed(1)}%`;
  const toolItem = element("span", "wb-progress-legend-item");
  toolItem.append(element("span", "wb-swatch is-tools"));
  toolItem.append(element("span", "wb-num", percent(time.toolFraction)));
  toolItem.append(element("span", "wb-progress-legend-text", t("panels.tools", { formatSeconds: formatSeconds(time.toolSeconds) })));
  const otherItem = element("span", "wb-progress-legend-item");
  otherItem.append(element("span", "wb-swatch is-other"));
  otherItem.append(element("span", "wb-num", percent(1 - time.toolFraction)));
  otherItem.append(
    element("span", "wb-progress-legend-text", t("panels.modelAndVerifier", { formatSeconds: formatSeconds(time.otherSeconds) })),
  );
  legend.append(toolItem, otherItem);
  box.append(legend);
  return box;
}

/* ------------------------------------------------------------------------------- what failed */

function failureBlock(
  progress: Progress,
  run: ResearchRun,
  origin: string,
  bus: { publish(selection: { kind: "call"; callID: string } | null, origin?: string): void },
  register: (callID: string, node: HTMLElement) => void,
  mark: (callID: string) => void,
): HTMLElement {
  const { failures } = progress;
  const box = element("div", "wb-progress-block");
  const head = element("div", "wb-progress-head");
  head.append(label("failures"));
  head.append(
    element(
      "span",
      "wb-progress-head-note",
      failures.count === 0 && failures.refused === 0
        ? t("panels.noneOf", { count: count(failures.of, t("panels.call")) })
        : t("panels.ofCallsFailed", { count: failures.count, of: failures.of }),
    ),
  );
  box.append(head);

  if (failures.count === 0 && failures.refused === 0) {
    box.append(element("p", "wb-note", t("panels.everyCallInThisRun")));
    return box;
  }

  const links = element("div", "wb-progress-links");
  for (const callID of failures.callIDs) {
    const call = run.byCallID.get(callID);
    const button = element("button", "wb-link wb-progress-link", `${callID} ${call?.tool ?? ""}`.trim());
    (button as HTMLButtonElement).type = "button";
    register(callID, button);
    button.addEventListener("click", () => {
      bus.publish({ kind: "call", callID }, origin);
      mark(callID);
    });
    links.append(button);
  }
  box.append(links);

  /*
   * A tool that said no, kept apart from a call that broke.
   *
   * `apparent_velocity` was asked to fit a line through two stations and returned
   * `{"error": "need at least 3 stations"}` with `ok` true. The runtime counts that as a success and
   * every existing view renders it as one. It is not a platform failure and it is not work getting
   * done, and collapsing it into either overstates one of them.
   */
  if (failures.refused > 0) {
    const refusedHead = element("div", "wb-progress-head");
    refusedHead.append(label("refused"));
    refusedHead.append(
      element(
        "span",
        "wb-progress-head-note",
        t("panels.theRuntimeRecordedAsSuccessful", { count: count(failures.refused, t("panels.call")) }),
      ),
    );
    box.append(refusedHead);
    const refusedLinks = element("div", "wb-progress-links");
    for (const item of failures.refusals) {
      const button = element("button", "wb-link wb-progress-link", `${item.callID} ${item.tool}`);
      (button as HTMLButtonElement).type = "button";
      register(item.callID, button);
      button.title = item.why;
      button.append(chip("REFUSED", "warn"));
      button.addEventListener("click", () => {
        bus.publish({ kind: "call", callID: item.callID }, origin);
        mark(item.callID);
      });
      refusedLinks.append(button);
    }
    box.append(refusedLinks);
  }
  return box;
}

/* --------------------------------------------------------------------------------- in flight */

/**
 * What the run is waiting on, while it is waiting.
 *
 * The reference run spent four calls sitting on a dead socket for 75.01 seconds each — the platform's
 * default connect timeout — and returned nothing from any of them. Five minutes of wall clock that
 * every view renders identically to five minutes of work. Named here as it happens, rather than found
 * afterwards by somebody auditing a trace.
 */
function waitingLine(progress: Progress): HTMLElement {
  const flight = progress.inFlight!;
  const box = element("div", "wb-progress-waiting");
  box.append(chip("WAITING", "warn"));
  box.append(element("span", "wb-progress-waiting-tool", flight.tool));
  box.append(
    element(
      "span",
      "wb-num",
      flight.elapsedSeconds === null ? t("panels.elapsedNotKnown") : formatSeconds(flight.elapsedSeconds),
    ),
  );
  return box;
}
