import type { ClientGateway } from "./gateway.js";
import type { CodeProjectDetail } from "./team-execution.js";
import { readGitHubConnection, readGitHubStatus, readProjectCoordination, recoveryGroup,
  type GitHubConnection, type RecoveryTask, type RecoveryOutcome, type RecoveryGit, type ProjectCoordination } from "./code-project-state.js";
import { t } from "./i18n.js";
import { mountGitHubPublication } from "./github-publication-view.js";
import { newPublicationDraft, type PublicationDraft } from "./github-publication.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag); n.textContent = text; return n;
};
const disclosure = (label: string): HTMLDetailsElement => { const n = el("details"); n.append(el("summary", label)); return n; };
function fact(root: HTMLElement, name: string, value: string): void { root.append(el("dt", name), el("dd", value)); }
function textBlock(root: HTMLElement, heading: string, value: string): void {
  if (value) root.append(el("h4", heading), el("pre", value));
}
const statusLabel = (status: RecoveryOutcome["status"]): string => ({ completed: t("teamrun.taskCompleted"), partial: t("teamrun.taskPartial"), failed: t("teamrun.taskFailed"),
  skipped: t("teamrun.taskSkipped"), recovered: t("teamrun.taskRecovered"), interrupted: t("teamrun.taskInterrupted") })[status];
const artifactLabel = (state: "missing" | "created" | "modified" | "unchanged"): string => ({ missing: t("teamrun.fileMissing"), created: t("teamrun.fileCreated"), modified: t("teamrun.fileModified"), unchanged: t("teamrun.fileUnchanged") })[state];
function gitRecord(git: RecoveryGit): HTMLElement {
  const state = ({ integrated: t("teamrun.integrated"), conflict: t("teamrun.conflict"), stale: t("teamrun.stale"), held: t("teamrun.held") })[git.status];
  const row = disclosure(`${t("teamrun.gitRecords")} · ${state}`);
  textBlock(row, t("teamrun.branch"), git.branch);
  textBlock(row, t("teamrun.base"), git.base);
  textBlock(row, t("teamrun.candidate"), git.candidate);
  textBlock(row, t("teamrun.commit"), git.integrated ?? "");
  textBlock(row, t("teamrun.paths"), git.paths.join("\n"));
  textBlock(row, t("teamrun.conflicts"), git.conflicts.join("\n"));
  return row;
}

function renderAttempt(task: RecoveryTask, outcome: RecoveryOutcome | undefined, unresolved: boolean): HTMLElement {
  const incomplete = unresolved && (outcome?.status === "recovered" || outcome?.status === "completed");
  const row = disclosure(`${task.id} · ${incomplete ? t("teamrun.incompleteEvidence") : outcome ? statusLabel(outcome.status) : t("teamrun.noOutcome")}`);
  row.className = "team-recovery-attempt";
  const facts = el("dl"); facts.className = "team-project-facts";
  fact(facts, t("teamrun.taskRole"), task.persona);
  if (task.size) fact(facts, t("teamrun.taskSize"), ({ small: t("teamrun.sizeSmall"), medium: t("teamrun.sizeMedium"), large: t("teamrun.sizeLarge") })[task.size]);
  if (task.tokenBudget !== undefined) fact(facts, t("teamrun.budget"), `${task.tokenBudget.toLocaleString()} ${t("teamrun.tokens")}`);
  if (outcome) fact(facts, t("teamrun.originalOutcome"), outcome.ok ? t("teamrun.outcomePassed") : t("teamrun.outcomeNotPassed"));
  if (outcome?.recoveredBy) fact(facts, t("teamrun.recoveredBy"), outcome.recoveredBy);
  if (outcome?.candidateId) fact(facts, t("teamrun.candidateId"), outcome.candidateId);
  if (outcome?.advisory) fact(facts, t("teamrun.taskKind"), t("teamrun.adviceOnly"));
  if (task.needs.length) fact(facts, t("teamrun.taskNeeds"), task.needs.join(", "));
  if (task.advice.length) fact(facts, t("teamrun.taskAdvice"), task.advice.join(", "));
  if (task.replaces.length) fact(facts, t("teamrun.taskReplaces"), task.replaces.join(", "));
  if (task.recoverFrom.length) fact(facts, t("teamrun.taskRecoverFrom"), task.recoverFrom.join(", "));
  row.append(facts);
  if (incomplete) row.append(el("p", t("teamrun.incompleteEvidenceHelp")));
  textBlock(row, t("teamrun.taskAssignment"), task.task);
  textBlock(row, t("teamrun.taskProduces"), task.produces.join("\n"));
  textBlock(row, t("teamrun.taskContext"), task.contextFiles.join("\n"));
  textBlock(row, t("teamrun.declaredCheck"), task.check ?? "");
  textBlock(row, t("teamrun.checkRevision"), task.checkRevision ?? "");
  const check = disclosure(outcome?.check ? (outcome.check.passed ? t("teamrun.checkPassed") : t("teamrun.checkFailed")) : t("teamrun.checkUnknown"));
  if (outcome?.check) {
    const command = el("pre", outcome.check.command); command.tabIndex = 0;
    command.setAttribute("aria-label", t("teamrun.checkExecutedCommand"));
    check.append(el("h4", t("teamrun.checkExecutedCommand")), command, el("p", t("teamrun.checkHelp")));
  }
  if (outcome?.check?.output !== undefined) {
    const output = el("pre", outcome.check.output || t("teamrun.checkOutputEmpty")); output.tabIndex = 0;
    output.setAttribute("aria-label", t("teamrun.checkOutput"));
    check.append(el("h4", t("teamrun.checkOutput")), output);
  }
  if (outcome?.check?.revision) {
    const revision = disclosure(t("teamrun.checkCorrection"));
    const original = el("pre", outcome.check.revision.originalCommand); original.tabIndex = 0;
    original.setAttribute("aria-label", t("teamrun.checkOriginalCommand"));
    revision.append(el("p", t("teamrun.checkCorrectionHelp")),
      el("h4", t("teamrun.checkOriginalCommand")), original,
      el("h4", t("teamrun.checkCorrectionReason")), el("p", outcome.check.revision.reason));
    check.append(revision);
  }
  row.append(check);
  if (outcome?.git) row.append(gitRecord(outcome.git));
  if (outcome?.observed) {
    const observed = disclosure(t("teamrun.hostObserved")), values = outcome.observed;
    observed.append(el("p", t("teamrun.observedHelp")), el("p", t("teamrun.observedCount", { count: values.fileCount })));
    if (values.artifacts.length) observed.append(el("pre", values.artifacts.map(a => `${artifactLabel(a.state)} · ${a.path}`).join("\n")));
    textBlock(observed, t("teamrun.observedPaths"), values.paths.join("\n"));
    if (values.truncated) observed.append(el("p", t("teamrun.observedTruncated")));
    row.append(observed);
  } else row.append(el("p", t("teamrun.observedUnknown")));
  if (outcome?.text) { const report = disclosure(t("teamrun.modelReport")); report.append(el("p", t("teamrun.modelReportHelp")), el("pre", outcome.text)); row.append(report); }
  return row;
}
export function renderProjectRecovery(raw: unknown): HTMLElement {
  const section = el("section"); section.className = "team-recovery";
  section.append(el("h3", t("teamrun.recoveryTitle")));
  if (raw === undefined) { section.append(el("p", t("teamrun.recoveryUnavailable"))); return section; }
  if (raw === null) { section.append(el("p", t("teamrun.recoveryEmpty"))); return section; }
  let state: ProjectCoordination;
  try { state = readProjectCoordination(raw); }
  catch { section.append(el("p", t("teamrun.recoveryInvalid"))); return section; }
  const outcomes = new Map(state.outcomes.map(o => [o.id, o]));
  section.append(el("p", t("teamrun.recoveryHelp")), el("p", `${t("teamrun.recordedAt")}: ${state.updatedAt}`));
  for (const group of ["unresolved", "recovered", "completed"] as const) {
    const tasks = state.tasks.filter(task => recoveryGroup(outcomes.get(task.id), state.outcomes) === group);
    const name = group === "unresolved" ? t("teamrun.unresolvedTasks") : group === "recovered" ? t("teamrun.recoveredTasks") : t("teamrun.completedTasks");
    const box = disclosure(`${name} · ${tasks.length}`); box.className = `team-recovery-group team-recovery-${group}`;
    if (group === "unresolved" && tasks.length) box.open = true;
    box.append(...tasks.map(task => renderAttempt(task, outcomes.get(task.id), group === "unresolved"))); section.append(box);
  }
  const held = disclosure(`${t("teamrun.heldCandidates")} · ${state.candidates.length}`);
  held.append(el("p", t("teamrun.heldCandidatesHelp")));
  for (const candidate of state.candidates) {
    const row = disclosure(`${candidate.taskId} · ${candidate.id}`); row.append(el("p", candidate.reason));
    textBlock(row, t("teamrun.paths"), candidate.paths.join("\n")); if (candidate.git) row.append(gitRecord(candidate.git)); held.append(row);
  }
  section.append(held); return section;
}

/** Disposed when another project is selected, so a late remote response cannot relabel it. */
export function renderProjectState(root: HTMLElement, detail: CodeProjectDetail, gateway: ClientGateway, publicationState: PublicationDraft = newPublicationDraft()): () => void {
  let disposed = false, loading = false;
  const section = el("section"); section.className = "team-github-state"; section.append(el("h3", t("teamrun.githubConnection")));
  root.append(section, renderProjectRecovery(detail.coordination));
  let connection: GitHubConnection;
  try {
    if (detail.github === undefined) { section.append(el("p", t("teamrun.githubConnectionUnavailable"))); return () => { disposed = true; }; }
    if (detail.github === null) { section.append(el("p", t("teamrun.githubNotConnected"))); return () => { disposed = true; }; }
    connection = readGitHubConnection(detail.github);
  } catch { section.append(el("p", t("teamrun.githubConnectionInvalid"))); return () => { disposed = true; }; }
  const facts = el("dl"); facts.className = "team-project-facts";
  fact(facts, t("teamrun.githubRepository"), connection.repository);
  fact(facts, t("teamrun.githubVisibility"), connection.private ? t("teamrun.githubPrivate") : t("teamrun.githubPublic"));
  fact(facts, t("teamrun.githubBranch"), connection.defaultBranch);
  fact(facts, t("teamrun.githubPinnedCommit"), connection.commit);
  fact(facts, t("teamrun.githubImportedAt"), connection.importedAt);
  const refresh = el("button", t("teamrun.githubCheckStatus")), status = el("p"), comparison = el("div"); refresh.type = "button"; status.setAttribute("role", "status");
  section.append(facts, el("p", t("teamrun.githubLocalOnly")), refresh, status, comparison);
  const publication = mountGitHubPublication(section, detail.project.project_id, connection, gateway, publicationState);
  refresh.addEventListener("click", () => {
    if (loading || disposed) return;
    publication.updateStatus(null);
    loading = true; refresh.disabled = true; comparison.replaceChildren(); status.textContent = t("teamrun.githubCheckingStatus");
    void gateway.codeProjectGitHub(detail.project.project_id).then(raw => {
      if (disposed) return;
      const value = readGitHubStatus(raw, connection);
      publication.updateStatus(value);
      status.textContent = value.remoteChanged ? t("teamrun.githubRemoteChanged") : t("teamrun.githubRemoteUnchanged");
      const metadata = el("dl"); metadata.className = "team-project-facts";
      fact(metadata, t("teamrun.githubRemoteCommit"), value.remote.commit);
      fact(metadata, t("teamrun.githubLocalHead"), value.comparison.head);
      const diff = disclosure(t("teamrun.githubLocalChanges", { count: value.comparison.paths.length }));
      diff.append(el("p", t("teamrun.githubComparisonHelp")));
      if (value.comparison.paths.length) diff.append(el("pre", value.comparison.paths.join("\n")));
      if (value.comparison.truncated) diff.append(el("p", t("teamrun.githubPatchTruncated")));
      if (value.comparison.patch) { const patch = disclosure(t("teamrun.githubPatch")); patch.append(el("pre", value.comparison.patch)); diff.append(patch); }
      comparison.replaceChildren(metadata, diff);
    }).catch(error => { if (!disposed) status.textContent = `${t("teamrun.githubStatusFailed")} ${error instanceof Error ? error.message : ""}`; })
      .finally(() => { loading = false; if (!disposed) refresh.disabled = false; });
  });
  return () => { disposed = true; publication.dispose(); };
}
