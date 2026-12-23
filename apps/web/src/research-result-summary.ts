import { element } from "./panel-frame.js";
import { failuresOf } from "./progress.js";
import type { ResearchRun } from "./research-run.js";
import { translate } from "./i18n.js";

export type ResultDestination = "calls" | "claim-review" | "gap" | "validation";
export interface ResultSummaryOptions {
  recordedModel?: string;
  /** The model a live run reported, used when no model was recorded with the run. */
  model?: string | null;
  recordedReviewer?: string;
  open: (destination: ResultDestination, callID?: string) => void;
}

/** Published facts only: neither a returned answer nor a tool's OK flag admits a scientific claim. */
export function renderResearchResultSummary(run: ResearchRun | null, options: ResultSummaryOptions): HTMLElement {
  const say = (key: string): string => translate(`journey.${key}`);
  const root = element("section", "rw-result-summary");
  root.setAttribute("aria-label", say("resultSummary"));
  root.append(element("h3", "rw-section-label", say("resultSummary")));
  const facts = element("dl", "rw-result-facts");
  const row = (name: string, value: string): void => {
    facts.append(element("dt", "", say(name)), element("dd", "", value));
  };
  const failures = run ? failuresOf(run) : null;
  // Counts of nothing are left out: a failure line reading "Reported failures: 0" beside every clean run was noise.
  row("executionRecord", run?.calls.length
    ? [`${say("calls")}: ${run.calls.length}`, failures!.count ? `${say("failure")}: ${failures!.count}` : "",
      failures!.refused ? `${say("toolRefusals")}: ${failures!.refused}` : ""].filter(Boolean).join(" · ")
    : say("noExecutionRecord"));
  const verdict = run?.verdictPassed === true ? "passed" : run?.verdictPassed === false ? "rejected" : "unknown";
  root.dataset["verdict"] = verdict;
  row("claimReview", say(verdict));
  row("scientificReview", say("separateAssessmentMissing"));
  // A model the run reported counts; one it did not is never inferred, and saying so is the point of the row.
  const recorded = options.recordedModel?.trim();
  const reported = options.model?.trim();
  row(recorded || !reported ? "recordedModel" : "model", recorded || reported || say("notRecorded"));
  if (options.recordedReviewer?.trim()) row("recordedReviewer", options.recordedReviewer);
  row("run", run?.runID || say("noRun"));
  root.append(facts);

  const limits = element("div", "rw-result-limits");
  if (run?.stoppedReason) limits.append(element("p", "", `${say("stopped")}: ${run.stoppedReason}`));
  if (run?.decision?.keyUncertainty) limits.append(element("p", "", `${say("keyUncertainty")}: ${run.decision.keyUncertainty}`));
  const unsupported = run?.claims.filter(claim => claim.verdict === "unsupported").length ?? 0;
  const unchecked = run?.claims.filter(claim => claim.verdict === null).length ?? 0;
  if (unsupported || unchecked) limits.append(element("p", "", `${say("unsupported")}: ${unsupported} · ${say("unchecked")}: ${unchecked}`));
  if (run?.gaps.length) limits.append(element("p", "", `${say("gaps")}: ${run.gaps.length}`));
  if (limits.children.length) root.append(limits);

  const action = (label: string, destination: ResultDestination, callID?: string): HTMLButtonElement => {
    const control = element("button", "rw-button", label); control.type = "button";
    control.dataset["resultTarget"] = destination;
    if (callID) control.dataset["resultCall"] = callID;
    control.addEventListener("click", () => options.open(destination, callID));
    return control;
  };
  const links = element("div", "rw-result-actions");
  if (run?.calls.length) links.append(action(say("sources"), "calls"));
  if (run && (run.claims.length || run.verdictPassed !== null)) links.append(action(say("inspectReview"), "claim-review"));
  if (run?.gaps.length) links.append(action(say("gapReports"), "gap"));
  if (run?.validation !== undefined) links.append(action(say("evaluationRecord"), "validation"));
  if (links.children.length) root.append(links);

  // Every recorded failure stays reachable. Expanding details never controls the visible failure count.
  if (failures && (failures.count || failures.refused)) {
    const detail = element("details", "rw-result-failures");
    detail.append(element("summary", "", say("inspectFailures")));
    const list = element("ul");
    for (const id of failures.callIDs) {
      const item = element("li");
      item.append(action(`${id} · ${run!.byCallID.get(id)?.tool ?? say("notRecorded")}`, "calls", id));
      list.append(item);
    }
    for (const refusal of failures.refusals) {
      const item = element("li");
      item.append(action(`${refusal.callID} · ${refusal.tool}`, "calls", refusal.callID), element("p", "", refusal.why));
      list.append(item);
    }
    detail.append(list); root.append(detail);
  }
  return root;
}
