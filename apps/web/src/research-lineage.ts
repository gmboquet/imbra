import { element } from "./panel-frame.js";
import { largestOf } from "./extent.js";
import type { ResearchRun } from "./research-run.js";
import type { Selection, SelectionBus } from "./selection.js";
import { t, translate } from "./i18n.js";

export interface EvidenceNode { id:string; label:string; detail:string; column:number; at:number; state:string; selection:Selection }
export interface EvidenceLink { from:string; to:string; kind:string }

/** Only declared links are included. Execution order is never converted into a dependency. */
export function evidenceLineage(run:ResearchRun):{nodes:EvidenceNode[];links:EvidenceLink[]} {
  const nodes:EvidenceNode[]=[],links:EvidenceLink[]=[];
  const order=new Map(run.calls.map((c,i)=>[c.callID,i+1]));
  const at=(ids:readonly string[]):number=>Math.max(0,largestOf(ids.map(id=>order.get(id)??0))??0);
  for(const [i,c] of run.calls.entries()) {
    nodes.push({id:c.callID,label:c.callID,detail:c.tool,column:0,at:i+1,state:c.ok?"call":"failed",selection:{kind:"call",callID:c.callID}});
    for(const from of c.derivedFromCallIDs??[])if(order.has(from))links.push({from,to:c.callID,kind:"dataflow"});
  }
  for(const item of run.renderables) {
    const id=`data:${item.id}`;
    nodes.push({id,label:item.label,detail:item.kind,column:1,at:at(item.fromCallIDs),state:"data",selection:item.fromCallIDs[0]?{kind:"call",callID:item.fromCallIDs[0]}:null});
    for(const from of item.fromCallIDs)if(order.has(from))links.push({from,to:id,kind:"source"});
  }
  for(const volume of run.volumes??[]){
    const id=`volume:${volume.volumeID}`;
    nodes.push({id,label:volume.label,detail:volume.shape.join(" × "),column:1,at:at(volume.fromCallIDs),state:"data",selection:volume.fromCallIDs[0]?{kind:"call",callID:volume.fromCallIDs[0]}:null});
    for(const from of volume.fromCallIDs)if(order.has(from))links.push({from,to:id,kind:"source"});
  }
  for(const image of run.observations) {
    const id=`image:${image.imageID}`,source=image.fromCallID;
    nodes.push({id,label:image.label,detail:image.source??t("imagery.sourceNotRecorded"),column:1,at:source?at([source]):run.calls.length,state:source?"data":"supplement",selection:source?{kind:"call",callID:source}:null});
    if(source&&order.has(source))links.push({from:source,to:id,kind:"source"});
  }
  for(const item of run.knowledgeItems) {
    const id=`kb:${item.itemID}`;
    const first=item.writeCallIDs[0];
    nodes.push({id,label:item.shortID,detail:item.tags.join(" · "),column:2,at:first?at([first]):0,state:"knowledge",selection:{kind:"kbItem",itemID:item.itemID}});
    if(!item.ambiguousLink)for(const from of item.writeCallIDs)if(order.has(from))links.push({from,to:id,kind:"write"});
    for(const ref of item.references)if(run.knowledgeItems.some(k=>k.itemID===ref))links.push({from:`kb:${ref}`,to:id,kind:"reference"});
  }
  for(const claim of run.claims) {
    const id=`claim:${claim.claimID}`;
    nodes.push({id,label:claim.claimID,detail:claim.text,column:3,at:run.calls.length,state:claim.verdict??"unchecked",selection:{kind:"claim",claimID:claim.claimID}});
    for(const from of claim.supportingCallIDs??[])if(order.has(from))links.push({from,to:id,kind:"support"});
  }
  return {nodes,links};
}

/** Filter the display only; never infer new relationships from proximity or execution order. */
export function visibleEvidence(graph: { nodes: EvidenceNode[]; links: EvidenceLink[] }, query: string, selected: string | null, focused: boolean, cutoff: number): Set<string> {
  const neighbors = new Set(selected ? [selected] : []);
  if (selected) for (const link of graph.links) {
    if (link.from === selected) neighbors.add(link.to);
    if (link.to === selected) neighbors.add(link.from);
  }
  const needle = query.trim().toLocaleLowerCase();
  return new Set(graph.nodes.filter(node => node.at <= cutoff
    && (!focused || neighbors.has(node.id))
    && (!needle || `${node.label} ${node.detail} ${node.state}`.toLocaleLowerCase().includes(needle))).map(node => node.id));
}

export function mountEvidenceLineage(body: HTMLElement, run: ResearchRun | null, bus: SelectionBus): { destroy(): void } {
  if (!run) { body.append(element("p", "rw-muted", t("journey.noRun"))); return { destroy() {} }; }
  const graph = evidenceLineage(run), total = run.calls.length;
  let cutoff = total, selected: string | null = null, focused = false, timer: ReturnType<typeof setInterval> | null = null;
  const toolbar = element("div", "re-controls"), status = element("span", "re-status");
  status.setAttribute("role", "status");
  const search = element("input", "re-search"); search.type = "search";
  search.placeholder = t("journey.searchEvidence"); search.setAttribute("aria-label", search.placeholder);
  const focus = element("button", "rw-button", t("journey.focusConnections")); focus.type = "button";
  const clear = element("button", "rw-button", t("journey.allEvidence")); clear.type = "button";
  toolbar.append(search, focus, clear);
  const replay = element("div", "re-controls");
  const slider = element("input", "re-slider"); slider.type = "range"; slider.min = "0"; slider.max = String(total); slider.step = "1"; slider.value = String(total); slider.setAttribute("aria-label", t("journey.evidenceCutoff"));
  const play = element("button", "rw-button", t("journey.replayEvidence")); play.type = "button"; play.disabled = total === 0;
  replay.append(play, slider, status);
  const selection = element("div", "re-selection"); selection.hidden = true;
  const scroll = element("div", "re-scroll"); scroll.tabIndex = 0; scroll.setAttribute("aria-label", t("explorer.evidenceConnections"));
  const header = element("div", "re-columns");
  for (const key of ["calls", "assets", "storedKnowledge", "claims"]) header.append(element("strong", "", translate(`journey.${key}`)));
  const stage = element("div", "re-graph");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("aria-hidden", "true");
  const dots = element("div", "re-nodes"); stage.append(svg, dots); scroll.append(header, stage);
  const empty = element("p", "rw-muted", t("explorer.nothingMatchesClearTheSearch")); empty.hidden = true;
  body.append(toolbar, replay, selection, empty, scroll, element("p", "re-note", t("journey.evidenceNote")));
  const buttons = new Map<string, HTMLButtonElement>();
  const choose = (node: EvidenceNode) => { selected = node.id; paint(); bus.publish(node.selection, "evidence-lineage"); };
  for (const node of graph.nodes) {
    const button = element("button", `re-node re-${node.state}`); button.type = "button"; button.dataset["nodeId"] = node.id;
    button.append(element("span", "re-node-label", node.label), element("small", "", `${node.detail}${["failed", "unsupported", "unchecked"].includes(node.state) ? ` · ${node.state}` : ""}`));
    button.title = `${node.label} · ${node.detail} · ${node.state}`; button.setAttribute("aria-label", button.title);
    button.addEventListener("click", () => choose(node)); buttons.set(node.id, button); dots.append(button);
  }
  const paint = (): void => {
    slider.value = String(cutoff); svg.replaceChildren();
    const visible = visibleEvidence(graph, search.value, selected, focused, cutoff);
    const positions = new Map<string, { x: number; y: number }>();
    const counts = [0, 0, 0, 0];
    for (const node of graph.nodes) {
      const button = buttons.get(node.id)!; button.hidden = !visible.has(node.id);
      button.classList.toggle("is-selected", selected === node.id); button.setAttribute("aria-pressed", String(selected === node.id));
      if (button.hidden) continue;
      const x = node.column * 250 + 20, y = 12 + counts[node.column]! * 66;
      counts[node.column] = counts[node.column]! + 1; positions.set(node.id, { x, y });
      button.style.left = `${x / 10}%`; button.style.top = `${y}px`;
    }
    const height = Math.max(180, (largestOf(counts) ?? 0) * 66 + 24);
    stage.style.height = `${height}px`; svg.setAttribute("viewBox", `0 0 1000 ${height}`);
    let links = 0;
    for (const edge of graph.links) {
      const a = positions.get(edge.from), b = positions.get(edge.to); if (!a || !b) continue;
      const path = document.createElementNS(svg.namespaceURI, "path");
      path.setAttribute("d", `M ${a.x + 205} ${a.y + 24} C ${a.x + 240} ${a.y + 24}, ${b.x - 30} ${b.y + 24}, ${b.x} ${b.y + 24}`);
      path.setAttribute("class", `re-edge re-edge-${edge.kind}`); svg.append(path); links++;
    }
    status.textContent = t("journey.graphCount", { visible: visible.size, total: graph.nodes.length, links });
    focus.disabled = selected === null; focus.setAttribute("aria-pressed", String(focused));
    clear.disabled = !focused && !search.value && cutoff === total;
    empty.hidden = visible.size !== 0; scroll.hidden = visible.size === 0;
    selection.replaceChildren(); selection.hidden = selected === null;
    const node = graph.nodes.find(item => item.id === selected);
    if (node) {
      selection.append(element("strong", "", t("journey.selectedEvidence", { label: node.label })));
      const related = graph.links.filter(link => link.from === selected || link.to === selected);
      for (const link of related) {
        const other = graph.nodes.find(item => item.id === (link.from === selected ? link.to : link.from));
        if (!other || other.at > cutoff) continue;
        const control = element("button", "rw-link", `${link.from === selected ? "→" : "←"} ${other.label} · ${link.kind}`); control.type = "button";
        control.addEventListener("click", () => { search.value = ""; choose(other); }); selection.append(control);
      }
    }
  };
  const stop = (): void => { if (timer) clearInterval(timer); timer = null; play.textContent = t("journey.replayEvidence"); };
  search.addEventListener("input", () => { scroll.scrollTop = 0; paint(); });
  focus.addEventListener("click", () => { focused = !focused; search.value = ""; scroll.scrollTop = 0; paint(); });
  clear.addEventListener("click", () => { stop(); search.value = ""; focused = false; cutoff = total; paint(); });
  slider.addEventListener("input", () => { stop(); cutoff = Number(slider.value); paint(); });
  play.addEventListener("click", () => { if (timer) { stop(); return; } cutoff = 0; paint(); play.textContent = t("journey.pauseEvidence"); timer = setInterval(() => { cutoff++; paint(); if (cutoff >= total) stop(); }, 1200); });
  const unsubscribe = bus.subscribe((value, origin) => {
    if (origin === "evidence-lineage") return;
    selected = value === null ? null : graph.nodes.find(node => JSON.stringify(node.selection) === JSON.stringify(value))?.id ?? null;
    if (!selected) focused = false; paint();
  });
  paint(); return { destroy() { stop(); unsubscribe(); } };
}
