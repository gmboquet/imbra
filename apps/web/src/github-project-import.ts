import { GatewayError, type ClientGateway } from "./gateway.js";
import { githubRepositoryInput, readGitHubInspection, type GitHubRepository } from "./code-project-state.js";
import { readCreatedProject, type CodeProject } from "./team-execution.js";
import { t } from "./i18n.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag); n.textContent = text; return n;
};
interface Options {
  gateway: ClientGateway; blocked(): boolean; scope(): string; changed(): void;
  started(scope: string): void; created(project: CodeProject, scope: string): void;
  failed(scope: string, message: string, unknown: boolean): void;
}

/** Inspection is read-only. Import requires a separate click on the exact displayed commit. */
export function mountGitHubImport(root: HTMLElement, o: Options) {
  const disclosure = el("details"), form = el("form"), input = el("input"), inspect = el("button", t("teamrun.githubInspect"));
  disclosure.className = "team-github-import"; input.maxLength = 200; input.required = true; input.placeholder = t("actions.owner");
  input.autocomplete = "off"; input.spellcheck = false;
  const label = el("label", t("teamrun.githubRepository")); label.append(input); inspect.type = "submit";
  form.append(label, inspect);
  const result = el("div"), status = el("p"), importButton = el("button", t("teamrun.githubImport"));
  status.setAttribute("role", "status"); importButton.type = "button"; importButton.hidden = true;
  disclosure.append(el("summary", t("teamrun.githubImport")), el("p", t("teamrun.githubImportHelp")), form, result, importButton, status);
  root.append(disclosure);
  let inspection: GitHubRepository | null = null, inspectedInput = "", inspecting = false, importing = false, version = 0, unknown = false, actionScope = "";
  function update(): void {
    input.disabled = importing;
    inspect.disabled = o.blocked() || importing || inspecting || !input.value.trim();
    result.hidden = status.hidden = actionScope !== o.scope();
    importButton.hidden = !inspection || actionScope !== o.scope();
    importButton.disabled = o.blocked() || importing || inspecting || unknown || !inspection;
  }
  function clear(): void { inspection = null; inspectedInput = ""; result.replaceChildren(); update(); }
  input.addEventListener("input", () => { actionScope = o.scope(); version++; inspecting = false; clear(); status.textContent = ""; });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (o.blocked() || importing || inspecting || !input.value.trim()) return;
    actionScope = o.scope();
    let requested: string;
    try { requested = githubRepositoryInput(input.value); }
    catch (error) { clear(); status.textContent = (error as Error).message; return; }
    const current = ++version; inspecting = true; clear(); status.textContent = t("teamrun.githubInspecting"); update();
    void o.gateway.inspectGitHubProject(requested).then(raw => {
      if (current !== version) return;
      inspection = readGitHubInspection(raw); inspectedInput = requested;
      const facts = el("dl"); facts.className = "team-project-facts";
      for (const [name, value] of [[t("teamrun.githubRepository"), inspection.repository], [t("teamrun.githubVisibility"), inspection.private ? t("teamrun.githubPrivate") : t("teamrun.githubPublic")],
        [t("teamrun.githubBranch"), inspection.defaultBranch], [t("teamrun.githubPinnedCommit"), inspection.commit],
        [t("teamrun.githubAccess"), inspection.canPush ? t("teamrun.githubReadWrite") : t("teamrun.githubReadOnly")]]) facts.append(el("dt", name), el("dd", value));
      result.replaceChildren(facts, el("p", t("teamrun.githubLocalOnly")));
      if (inspection.archived) result.append(el("p", t("teamrun.githubArchived")));
      status.textContent = t("teamrun.githubInspected");
    }).catch(error => { if (current === version) { clear(); status.textContent = `${t("teamrun.githubInspectFailed")} ${error instanceof Error ? error.message : ""}`; } })
      .finally(() => { if (current === version) { inspecting = false; update(); } });
  });
  importButton.addEventListener("click", () => {
    if (!inspection || actionScope !== o.scope() || o.blocked() || importing || inspecting || unknown) return;
    try { if (githubRepositoryInput(input.value) !== inspectedInput) { clear(); status.textContent = t("teamrun.githubReinspect"); return; } }
    catch { clear(); status.textContent = t("teamrun.githubReinspect"); return; }
    const pinned = { ...inspection }, scope = o.scope(); importing = true; status.textContent = t("teamrun.githubImporting"); o.started(scope); update(); o.changed();
    void o.gateway.importGitHubProject(pinned.repository, pinned.commit).then(raw => {
      const project = readCreatedProject(raw); o.created(project, scope); clear(); status.textContent = t("teamrun.githubImported");
    }).catch(error => {
      clear();
      if (error instanceof GatewayError && [400, 401, 403, 404, 405, 409, 422, 501].includes(error.status ?? 0)) {
        status.textContent = `${t("teamrun.githubImportRejected")} ${error.message}`;
      } else {
        unknown = true; status.textContent = t("teamrun.githubImportUnknown");
      }
      o.failed(scope, status.textContent ?? "", unknown);
    }).finally(() => { importing = false; update(); o.changed(); });
  });
  update();
  return { update, busy: () => importing, reconciled(): void { if (unknown) { unknown = false; status.textContent = t("teamrun.reconciled"); update(); } } };
}
