import { t } from "./i18n.js";
import { readCodingRun, readCodingRuns, readCodingActivity, type CodingRun, type CodingActivity } from "./coding-work.js";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] => { const n = document.createElement(tag); n.textContent = text; return n; };
const label = (status: CodingRun["status"]): string => status === "checked" ? t("teamrun.codingChecked") : status === "partial" ? t("teamrun.codingPartial") : t("teamrun.codingUnchanged");
const pre = (text: string, name: string): HTMLElement => { const n = el("pre", text); n.tabIndex = 0; n.setAttribute("aria-label", name); return n; };
const fold = (name: string, ...nodes: HTMLElement[]): HTMLDetailsElement => { const n = el("details"); n.append(el("summary", name), ...nodes); return n; };
function facts(values: [string, string][]): HTMLElement {
  const n = el("dl"); n.className = "team-project-facts";
  for (const [k, v] of values) n.append(el("dt", k), el("dd", v));
  return n;
}
export function renderCodingRun(raw: unknown): HTMLElement {
  const box = el("details"); box.className = "coding-run-record";
  let run: CodingRun;
  try { run = readCodingRun(raw); } catch { box.append(el("summary", t("teamrun.codingUnavailable"))); return box; }
  box.dataset["disclosureKey"] = `coding-${run.id}`;
  box.append(el("summary", `${label(run.status)} · ${run.finishedAt}`), el("p", run.summary), el("p", t("teamrun.codingAcceptance")),
    facts([[t("teamrun.codingRunId"), run.id], [t("teamrun.codingTerminal"), run.terminal], [t("teamrun.base"), run.base], [t("teamrun.codingHead"), run.head]]));
  if (run.paths.length) box.append(fold(t("teamrun.paths"), pre(run.paths.join("\n"), t("teamrun.paths"))));
  const checks = fold(`${t("teamrun.codingChecks")} · ${run.checks.length}`, el("p", t("teamrun.codingCheckHelp")));
  for (const check of run.checks) checks.append(fold(`${check.passed ? t("teamrun.checkPassed") : t("teamrun.checkFailed")} · ${check.observedAt}`,
    pre(check.command, t("teamrun.checkExecutedCommand")), pre(check.output || t("teamrun.checkOutputEmpty"), t("teamrun.checkOutput")),
    facts([[t("teamrun.codingBefore"), check.before], [t("teamrun.codingAfter"), check.after], [t("teamrun.codingElapsed"), String(check.elapsedMs)]])));
  const checkpoints = fold(`${t("teamrun.codingCheckpoints")} · ${run.checkpoints.length}`, el("p", t("teamrun.codingCheckpointHelp")));
  for (const c of run.checkpoints) checkpoints.append(fold(`${c.status} · ${c.taskId}`,
    facts([[t("teamrun.branch"), c.branch], [t("teamrun.base"), c.base], [t("teamrun.candidate"), c.candidate], [t("teamrun.previous"), c.previous], ...(c.integrated ? [[t("teamrun.commit"), c.integrated] as [string, string]] : [])]),
    pre(c.paths.join("\n"), t("teamrun.paths")), ...(c.conflicts.length ? [pre(c.conflicts.join("\n"), t("teamrun.conflicts"))] : [])));
  box.append(checks, checkpoints);
  return box;
}
export function renderCodingHistory(raw: unknown): HTMLElement | null {
  if (raw === undefined) return null;
  const section = el("section"); section.className = "coding-work"; section.append(el("h3", t("teamrun.codingHistory")));
  try {
    const runs = readCodingRuns(raw)!;
    section.append(el("p", t("teamrun.codingHistoryHelp")));
    if (!runs.length) section.append(el("p", t("teamrun.codingEmpty")));
    for (const run of [...runs].reverse()) section.append(renderCodingRun(run));
  } catch { section.append(el("p", t("teamrun.codingUnavailable"))); }
  return section;
}
export function renderCodingActivity(raw: CodingActivity): HTMLElement {
  const activity = readCodingActivity(raw) ?? { jobs: [], jobsUnavailable: true };
  const box = fold(t("teamrun.codingActivity")); box.className = "team-run-receipt coding-work"; box.dataset["disclosureKey"] = "coding-activity";
  if (activity.projectId) box.append(el("p", `${t("teamrun.project")}: ${activity.projectId}`));
  if (activity.result) box.append(renderCodingRun(activity.result));
  if (activity.jobs.length || activity.jobsUnavailable) {
    box.append(el("h4", t("teamrun.codingJobs")), el("p", t("teamrun.codingJobsHelp")));
    if (activity.jobsUnavailable) box.append(el("p", t("teamrun.codingJobsUnavailable")));
    for (const job of activity.jobs) {
      const state = job.state === "running" ? t("teamrun.jobRunningObserved") : job.state === "exited" ? t("teamrun.jobExited") : job.state === "interrupted" ? t("teamrun.jobInterrupted") : job.state === "cancelled" ? t("teamrun.jobCancelled") : t("teamrun.jobTimedOut");
      const row = fold(`${state} · ${job.command.split("\n")[0]!.slice(0, 100)}`, pre(job.command, t("teamrun.checkExecutedCommand")),
        facts([[t("teamrun.jobIdentity"), job.job_id], [t("teamrun.jobObserved"), job.observedAt], [t("teamrun.jobExitCode"), job.exit_code === null ? t("teamrun.jobNoExit") : String(job.exit_code)], [t("teamrun.jobBytes"), String(job.total_bytes)]]));
      row.dataset["disclosureKey"] = `job-${job.key}`;
      if (activity.ended && job.state === "running") row.append(el("p", t("teamrun.jobEndedUnknown")));
      if (job.output_lost) row.append(el("p", t("teamrun.jobOutputLost")));
      if (job.next_cursor !== undefined) row.append(el("p", `${t("teamrun.jobCursor")}: ${job.next_cursor}${job.next_cursor < job.total_bytes ? ` · ${t("teamrun.jobMoreOutput")}` : ""}`));
      if (job.outputObservedAt) row.append(el("p", `${t("teamrun.jobOutput")} · ${job.outputObservedAt}`));
      row.append(job.output === undefined ? el("p", t("teamrun.jobOutputMissing")) : pre(job.output || t("teamrun.jobOutputEmpty"), t("teamrun.jobOutput")));
      box.append(row);
    }
  }
  return box;
}
