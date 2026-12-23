import { decodeKnowledgeGraph, type WorkspaceGraphNode, type WorkspaceGraphEdge, type WorkspaceGraphPage } from "@imbra/client-contracts";
import type { WorkspaceGateway } from "./workspace-gateway.js";
import { t } from "./i18n.js";
import { iconButton } from "./icons.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
const label = (value: string) => value.replaceAll("_", " ");
const reading = (node: WorkspaceGraphNode) => node.availability === "missing" ? t("explorer.missingEvidence") : ({
  indexed: t("explorer.indexed"), native_only: t("explorer.originalPreserved"), partial: t("explorer.partlyRead"), failed: t("explorer.readingFailed"), unread: t("explorer.notRead"), unknown: t("explorer.readingNotReported"),
})[node.reading];
const button = (text: string, action: () => void, cls = "secondary") => {
  const node = el("button", text, cls); node.type = "button"; node.addEventListener("click", action); return node;
};

export interface GraphMeetingNavigation { meeting(id: string): void; person(id: string): void; }

/** Server-recorded relationships with a focused neighborhood and an accessible source list. */
export function mountWorkspaceGraph(root: HTMLElement, openSource: (work: string) => void, meetings?: GraphMeetingNavigation) {
  let gateway: WorkspaceGateway | null = null, generation = 0, pending = false, selected: string | null = null;
  let page: WorkspaceGraphPage | null = null, nodes = new Map<string, WorkspaceGraphNode>(), edges = new Map<string, WorkspaceGraphEdge>();
  let request: AbortController | null = null;
  const summary = el("p", t("explorer.connectAWorkspaceToExplore"), "graph-summary"); summary.setAttribute("role", "status");
  const scope = el("p", "", "muted"), error = el("p", "", "meeting-error"); error.setAttribute("role", "alert");
  const coverage = el("details"), limits = el("p", "", "muted"); coverage.append(el("summary", t("explorer.graphCoverageAndEvidenceLimits")), limits);
  const search = el("input"); search.type = "search"; search.placeholder = t("explorer.findAFilePersonOr"); search.setAttribute("aria-label", t("explorer.searchLoadedGraphNodes"));
  const modality = el("select"); modality.setAttribute("aria-label", t("explorer.graphModality"));
  const gaps = el("input"); gaps.type = "checkbox"; gaps.id = "library-graph-gaps"; gaps.setAttribute("aria-labelledby", "library-graph-gaps-label");
  const gapText = el("span", t("explorer.needsEvidenceOrReading")); gapText.id = "library-graph-gaps-label";
  const gapLabel = el("label", "", "meeting-option"); gapLabel.htmlFor = gaps.id; gapLabel.append(gaps, gapText);
  const reload = iconButton("refresh", t("explorer.refreshConnections"), () => void load(false));
  const toolbar = el("div", "", "workspace-graph-toolbar"); toolbar.append(search, modality, gapLabel, reload);
  const list = el("div", "", "workspace-graph-list"); list.setAttribute("aria-label", t("explorer.graphNodes"));
  const detail = el("section", "", "workspace-graph-detail"); detail.setAttribute("aria-label", t("explorer.evidenceConnections"));
  const layout = el("div", "", "workspace-graph-layout"); layout.append(list, detail);
  const more = button(t("explorer.loadMoreConnections"), () => void load(true)); more.hidden = true;
  root.className = "workspace-graph"; root.append(summary, scope, coverage, toolbar, error, layout, more);
  function controls() {
    reload.disabled = pending || !gateway; more.disabled = pending; search.disabled = modality.disabled = gaps.disabled = !page;
  }
  function pick(id: string) { selected = id; renderList(); renderDetail(); if (typeof matchMedia === "function" && matchMedia("(max-width: 760px)").matches) detail.scrollIntoView({ block: "nearest" }); }
  function renderList() {
    const needle = search.value.toLocaleLowerCase().trim();
    const matches = [...nodes.values()].filter(node => (!modality.value || modality.value === node.modality)
      && (!gaps.checked || ["unread", "failed", "partial", "unknown"].includes(node.reading) || node.availability !== "recorded")
      && (!needle || `${node.label} ${node.detail} ${node.locator.path ?? ""}`.toLocaleLowerCase().includes(needle)));
    list.replaceChildren();
    for (const node of matches) {
      const row = button("", () => pick(node.id), "workspace-graph-node"); row.dataset["nodeId"] = node.id;
      row.setAttribute("aria-pressed", String(selected === node.id));
      row.append(el("span", label(node.kind), "graph-kind"), el("strong", node.label), el("span", `${node.modality} · ${reading(node)}`, "muted"));
      if (node.availability === "missing" || ["unread", "failed"].includes(node.reading)) row.dataset["gap"] = "true";
      list.append(row);
    }
    if (!matches.length) list.append(el("p", page ? t("explorer.noLoadedNodesMatchAdjust") : t("explorer.yourWorkspaceConnectionsWillAppear"), "muted"));
  }
  function renderDetail() {
    const node = selected ? nodes.get(selected) : null; detail.replaceChildren();
    if (!node) { detail.append(el("p", t("explorer.chooseASourceToSee"), "muted")); return; }
    detail.append(el("h4", node.label), el("p", `${node.modality} · ${reading(node)}`, "graph-kind"));
    if (node.detail) detail.append(el("p", node.detail));
    if (node.locator.work) detail.append(button(t("explorer.openSourceInLibrary"), () => openSource(node.locator.work!)));
    const location = node.locator.location;
    if (meetings && typeof location["meeting_id"] === "string") detail.append(button(t("explorer.openMeetingAndTranscript"), () => meetings.meeting(location["meeting_id"] as string)));
    if (meetings && typeof location["person_id"] === "string") detail.append(button(t("explorer.openPersonSMeetingHistory"), () => meetings.person(location["person_id"] as string)));
    const links = [...edges.values()].filter(edge => edge.source === node.id || edge.target === node.id);
    const neighborhood = el("div", "", "graph-neighborhood");
    const incoming = el("div", "", "graph-neighbors"), outgoing = el("div", "", "graph-neighbors");
    incoming.append(el("h5", t("explorer.connectedFrom"))); outgoing.append(el("h5", t("explorer.connectsTo")));
    for (const edge of links) {
      const from = edge.target === node.id, otherId = from ? edge.source : edge.target, other = nodes.get(otherId);
      const card = el("div", "", "graph-link");
      card.append(el("span", `${from ? "→" : "↳"} ${label(edge.kind)}`, "graph-kind"));
      if (other) card.append(button(other.label, () => pick(otherId), "graph-related"));
      else card.append(el("p", edge.target_status === "unavailable" ? t("explorer.referencedEvidenceUnavailable") : t("explorer.connectedNodeIsOnAnother"), "muted"));
      card.append(el("small", edge.basis)); (from ? incoming : outgoing).append(card);
    }
    const center = el("div", "", "graph-focus"); center.append(el("span", label(node.kind)), el("strong", node.label));
    neighborhood.append(incoming, center, outgoing); detail.append(neighborhood);
    if (!links.length) detail.append(el("p", page?.complete ? t("explorer.noRelationshipsAreRecordedFor") : t("explorer.noRelationshipsOnThisPage"), "muted"));
    const provenance = el("details"); provenance.append(el("summary", t("explorer.sourceAndProvenance")));
    const table = el("dl");
    for (const [key, value] of Object.entries({ ...node.provenance, path: node.locator.path, location: Object.keys(node.locator.location).length ? JSON.stringify(node.locator.location) : null })) {
      if (value !== null) table.append(el("dt", label(key)), el("dd", String(value)));
    }
    provenance.append(table); detail.append(provenance);
  }
  function render() {
    const value = modality.value; modality.replaceChildren();
    for (const name of ["", ...new Set([...nodes.values()].map(node => node.modality))]) {
      const option = el("option", name || t("explorer.allModalities")); option.value = name; modality.append(option);
    }
    modality.value = value;
    if (page) {
      summary.textContent = (page.counts.files === 1 ? (page.counts.issues === 1 ? t("explorer.ofNodesLoadedFileUnread", { size: nodes.size, nodes: page.counts.nodes, files: page.counts.files, unread: page.counts.unread, issues: page.counts.issues }) : t("explorer.ofNodesLoadedFileUnread2", { size: nodes.size, nodes: page.counts.nodes, files: page.counts.files, unread: page.counts.unread, issues: page.counts.issues })) : (page.counts.issues === 1 ? t("explorer.ofNodesLoadedFilesUnread", { size: nodes.size, nodes: page.counts.nodes, files: page.counts.files, unread: page.counts.unread, issues: page.counts.issues }) : t("explorer.ofNodesLoadedFilesUnread2", { size: nodes.size, nodes: page.counts.nodes, files: page.counts.files, unread: page.counts.unread, issues: page.counts.issues })));
      scope.textContent = (page.complete ? t("explorer.allPagesLoadedLinksShow", { join: page.scope.sources.map(label).join(" and ") }) : t("explorer.morePagesAvailableSearchCovers", { join: page.scope.sources.map(label).join(" and ") }));
      limits.textContent = t("explorer.aRecordedLinkDoesNot", { join: page.scope.excluded.join(" ") });
    }
    more.hidden = !page?.next_cursor; controls(); renderList(); renderDetail();
  }
  async function load(append: boolean) {
    if (!gateway || pending || (append && !page?.next_cursor)) return;
    const connected = gateway, current = generation; pending = true; error.textContent = ""; controls();
    request = new AbortController();
    try {
      let cursor = append ? page!.next_cursor : null, pages = 0, extending = append;
      const seen = new Set<string>();
      do {
        if (cursor && seen.has(cursor)) throw new Error("The workspace repeated a graph page. Refresh to retry.");
        if (cursor) seen.add(cursor);
        const result = await connected.serviceRequest(`v1/knowledge/graph?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, decodeKnowledgeGraph, undefined, request.signal);
        if (generation !== current) return;
        if (extending && (result.revision !== page?.revision || result.scope.account !== page.scope.account)) throw new Error("The workspace changed. Refresh connections to load a consistent snapshot.");
        if (!extending) { nodes.clear(); edges.clear(); }
        for (const node of result.nodes) nodes.set(node.id, node);
        for (const edge of result.edges) edges.set(edge.id, edge);
        page = result; if (!selected || (result.complete && !nodes.has(selected))) selected = nodes.keys().next().value ?? null;
        render(); pages++; cursor = result.next_cursor; extending = true;
        // Small graphs span service source phases; open them fully without another click.
      } while (cursor && page!.counts.nodes <= 200 && page!.counts.edges <= 1000 && pages < 10);
    } catch (failure) { if (generation === current && !request?.signal.aborted) error.textContent = t("explorer.refreshToRetry", { value: failure instanceof Error ? failure.message : t("explorer.connectionsCouldNotBeLoaded") }); }
    finally { if (generation === current) { pending = false; controls(); } }
  }
  search.addEventListener("input", renderList); modality.addEventListener("change", renderList); gaps.addEventListener("change", renderList);
  render();
  return { refresh: () => load(false), setConnection(next: WorkspaceGateway | null) {
    generation++; request?.abort(); gateway = next; pending = false; selected = null; page = null; nodes = new Map(); edges = new Map(); error.textContent = "";
    summary.textContent = next ? t("explorer.loadingWorkspaceConnections") : t("explorer.connectAWorkspaceToExplore"); scope.textContent = ""; limits.textContent = "";
    render(); if (next) void load(false);
  } };
}
