import type { WorkspacePolicy } from "@imbra/client-contracts";
import type { Candidate } from "./completion.js";
import { availabilityName, roleAdvice, roleName, type ModelRoster } from "./model-roster.js";
import type { WorkspaceGateway } from "./workspace-gateway.js";
import { t } from "./i18n.js";
import { iconButton } from "./icons.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
const button = (label: string, action: () => void) => {
  const node = el("button", label, "secondary"); node.type = "button"; node.addEventListener("click", action); return node;
};
/** Views over the current directory and governed account; these controls grant no resources or access. */
export function mountWorkspaceHubs(root: HTMLElement, actions: {
  navigate(view: string): void; message(candidate: Candidate): void; group(): void; addModel?(candidate: Candidate): void;
}) {
  let gateway: WorkspaceGateway | null = null, policy: WorkspacePolicy | null = null, generation = 0, inventoryKey = "";
  const workers = root.querySelector<HTMLElement>("#team-workers"), models = root.querySelector<HTMLElement>("#resource-models");
  const balance = root.querySelector<HTMLElement>("#resource-balances");
  const status = el("p", t("team.allowancesComeFromATeamWorkspace"), "muted"); status.setAttribute("role", "status");
  // Said only while a team workspace is connected, as its buttons are: without one, "allowances come from
  // a team workspace" headed every Resources view of a machine that has no allowances to show.
  status.hidden = true;
  const reload = iconButton("refresh", t("team.refreshResources"), () => void refresh());
  reload.disabled = true;
  const projectBudgets = button(t("team.projectBudgets"), () => actions.navigate("projects"));
  root.querySelector("#resource-actions")?.append(projectBudgets, reload);
  // The status is a sentence about the allowances, so it stays with them rather than with the buttons.
  root.querySelector("#resource-balances")?.before(status);
  const coordination = button(t("team.openProjectCoordination"), () => actions.navigate("projects"));
  root.querySelector("#team-actions")?.append(coordination);
  /*
   * Budgets, coordination and a refresh of the allowances are a team workspace's, and are offered only
   * while one is connected. Without one, both buttons opened the project editor on its specification
   * tab, and the refresh sat disabled in the title bar with nothing it could ever refresh.
   */
  const teamOnly = [projectBudgets, coordination, reload];
  const offerTeam = (connected: boolean): void => { for (const control of teamOnly) control.hidden = !connected; };
  offerTeam(false);
  const group = button(t("team.newGroupChat"), actions.group); group.hidden = true; root.querySelector("#team-actions")?.append(group);
  /*
   * Which model plays which part, under the models that can be messaged.
   *
   * Most of what the machine needs is served by models nothing can address — a reader of scanned pages,
   * an embedding model — and the five picture models were invisible because nothing listed anything the
   * local runtime does not serve. A declared model that is not ready says why, in the daemon's words,
   * because "missing shard 7 of 9" is the thing somebody can act on.
   */
  const parts = el("section", "", "model-roster"); parts.setAttribute("aria-label", t("team.whatEachModelIsFor"));
  root.querySelector("#resource-models")?.after(parts);
  let rosterKey = "";
  function renderBalance() {
    if (!balance) return;
    balance.replaceChildren(); reload.disabled = !gateway;
    if (!policy) return;
    const heading = el("p", t("team.upToActiveTasks", { principal: policy.principal, max_active: policy.max_active }), "muted"); balance.append(heading);
    const rows = el("div", "", "resource-balance-grid");
    for (const [name, resource] of Object.entries(policy.account.resources)) {
      const row = el("article", "", "resource-balance");
      const label = name.replaceAll("_", " ");
      row.append(el("h4", label.charAt(0).toUpperCase() + label.slice(1)));
      const format = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });
      row.append(el("strong", t("team.available", { format: format(resource.available), unit: resource.unit })));
      const meter = el("meter"); meter.min = 0; meter.max = Math.max(1, resource.ceiling); meter.value = resource.available;
      meter.setAttribute("aria-label", t("team.remaining", { label })); row.append(meter);
      row.append(el("small", t("team.reservedUsedLimit", { format: format(resource.reserved), format2: format(resource.spent), format3: format(resource.ceiling) }))); rows.append(row);
    }
    if (!Object.keys(policy.account.resources).length) rows.append(el("p", t("team.thisWorkspaceHasNotPublished")));
    balance.append(rows);
  }
  async function refresh() {
    if (!gateway) return; const connected = gateway, ticket = generation; reload.disabled = true;
    try {
      const next = await connected.policy(); if (ticket !== generation) return;
      policy = next; renderBalance(); status.textContent = t("team.updatedProjectLimitsAreManaged", { toLocaleTimeString: new Date().toLocaleTimeString() });
    } catch (error) { if (ticket === generation) status.textContent = t("team.previouslyLoadedValuesAreKept", { value: error instanceof Error ? error.message : t("team.resourcesCouldNotBeRefreshed") }); }
    finally { if (ticket === generation) reload.disabled = false; }
  }
  return {
    setConnection(next: WorkspaceGateway | null, nextPolicy: WorkspacePolicy | null) {
      generation++; gateway = next; policy = nextPolicy; renderBalance(); offerTeam(next !== null);
      status.textContent = nextPolicy ? t("team.workspaceAllowancesRefreshToSee") : t("team.allowancesComeFromATeamWorkspace");
      status.hidden = next === null;
    },
    setInventory(candidates: readonly Candidate[], groupsAvailable: boolean) {
      group.hidden = !groupsAvailable;
      const key = JSON.stringify(candidates); if (key === inventoryKey) return; inventoryKey = key;
      workers?.replaceChildren(); models?.replaceChildren();
      for (const candidate of candidates.filter(item => !["cheap", "fast"].includes(item.id) && item.agentRevision === undefined && !item.id.startsWith("connection/"))) {
        const row = el("article", "", "workspace-person-row");
        const copy = el("div"); copy.append(el("strong", candidate.displayName), el("p", candidate.kind === "agent" ? candidate.detail || t("team.workspaceParticipant") : candidate.source === "local" ? t("team.discoveredOnThisMachine") : t("team.configuredByTheRuntime"), "muted"));
        // In the wrapper your own agents' rows use, so a specialist's Message is the same size as theirs:
        // loose in the row it was a size larger, on the same page (2026-09-30).
        const controls = el("div", "", "workspace-hub-actions");
        controls.append(button(t("team.message2"), () => actions.message(candidate)));
        if (candidate.kind === "model" && actions.addModel) controls.append(button(t("team.addConnection"), () => actions.addModel!(candidate)));
        row.append(copy, controls);
        (candidate.kind === "agent" ? workers : models)?.append(row);
      }
      if (!workers?.children.length) workers?.append(el("p", t("team.availableWorkersAppearHereWhen"), "muted"));
      if (!models?.children.length) models?.append(el("p", t("team.noModelDirectoryHasBeen"), "muted"));
    },
    setRoster(roster: ModelRoster) {
      const key = JSON.stringify(roster); if (key === rosterKey) return; rosterKey = key;
      parts.replaceChildren(el("h4", t("team.whatEachModelIsFor")));
      if (!roster.roles.length) { parts.append(el("p", roster.because ?? roster.says, "muted")); return; }
      parts.append(el("p", roster.says, "muted"));
      for (const role of [...new Set(roster.roles.map(entry => entry.role))]) {
        const list = el("div", "", "model-roster-role"); list.append(el("h5", roleName(role)));
        for (const entry of roster.roles.filter(item => item.role === role)) {
          const row = el("article", "", `workspace-person-row model-roster-entry ${entry.availability}`), copy = el("div");
          copy.append(el("strong", entry.model ?? t("team.nothingDeclared")), el("span", availabilityName(entry.availability), `model-availability ${entry.availability}`));
          const detail = el("details"); detail.append(el("summary", t("team.details")));
          if (entry.why) detail.append(el("p", entry.why, "muted"));
          detail.append(el("p", roleAdvice(entry), "muted")); copy.append(detail);
          row.append(copy);
          // A picture is asked for by addressing the model, so the row offers exactly that.
          if (role === "image_generation" && entry.availability === "filled" && entry.model) {
            const name = entry.model;
            row.append(button(t("team.makeAPicture"), () => actions.message({ id: name, displayName: name, kind: "model", source: "local", detail: "makes a picture on this machine" })));
          }
          list.append(row);
        }
        parts.append(list);
      }
    },
  };
}
