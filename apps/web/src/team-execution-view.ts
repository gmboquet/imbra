import { renderCodingHistory } from "./coding-work-view.js";
import type { ClientGateway } from "./gateway.js";
import type { ExecutionCatalog, ExecutionRequest } from "./execution-environment.js";
import type { ModelCatalog } from "./model-catalog.js";
import { t } from "./i18n.js";
import { mountGitHubImport } from "./github-project-import.js";
import { renderProjectState } from "./code-project-state-view.js";
import { newPublicationDraft, type PublicationDraft } from "./github-publication.js";
import { bindingChoices, readCodeProjects, readCreatedProject, readCodeProjectDetail, readTeamExecution, validateTeamRouting,
  TEAM_ROLES, type CodeProject, type CodeProjects, type TeamMode, type TeamRole, type TeamExecution } from "./team-execution.js";

interface Draft { enabled: boolean; mode: TeamMode; budget: string; project: string; roles: Record<TeamRole, string>; revision: number }
interface ProjectChange { phase: "pending" | "failed" | "unknown" | "review"; message: string }
export interface TeamSubmission { key: string; revision: number; value: TeamExecution }
interface Options {
  root: HTMLElement; button: HTMLButtonElement; gateway: ClientGateway;
  conversation(): string | null; supported(): boolean;
  environment(): ExecutionRequest; environments(): ExecutionCatalog | null; models(): ModelCatalog | null;
  managed(form: FormData): boolean; choosePrimary(): void;
  chooseEnvironment?(): void; recentProject?(): string | undefined;
}
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag); n.textContent = text; return n;
};
const modeName = (mode: TeamMode): string => mode === "single" ? t("teamrun.single") : mode === "same-model" ? t("teamrun.sameModel") : t("teamrun.heterogeneous");
const roleName = (role: TeamRole): string => role === "coder" ? t("teamrun.coder") : role === "tester" ? t("teamrun.tester") : t("teamrun.reviewer");
const option = (value: string, label: string): HTMLOptionElement => { const n = el("option", label); n.value = value; return n; };

/** A per-question editor. Background workbench refreshes only update its trigger, never the form. */
export function mountTeamExecution(o: Options) {
  const drafts = new Map<string, Draft>();
  const publications = new Map<string, PublicationDraft>();
  const projectChanges = new Map<string, ProjectChange>();
  let catalog: CodeProjects | null = null, loading = false, creating = false, reconcile = false, creationScope = "";
  let refreshVersion = 0, detailVersion = 0, editingKey = "", opener: HTMLElement | null = null, pickPrimary = false, pickEnvironment = false;
  let disposeDetail: (() => void) | undefined, githubImport: ReturnType<typeof mountGitHubImport> | undefined;
  const key = (): string => o.conversation() ?? "new-question";
  const draft = (id = key()): Draft => {
    let d = drafts.get(id);
    if (!d) { d = { enabled: false, mode: "single", budget: "60000", project: o.recentProject?.() ?? "", roles: { coder: "", tester: "", reviewer: "" }, revision: 0 }; drafts.set(id, d); }
    return d;
  };
  const dialog = el("dialog"); dialog.className = "team-run-dialog";
  dialog.setAttribute("aria-label", t("teamrun.title"));
  const header = el("header"), title = el("h2", t("teamrun.title")), close = el("button", t("teamrun.close")); close.type = "button";
  header.append(title, close);
  const note = el("p", t("teamrun.description")), status = el("p"); status.setAttribute("role", "status"); status.className = "team-run-status";
  const enabled = el("input"); enabled.type = "checkbox";
  const enableLabel = el("label", t("teamrun.enable")); enableLabel.prepend(enabled);
  const fields = el("fieldset"), mode = el("select"), budget = el("input"); budget.type = "number"; budget.step = "1";
  const field = (label: string, control: HTMLElement): HTMLLabelElement => { const n = el("label", label); n.append(control); return n; };
  const primary = el("button", t("teamrun.choosePrimary")); primary.type = "button";
  const environment = el("button", t("teamrun.chooseEnvironment")); environment.type = "button"; environment.hidden = !o.chooseEnvironment;
  environment.addEventListener("click", () => { pickEnvironment = true; dialog.close(); });
  const budgetRange = el("p"), modeHelp = el("p");
  const roles = el("div"), selects = {} as Record<TeamRole, HTMLSelectElement>;
  roles.className = "team-run-roles";
  for (const role of TEAM_ROLES) { const n = el("select"); selects[role] = n; roles.append(field(roleName(role), n)); }
  const advanced = el("details"); advanced.append(el("summary", t("teamrun.advancedExecution")), field(t("teamrun.budget"), budget), budgetRange, el("p", t("teamrun.budgetHelp")), primary, el("p", t("teamrun.primaryHelp")));
  fields.append(field(t("teamrun.mode"), mode), modeHelp, advanced, roles);
  const projects = el("section"), select = el("select"), refresh = el("button", t("teamrun.refresh")); refresh.type = "button";
  projects.append(el("h3", t("teamrun.projects")), el("p", t("teamrun.projectsHelp")), field(t("teamrun.project"), select), refresh);
  const selectionStatus = el("p"), keepProject = el("button"); keepProject.type = "button";
  selectionStatus.setAttribute("role", "status"); selectionStatus.className = "team-project-selection";
  keepProject.className = "team-keep-project"; projects.append(selectionStatus, keepProject);
  const notice = el("span"); notice.className = "team-project-notice"; notice.setAttribute("role", "status");
  o.button.parentElement?.append(notice);
  const createForm = el("form"), name = el("input"), create = el("button", t("teamrun.create")); name.maxLength = 160; name.required = true; create.type = "submit";
  createForm.append(field(t("teamrun.projectTitle"), name), create);
  const createStatus = el("p"); createStatus.setAttribute("role", "status");
  const detail = el("div"); detail.className = "team-run-history"; detail.setAttribute("aria-live", "polite");
  const creation = el("details"); creation.append(el("summary", t("teamrun.create")), createForm, createStatus);
  projects.append(creation);
  githubImport = mountGitHubImport(projects, { gateway: o.gateway, blocked: () => !catalog || creating || loading || reconcile,
    scope: () => editingKey, changed: controls, created: acceptProject,
    started: scope => { projectChanges.set(scope, { phase: "pending", message: t("teamrun.importPendingSend") }); controls(); },
    failed: (scope, message, unknown) => {
      projectChanges.set(scope, { phase: unknown ? "unknown" : "failed", message });
      if (unknown) reconcile = true;
      controls();
    } });
  projects.append(detail);
  const persistence = el("details"); persistence.append(el("summary", t("teamrun.workspaceHelp")), el("p", t("teamrun.environmentHelp")));
  dialog.append(header, note, status, environment, persistence, enableLabel, fields, projects); o.root.append(dialog);

  function update(): void {
    const d = draft();
    o.button.textContent = d.enabled ? t("teamrun.activeButton") : t("teamrun.button");
    o.button.title = d.enabled ? `${modeName(d.mode)} · ${d.budget} ${t("teamrun.tokens")}` : o.button.textContent;
    o.button.setAttribute("aria-pressed", String(d.enabled));
    o.button.setAttribute("aria-haspopup", "dialog");
    // An enabled choice must remain reachable so it can be turned off on an unsupported connection.
    o.button.hidden = !o.supported() && !d.enabled;
    const change = projectChanges.get(key());
    notice.textContent = change ? changeMessage(change) : d.enabled ? `${t("teamrun.project")}: ${projectName(d)}` : "";
    notice.hidden = !notice.textContent;
    o.button.setAttribute("aria-busy", String(change?.phase === "pending"));
  }
  function projectName(d: Draft): string { return catalog?.projects.find(p => p.project_id === d.project)?.title ?? (d.project || t("teamrun.noProject")); }
  function changeMessage(change: ProjectChange): string {
    return change.phase === "pending" ? change.message : `${change.message} ${t("teamrun.confirmProjectBeforeSend")}`;
  }
  function controls(): void {
    const d = draft(editingKey);
    enabled.disabled = !catalog && !d.enabled;
    fields.disabled = !catalog || !d.enabled;
    fields.hidden = !d.enabled;
    roles.hidden = d.mode !== "heterogeneous";
    modeHelp.textContent = d.mode === "single" ? t("teamrun.singleHelp") : d.mode === "same-model" ? t("teamrun.sameModelHelp") : t("teamrun.differentHelp");
    budgetRange.textContent = catalog ? `${catalog.team_execution.min_tokens.toLocaleString()}–${catalog.team_execution.max_tokens.toLocaleString()} ${t("teamrun.tokens")}` : "";
    const change = projectChanges.get(editingKey);
    const selectionLocked = change?.phase === "pending" || change?.phase === "unknown";
    select.disabled = !catalog || loading || selectionLocked;
    selectionStatus.textContent = change ? changeMessage(change) : "";
    selectionStatus.hidden = !change;
    keepProject.hidden = !change || selectionLocked;
    keepProject.disabled = !catalog || loading || selectionLocked || (!!d.project && !catalog.projects.some(p => p.project_id === d.project));
    keepProject.textContent = `${t("teamrun.keepProject")}: ${projectName(d)}`;
    refresh.disabled = loading || creating || githubImport?.busy() === true;
    create.disabled = !catalog || creating || loading || reconcile || githubImport?.busy() === true || !name.value.trim();
    name.disabled = creating;
    createStatus.hidden = creationScope !== editingKey;
    githubImport?.update();
    update();
  }
  function changed(): void {
    const d = draft(editingKey); d.enabled = enabled.checked; d.mode = mode.value as TeamMode;
    d.budget = budget.value; d.project = select.value;
    for (const role of TEAM_ROLES) d.roles[role] = selects[role].value;
    d.revision++; controls();
  }
  function fill(): void {
    const d = draft(editingKey), cap = catalog?.team_execution;
    enabled.checked = d.enabled;
    mode.replaceChildren(...(cap?.modes ?? ["single", "same-model", "heterogeneous"] as TeamMode[]).map(m => option(m, modeName(m))));
    if (!(Array.from(mode.children) as HTMLOptionElement[]).some(n => n.value === d.mode)) mode.append(option(d.mode, `${modeName(d.mode)} — ${t("teamrun.unavailableChoice")}`));
    mode.value = d.mode; budget.value = d.budget; budget.min = String(cap?.min_tokens ?? 1000); budget.max = String(cap?.max_tokens ?? 2000000);
    select.replaceChildren(option("", t("teamrun.noProject")), ...(catalog?.projects ?? []).map(p => option(p.project_id, p.title)));
    if (d.project && !catalog?.projects.some(p => p.project_id === d.project)) select.append(option(d.project, t("teamrun.projectUnavailable")));
    select.value = d.project;
    const choices = cap ? bindingChoices(cap, o.models()) : [];
    for (const role of TEAM_ROLES) {
      const n = selects[role]; n.replaceChildren(option("", t("teamrun.chooseModel")), ...choices.map(c => option(JSON.stringify({ provider: c.provider, model: c.model }), c.label)));
      if (d.roles[role] && !choices.some(c => JSON.stringify({ provider: c.provider, model: c.model }) === d.roles[role])) n.append(option(d.roles[role], t("teamrun.unavailableChoice")));
      n.value = d.roles[role];
    }
    controls();
  }
  async function showDetail(): Promise<void> {
    const id = draft(editingKey).project, version = ++detailVersion;
    disposeDetail?.(); disposeDetail = undefined;
    detail.replaceChildren();
    if (!id || !catalog?.projects.some(p => p.project_id === id)) return;
    detail.append(el("p", t("teamrun.loadingHistory")));
    try {
      const result = readCodeProjectDetail(await o.gateway.codeProject(id), id);
      if (version !== detailVersion) return;
      const history = el("details"), pre = el("pre", result.history || t("teamrun.noHistory"));
      history.append(el("summary", t("teamrun.history")), pre);
      detail.replaceChildren();
      if (!publications.has(id)) publications.set(id, newPublicationDraft());
      const coding = renderCodingHistory(result.coding_runs); if (coding) detail.append(coding);
      disposeDetail = renderProjectState(detail, result, o.gateway, publications.get(id)!);
      const git = el("section"); git.className = "team-project-git"; git.append(el("h3", t("teamrun.gitRecords")), history, el("p", t("teamrun.receiptHelp")));
      detail.append(git);
      for (const r of result.integrations) {
        const row = el("details"), state = r.status === "integrated" ? t("teamrun.integrated") : r.status === "conflict" ? t("teamrun.conflict") : r.status === "stale" ? t("teamrun.stale") : t("teamrun.held");
        row.append(el("summary", `${state} · ${r.taskId}`), el("pre", [[t("teamrun.branch"), r.branch], [t("teamrun.base"), r.base], [t("teamrun.candidate"), r.candidate], [t("teamrun.previous"), r.previous], [t("teamrun.commit"), r.integrated]].filter(([, value]) => !!value).map(([label, value]) => `${label}: ${value}`).join("\n")));
        if (r.paths.length) row.append(el("h4", t("teamrun.paths")), el("pre", r.paths.join("\n")));
        if (r.conflicts.length) row.append(el("h4", t("teamrun.conflicts")), el("pre", r.conflicts.join("\n")));
        git.append(row);
      }
    } catch { if (version === detailVersion) detail.replaceChildren(el("p", t("teamrun.historyFailed"))); }
  }
  async function reload(explicit = true): Promise<void> {
    if (creating || githubImport?.busy()) return;
    const version = ++refreshVersion; loading = true; catalog = null; status.textContent = t("teamrun.loading"); controls();
    try {
      if (!o.supported()) throw new Error(t("teamrun.sharedUnsupported"));
      const value = readCodeProjects(await o.gateway.codeProjects());
      if (version !== refreshVersion) return;
      catalog = value;
      if (reconcile && explicit) { reconcile = false; createStatus.textContent = t("teamrun.reconciled"); }
      if (explicit) {
        githubImport?.reconciled();
        for (const [scope, change] of projectChanges) if (change.phase === "unknown") {
          projectChanges.set(scope, { phase: "review", message: t("teamrun.reviewProjectAfterRefresh") });
        }
      }
      status.textContent = t("teamrun.ready");
    } catch { if (version === refreshVersion) status.textContent = o.supported() ? t("teamrun.unavailable") : t("teamrun.sharedUnsupported"); }
    finally { if (version === refreshVersion) { loading = false; fill(); void showDetail(); } }
  }
  async function open(from?: HTMLElement): Promise<void> {
    if (dialog.open) return;
    editingKey = key();
    const d = draft(editingKey);
    if (!d.project && d.revision === 0) d.project = o.recentProject?.() ?? "";
    opener = from ?? o.button; fill(); dialog.showModal(); close.focus(); await reload(false);
  }
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { detailVersion++; disposeDetail?.(); if (pickEnvironment) { pickEnvironment = false; o.chooseEnvironment?.(); } else if (pickPrimary) { pickPrimary = false; o.choosePrimary(); } else if (opener?.isConnected) opener.focus(); });
  o.button.addEventListener("click", () => { void open(); });
  for (const n of [enabled, mode, budget, ...Object.values(selects)]) n.addEventListener("change", changed);
  budget.addEventListener("input", changed);
  select.addEventListener("change", () => {
    if (select.disabled) return;
    projectChanges.delete(editingKey); changed(); void showDetail();
  });
  keepProject.addEventListener("click", () => {
    if (keepProject.hidden || keepProject.disabled) return;
    projectChanges.delete(editingKey); controls();
  });
  primary.addEventListener("click", () => { pickPrimary = true; dialog.close(); });
  refresh.addEventListener("click", () => { void reload(); });
  name.addEventListener("input", controls);
  function acceptProject(p: CodeProject, scope: string): void {
    if (catalog) catalog = { ...catalog, projects: [...catalog.projects.filter(row => row.project_id !== p.project_id), p] };
    const d = draft(scope); d.project = p.project_id; d.revision++;
    projectChanges.delete(scope);
    fill(); void showDetail();
  }
  createForm.addEventListener("submit", event => {
    event.preventDefault();
    if (!catalog || creating || loading || reconcile || githubImport?.busy() || !name.value.trim()) return;
    const title = name.value.trim(), scope = editingKey; creationScope = scope; creating = true;
    projectChanges.set(scope, { phase: "pending", message: t("teamrun.createPendingSend") }); controls(); createStatus.textContent = t("teamrun.creating");
    void o.gateway.createCodeProject(title).then(raw => {
      const p = readCreatedProject(raw);
      acceptProject(p, scope);
      if (name.value.trim() === title) name.value = "";
      createStatus.textContent = t("teamrun.created");
    }).catch(() => {
      // Even a lost response may have created a repository. Never retry POST automatically.
      reconcile = true; createStatus.textContent = t("teamrun.unknownCreate");
      projectChanges.set(scope, { phase: "unknown", message: t("teamrun.unknownCreate") });
    }).finally(() => { creating = false; controls(); });
  });
  update();
  return {
    open, update, reload, catalog: (): CodeProjects | null => catalog,
    enabled: (): boolean => draft().enabled,
    prepare(form: FormData): TeamSubmission | null {
      const d = draft(); if (!d.enabled) return null;
      // Guard at dispatch, not just in the modal: Enter and a closed editor must obey it too.
      const change = projectChanges.get(key());
      if (change) throw new Error(changeMessage(change));
      if (!o.supported()) throw new Error(t("teamrun.sharedUnsupported"));
      const raw = { protocol: "imbra.team/1", mode: d.mode, token_budget: Number(d.budget), ...(d.project ? { project_id: d.project } : {}),
        ...(d.mode === "heterogeneous" ? { bindings: Object.fromEntries(TEAM_ROLES.map(role => [role, d.roles[role] ? JSON.parse(d.roles[role]) : null])) } : {}) };
      const value = readTeamExecution(raw, catalog, o.environment(), o.environments(), o.models());
      validateTeamRouting(form, value, o.managed(form));
      form.set("team_execution", JSON.stringify(value));
      return { key: key(), revision: d.revision, value };
    },
    accepted(submission: TeamSubmission | null): void {
      if (!submission) return;
      const d = draft(submission.key);
      if (d.revision === submission.revision) { d.enabled = false; d.revision++; }
      update();
    },
  };
}
