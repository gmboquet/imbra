import { knowledgePanel } from "./panel-knowledge.js";
import { mountContained, type PanelHandle } from "./panel-frame.js";
import type { ResearchRun } from "./research-run.js";
import { SelectionBus } from "./selection.js";
import { mountWorkspaceGraph, type GraphMeetingNavigation } from "./workspace-graph-view.js";
import type { WorkspaceGateway } from "./workspace-gateway.js";
import { t } from "./i18n.js";

/** Reuse the scientific graph in Library without requiring a change of workspace mode. */
export function mountLibraryGraph(root: HTMLDetailsElement, readRun: () => ResearchRun | null, openResearch: () => void, openSource: (work: string) => void = () => {}, meetings?: GraphMeetingNavigation) {
  let handle: PanelHandle | null = null, lastKey: string | undefined;
  const workspaceRoot = document.createElement("section"); root.append(workspaceRoot);
  const workspace = mountWorkspaceGraph(workspaceRoot, openSource, meetings);
  const runDetails = document.createElement("details");
  const runSummary = document.createElement("summary"); runSummary.textContent = t("library.connectionsInTheOpenResearch");
  runDetails.append(runSummary); root.append(runDetails);
  const body = document.createElement("div"); body.className = "library-graph-body";
  const scope = document.createElement("p"); scope.className = "muted";
  const open = document.createElement("button"); open.type = "button"; open.className = "secondary";
  open.textContent = t("library.openResearchWorkspace"); open.addEventListener("click", openResearch);
  runDetails.append(scope, open, body);
  const bus = new SelectionBus();
  bus.subscribe((selection, origin) => handle?.react?.(selection, origin));
  const refresh = () => {
    if (!root.open || !runDetails.open) return;
    const run = readRun();
    const key = run ? `${run.runID}:${run.calls.length}:${run.knowledgeItems.map(item => item.itemID).join(",")}` : "none";
    if (key !== lastKey) {
      lastKey = key; handle?.destroy?.(); body.replaceChildren();
      scope.textContent = run ? t("library.connectionsInSolidArrowsAre", { runID: run.runID })
        : t("library.openAResearchRunTo");
      // Contained: a graph that throws says so here rather than breaking the Library around it.
      handle = mountContained(knowledgePanel.name, body, () => knowledgePanel.mount(body, { instanceID: "library-graph", params: { mode: "graph" }, run, bus, setParams() {}, reveal: () => openResearch() }));
    }
    handle?.resize?.(body.clientWidth, body.clientHeight);
  };
  root.addEventListener("toggle", () => { refresh(); if (root.open) void workspace.refresh(); });
  runDetails.addEventListener("toggle", refresh);
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(refresh).observe(body);
  return { setConnection(gateway: WorkspaceGateway | null) { workspace.setConnection(gateway); }, refresh: workspace.refresh };
}
