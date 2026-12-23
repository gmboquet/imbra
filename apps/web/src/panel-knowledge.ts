import {
  chip,
  element,
  emptyState,
  label,
  type PanelDefinition,
} from "./panel-frame.js";
import { t } from "./i18n.js";
import type { KnowledgeItem } from "./research-run.js";
import { knowledgeGraph, type GraphNode, type KnowledgeGraph } from "./knowledge-graph.js";
import { context2d, fitCanvas, palette } from "./panel-render.js";
import { count } from "./presentation.js";

/**
 * The knowledge store, shown as the thing it is.
 *
 * It is content-addressed and immutable, and a panel that renders it as a list of rows you could edit
 * is describing a different store. Two consequences the design turns on:
 *
 *   - **A re-store of an identical fact is not a second item.** The write returns `already_present` and
 *     makes nothing, so it renders as *unchanged*. Counting it twice inflates the store on screen and
 *     makes a workspace look like it learned something it did not.
 *   - **The write is shown, because the round trip is a laundering vector.** A number the model
 *     computed itself, stored, and then cited back reads as sourced — the store is where a claim's
 *     provenance is quietly replaced by the store's own authority. The reference run does this ten
 *     times. Naming the call that wrote each item is what makes it visible.
 */

export const knowledgePanel: PanelDefinition = {
  type: "knowledge",
  get name() { return t("panel.knowledge"); },
  minWidth: 240,
  minHeight: 140,
  expresses: ["kbItem", "call"],
  mount(body, context) {
    const run = context.run;
    const toolbar = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage wb-store");
    const listBox = element("div", "wb-store-list");
    const detail = element("div", "wb-store-detail");
    stage.append(listBox, detail);
    body.append(toolbar, stage);

    const items = run?.knowledgeItems ?? [];
    if (run === null || items.length === 0) {
      stage.replaceChildren(
        emptyState(run?.absences["knowledge"] ?? t("panels.noRunIsLoadedSo3")),
      );
      return { subtitle: () => "no items" };
    }

    const search = document.createElement("input");
    search.type = "search";
    search.className = "wb-input";
    search.placeholder = t("panels.searchKnowledge");
    search.setAttribute("aria-label", t("panels.searchItemPayloads"));

    const tagPick = document.createElement("select");
    tagPick.className = "wb-select";
    tagPick.setAttribute("aria-label", t("panels.filterByTag"));
    const tags = [...new Set(items.flatMap((item) => item.tags))].sort();
    for (const name of ["all tags", ...tags]) {
      const option = document.createElement("option");
      option.value = name === "all tags" ? "" : name;
      option.textContent = name;
      tagPick.append(option);
    }

    const schemaPick = document.createElement("select");
    schemaPick.className = "wb-select";
    schemaPick.setAttribute("aria-label", t("panels.filterBySchema"));
    const schemas = [...new Set(items.map((item) => item.schema).filter((s): s is string => s !== null))].sort();
    for (const name of ["all schemas", ...schemas]) {
      const option = document.createElement("option");
      option.value = name === "all schemas" ? "" : name;
      option.textContent = name;
      schemaPick.append(option);
    }

    /*
     * Two modes over the same items, and graph is the default once there is a shape to see.
     *
     * A list of forty-three rows answers "what is in the store" and cannot answer "what does the
     * conclusion rest on", which is the question somebody opens this panel with. Below about six
     * items there is no shape, and a graph of four dots is a worse table.
     */
    const graph = knowledgeGraph(run);
    const modePick = document.createElement("select");
    modePick.className = "wb-select";
    modePick.setAttribute("aria-label", t("panels.howToShowTheStore"));
    for (const [value, text] of [["graph", "graph"], ["list", "list"]] as const) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      modePick.append(option);
    }
    const wantedMode = context.params["mode"];
    let mode: "graph" | "list" =
      wantedMode === "graph" || wantedMode === "list" ? wantedMode : items.length > 6 ? "graph" : "list";
    modePick.value = mode;

    const modalityPick = document.createElement("select"); modalityPick.className = "wb-select";
    modalityPick.setAttribute("aria-label", t("panels.filterByModality"));
    for (const name of ["", ...graph.modalities]) {
      const option = document.createElement("option"); option.value = name; option.textContent = name || t("panels.allModalities"); modalityPick.append(option);
    }
    toolbar.append(modePick, search, modalityPick, tagPick, schemaPick);

    const rows = new Map<string, HTMLElement>();
    let selected: KnowledgeItem | null = null;

    const matching = (): KnowledgeItem[] => {
      const needle = search.value.trim().toLowerCase();
      return items.filter((item) => {
        if (modalityPick.value && (item.modality ?? "not stated") !== modalityPick.value) return false;
        if (tagPick.value !== "" && !item.tags.includes(tagPick.value)) return false;
        if (schemaPick.value !== "" && item.schema !== schemaPick.value) return false;
        if (needle === "") return true;
        return `${item.itemID} ${item.schema ?? ""} ${item.tags.join(" ")} ${JSON.stringify(item.payload ?? "")}`.toLowerCase().includes(needle);
      });
    };

    const paintList = (): void => {
      listBody.replaceChildren();
      rows.clear();
      const shown = matching();
      if (shown.length === 0) {
        listBody.append(emptyState(t("panels.noItemMatchesTheseFilters")));
        return;
      }
      for (const item of shown) {
        const row = element("div", "wb-tr wb-store-row");
        row.tabIndex = 0; row.setAttribute("role", "button");
        row.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); row.click(); } });
        row.dataset["itemId"] = item.itemID;
        // Twelve characters shown, the whole id kept. A truncated id used as a key silently merges
        // two items into one, and the merge is invisible until something downstream is wrong.
        row.append(element("code", "wb-mono", item.shortID));
        row.append(element("span", "wb-td wb-dim", item.schema ?? t("panels.noSchema")));
        row.append(element("span", "wb-td wb-dim", item.modality ?? "—"));
        row.append(element("span", "wb-td wb-dim", item.tags.join(", ")));
        row.append(
          element("span", "wb-td", item.writtenByCallID === null ? t("panels.writeNotRecorded") : item.writtenByCallID),
        );
        if (item.unchanged) row.append(chip("UNCHANGED", "plain"));
        if (item.readByCallIDs.length > 0) row.append(chip(`READ ×${item.readByCallIDs.length}`, "warn"));
        if (item.ambiguousLink) row.append(chip("LINK IS A GUESS", "warn"));
        row.addEventListener("click", () => {
          selected = item;
          paintDetail();
          markSelection(item.itemID);
          context.bus.publish({ kind: "kbItem", itemID: item.itemID }, context.instanceID);
        });
        rows.set(item.itemID, row);
        listBody.append(row);
      }
      markSelection(selected?.itemID ?? null);
    };

    const markSelection = (itemID: string | null): void => {
      for (const [id, row] of rows) row.classList.toggle("is-selected", id === itemID);
    };

    const paintDetail = (): void => {
      detail.replaceChildren();
      if (selected === null) {
        detail.append(emptyState(t("panels.selectAnItemToSee")));
        return;
      }
      const head = element("div", "wb-store-head");
      head.append(element("code", "wb-mono", selected.itemID));
      if (selected.unchanged) head.append(chip("UNCHANGED", "plain"));
      detail.append(head);

      const provenance = element("div", "wb-store-provenance");
      /*
       * Written by, then read by. In that order and always both, because the pattern this exists to
       * expose is exactly the sequence: a value computed by the model, stored, and read back later as
       * though the store were its source.
       */
      provenance.append(label("written by"));
      provenance.append(callLink(selected.writtenByCallID, context));
      provenance.append(label("read back by"));
      if (selected.readByCallIDs.length === 0) provenance.append(element("span", "wb-dim", t("panels.neverRead")));
      for (const callID of selected.readByCallIDs) provenance.append(callLink(callID, context));
      detail.append(provenance);
      const references = element("div", "wb-store-references"); references.append(label("Referenced evidence"));
      if (!selected.references.length) references.append(element("p", "wb-dim", t("panels.noReferencesReportedForThis")));
      for (const id of selected.references) {
        const known = items.find(item => item.itemID === id);
        if (known) {
          const link = element("button", "wb-call-link", `${known.shortID} · ${known.modality ?? t("panels.modalityNotReported")}`);
          link.type = "button";
          link.addEventListener("click", () => { selected = known; paintDetail(); markSelection(id); repaintGraph(id); context.bus.publish({ kind: "kbItem", itemID: id }, context.instanceID); });
          references.append(link);
        } else references.append(element("p", "wb-dim", t("panels.outsideThisLoadedRunEvidence", { id })));
      }
      detail.append(references);

      detail.append(element("div", "wb-popover-label", t("panels.payload")));
      detail.append(tree(selected.payload, 0));
    };

    /*
     * Assigned once the view exists, and called from the click that opens a node.
     *
     * The workspace does not deliver a selection back to the panel that raised it, so a node clicked
     * here opened its payload, published to every other panel, and stayed unhighlighted in the graph
     * somebody had just clicked in — along with everything it references, which is the point of
     * selecting it.
     */
    let repaintGraph: (itemID: string | null) => void = () => {};

    const view = graphView(graph, {
      matching,
      open: (item) => {
        selected = item;
        paintDetail();
        markSelection(item.itemID);
        repaintGraph(item.itemID);
        context.bus.publish({ kind: "kbItem", itemID: item.itemID }, context.instanceID);
      },
      selectCall: (callID) => context.bus.publish({ kind: "call", callID }, context.instanceID),
      items,
    });

    repaintGraph = (itemID) => {
      if (mode === "graph") view.paint(itemID);
    };

    const paint = (): void => {
      listBox.replaceChildren();
      if (mode === "list") {
        listBox.append(listBody);
        paintList();
      } else {
        listBox.append(view.node);
        view.paint(selected?.itemID ?? null);
      }
    };
    const listBody = element("div", "wb-store-rows");
    modePick.addEventListener("change", () => {
      mode = modePick.value === "graph" ? "graph" : "list";
      context.setParams({ ...context.params, mode });
      paint();
    });

    search.addEventListener("input", paint);
    modalityPick.addEventListener("change", paint);
    tagPick.addEventListener("change", paint);
    schemaPick.addEventListener("change", paint);

    paint();
    paintDetail();

    return {
      subtitle: () => {
        const shown = matching().length;
        const unchanged = items.filter((item) => item.unchanged).length;
        const reads = items.reduce((total, item) => total + item.readByCallIDs.length, 0);
        return (
          `${shown === items.length ? items.length : `${shown} of ${items.length}`} items · ` +
          `${reads} read back${unchanged > 0 ? ` · ${unchanged} unchanged` : ""}`
        );
      },
      resize: () => {
        if (mode === "graph") view.paint(selected?.itemID ?? null);
      },
      compact: () => {
        const reads = items.reduce((total, item) => total + item.readByCallIDs.length, 0);
        return (
          `${count(items.length, "stored fact")}, ${count(graph.writes, "written")} by this run and ` +
          `${count(reads, "read")} back. ${count(graph.edges.length, "edge")} between them, ` +
          `${count(graph.cycles.length, "round trip")} through the store.`
        );
      },
      react: (selection) => {
        if (selection?.kind === "kbItem") {
          const found = items.find((item) => item.itemID === selection.itemID);
          if (found) {
            selected = found;
            paintDetail();
            markSelection(found.itemID);
            if (mode === "graph") view.paint(found.itemID);
            rows.get(found.itemID)?.scrollIntoView?.({ block: "nearest" });
          }
          return;
        }
        if (selection?.kind !== "call") return;
        if (mode === "graph") view.markCall(selection.callID);
        // A call is selected elsewhere: mark every item that call wrote or read, without changing
        // which item is open. Following a link should not close what the reader was looking at.
        for (const [id, row] of rows) {
          const item = items.find((candidate) => candidate.itemID === id);
          const touched =
            item !== undefined &&
            (item.writtenByCallID === selection.callID || item.readByCallIDs.includes(selection.callID));
          row.classList.toggle("is-linked", touched);
        }
      },
    };
  },
};

function callLink(callID: string | null, context: { bus: { publish(s: unknown, o?: string): void }; instanceID: string }): HTMLElement {
  if (callID === null) {
    // Not "unknown call" and not blank: the runtime did not record it, and that is a different
    // statement from the item having no writer.
    return element("span", "wb-dim", t("panels.notRecorded2"));
  }
  const button = element("button", "wb-link", callID);
  (button as HTMLButtonElement).type = "button";
  button.addEventListener("click", () =>
    context.bus.publish({ kind: "call", callID }, context.instanceID),
  );
  return button;
}

/**
 * A payload as a collapsible tree.
 *
 * Objects and arrays past the first two levels start closed, because a stored fact is often a nested
 * document and the reader opening it wants its shape before its contents. Nothing is elided: every
 * branch can be opened, and a leaf shows its whole value.
 */
function tree(value: unknown, depth: number): HTMLElement {
  if (value === null || value === undefined) return element("span", "wb-dim", t("panels.null"));
  if (typeof value !== "object") return element("code", "wb-mono", String(value));
  const entries = Array.isArray(value)
    ? value.map((item, index) => [String(index), item] as const)
    : Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return element("span", "wb-dim", Array.isArray(value) ? "[]" : "{}");
  const box = document.createElement("details");
  box.className = "wb-tree";
  box.open = depth < 2;
  const summary = document.createElement("summary");
  summary.textContent = Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`;
  box.append(summary);
  for (const [key, item] of entries) {
    const row = element("div", "wb-tree-row");
    row.append(label(key));
    row.append(tree(item, depth + 1));
    box.append(row);
  }
  return box;
}

/* ------------------------------------------------------------------------------------- the graph */

interface GraphHooks {
  matching(): KnowledgeItem[];
  open(item: KnowledgeItem): void;
  selectCall(callID: string): void;
  items: readonly KnowledgeItem[];
}

/**
 * The store drawn as what it is: nodes with edges, laid out once and frozen.
 *
 * Nodes are buttons in the DOM rather than shapes on a canvas — forty-three of them is nothing, and
 * it means every item is reachable by keyboard, readable by a screen reader, and visible to a test.
 * The edges go on a canvas underneath, because a line is not something anybody needs to focus.
 *
 * The scrubber is over write order and it earns its place immediately: in the reference run the
 * first write lands at call 121 of 137. Every fact the run stored was stored in the last twelve per
 * cent of it — which is a finding about how the model works, and is completely invisible in a list.
 */
function graphView(
  graph: KnowledgeGraph,
  hooks: GraphHooks,
): { node: HTMLElement; paint(selectedID: string | null): void; markCall(callID: string): void } {
  const box = element("div", "wb-graph");
  const stage = element("div", "wb-graph-stage");
  const canvas = document.createElement("canvas");
  canvas.className = "wb-graph-canvas";
  const dots = element("div", "wb-graph-nodes");
  stage.append(canvas, dots);

  const bar = element("div", "wb-graph-bar");
  const scrub = document.createElement("input");
  scrub.type = "range";
  scrub.className = "wb-graph-scrub";
  scrub.min = "0";
  scrub.max = String(Math.max(graph.writeWindow.ofCalls, 1));
  scrub.value = scrub.max;
  scrub.setAttribute("aria-label", t("panels.showTheStoreAsIt"));
  const when = element("span", "wb-dim");
  bar.append(label("as at call"), scrub, when);

  const note = element("p", "wb-note");
  const window_ = graph.writeWindow;
  note.textContent =
    window_.firstAt === null
      ? t("panels.thisRunRecordedNoWrites")
      : t("panels.theFirstAtCallOf", { count: count(graph.writes, t("panels.write")), firstAt: window_.firstAt, ofCalls: window_.ofCalls }) +
        t("panels.theLast", { round: Math.round(((window_.ofCalls - window_.firstAt) / Math.max(window_.ofCalls, 1)) * 100) }) +
        t("panels.ofTheRunNodesAre") +
        t("panels.dashedOneIsTwoItems") +
        t("panels.otherAndAreNeverJoined");

  const cycles = element("div", "wb-graph-cycles");
  if (graph.cycles.length > 0) {
    /*
     * The laundering check, stated as well as drawn.
     *
     * A value the model computed, stored, and read back carries the store's authority from that point
     * on. Drawing the loop is what makes it visible; naming it is what makes it findable by somebody
     * who has not learned to look for loops.
     */
    cycles.append(chip(`${count(graph.cycles.length, "round trip")}`, "warn"));
    cycles.append(
      element(
        "span",
        "wb-dim",
        t("panels.writtenByThisRunAnd") +
          t("panels.authorityRatherThanItsOwn"),
      ),
    );
  }
  box.append(bar, stage, note, cycles);

  const buttons = new Map<string, HTMLElement>();
  const byID = new Map(hooks.items.map((item) => [item.itemID, item]));
  for (const node of graph.nodes) {
    const dot = element("button", "wb-graph-node");
    (dot as HTMLButtonElement).type = "button";
    dot.dataset["itemId"] = node.itemID;
    dot.style.left = `${(node.x / 1000) * 100}%`;
    dot.style.top = `${(node.y / 1000) * 100}%`;
    dot.style.width = `${node.radius * 2}px`;
    dot.style.height = `${node.radius * 2}px`;
    dot.style.marginLeft = `${-node.radius}px`;
    dot.style.marginTop = `${-node.radius}px`;
    dot.title = titleOf(node);
    dot.setAttribute("aria-label", dot.title);
    /*
     * Two parts, so density can take them away in the right order.
     *
     * The schema name is a label and the short id is the identity — the store is content-addressed,
     * and two items can share a schema and be different facts. So when space runs out the name goes
     * first and the id goes last, and both come back on hover and for whatever is selected.
     */
    const name = element("span", "wb-graph-label", "");
    name.append(element("span", "wb-graph-schema", node.label));
    name.append(element("code", "wb-graph-id", node.shortID));
    dot.append(name);
    dot.addEventListener("click", () => {
      const item = byID.get(node.itemID);
      if (item) hooks.open(item);
    });
    buttons.set(node.itemID, dot);
    dots.append(dot);
  }

  const at = new Map(graph.nodes.map((node) => [node.itemID, node]));
  let cutoff = graph.writeWindow.ofCalls;
  // So a deferred repaint keeps whatever is open rather than clearing it.
  let lastSelected: string | null = null;

  /** Whether this node exists yet, at the scrubber's position. */
  const present = (node: GraphNode): boolean => node.wroteAt === null || node.wroteAt <= cutoff;

  const paint = (selectedID: string | null): void => {
    lastSelected = selectedID;
    const shown = new Set(hooks.matching().map((item) => item.itemID));
    const chosen = selectedID === null ? null : at.get(selectedID);
    // What the selection reaches: the calls that wrote and read it, and the items it names.
    const related = new Set<string>();
    if (chosen) {
      related.add(chosen.itemID);
      for (const edge of graph.edges) {
        if (edge.from === chosen.itemID) related.add(edge.to);
        if (edge.to === chosen.itemID) related.add(edge.from);
      }
    }

    for (const node of graph.nodes) {
      const dot = buttons.get(node.itemID)!;
      const visible = shown.has(node.itemID) && present(node);
      dot.hidden = !visible;
      dot.classList.toggle("is-selected", node.itemID === selectedID);
      dot.classList.toggle("is-related", chosen !== null && node.itemID !== selectedID && related.has(node.itemID));
      dot.classList.toggle("is-dimmed", chosen !== null && !related.has(node.itemID));
      // A value written and read back inside the same run: the round trip, marked on the node.
      dot.classList.toggle("is-roundtrip", node.readByCallIDs.length > 0 && node.writtenByCallID !== null);
      dot.classList.toggle("is-unchanged", node.unchanged);
    }
    when.textContent =
      cutoff >= graph.writeWindow.ofCalls
        ? t("panels.theWholeRun")
        : t("panels.callOfItems", { cutoff, length: graph.nodes.filter(present).length, length2: graph.nodes.length });

    /*
     * Labels only where there is room for them.
     *
     * Forty-three names in a hundred-pixel pane overlap into a grey smear that hides the graph it is
     * describing. Nothing is lost: every node keeps its full description on hover and in its
     * `aria-label`, so the identity is a pointer away and a screen reader has it regardless. Above
     * the threshold only the selection and what it reaches stay named, which is what a reader is
     * reading at that moment anyway.
     */
    /*
     * Measured rather than guessed, and the numbers were measured on screen.
     *
     * The first threshold let forty-three names render at four thousand square pixels each and they
     * collided into a grey smear that hid the graph they were describing. A name is about 110 pixels
     * wide and nodes cluster rather than spreading evenly, so it takes an order of magnitude more
     * room than the geometry suggests. Nothing is lost at any tier: every node keeps its whole
     * description in its title and `aria-label`.
     */
    const box_ = stage.getBoundingClientRect?.() ?? { width: 0, height: 0 };
    const area = (box_.width || stage.clientWidth || 320) * (box_.height || stage.clientHeight || 240);
    const each = area / Math.max(shown.size, 1);
    dots.classList.toggle("is-tight", each <= 9000 && each > 2400);
    dots.classList.toggle("is-crowded", each <= 2400);

    const size = fitCanvas(canvas, box_.width || stage.clientWidth || 320, box_.height || stage.clientHeight || 240);
    const ctx = context2d(canvas);
    const paint = palette(stage);
    // No canvas is a test fixture or a browser refusing one. The nodes and every fact about them are
    // still on the page; the graph loses its lines and none of its content.
    if (ctx === null || size === null) return;
    for (const edge of graph.edges) {
      const from = at.get(edge.from);
      const to = at.get(edge.to);
      if (!from || !to) continue;
      if (!shown.has(edge.from) || !shown.has(edge.to)) continue;
      if (!present(from) || !present(to)) continue;
      const faded = chosen !== null && !(related.has(edge.from) && related.has(edge.to));
      ctx.save();
      ctx.globalAlpha = faded ? 0.15 : 1;
      ctx.strokeStyle = edge.kind === "reference" ? paint.text : paint.borderStrong;
      ctx.lineWidth = edge.kind === "reference" ? 1.2 : 0.8;
      // Dashed for a co-derivation, which is this view's inference rather than the store's record.
      if (edge.kind === "co-derivation") ctx.setLineDash([3, 3]);
      const x1 = (from.x / 1000) * size.w;
      const y1 = (from.y / 1000) * size.h;
      const x2 = (to.x / 1000) * size.w;
      const y2 = (to.y / 1000) * size.h;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      if (edge.kind === "reference") arrowhead(ctx, x1, y1, x2, y2, to.radius, paint.text);
      ctx.restore();
    }
  };

  scrub.addEventListener("input", () => {
    cutoff = Number(scrub.value);
    paint(null);
  });

  /*
   * Paint again once the box has settled.
   *
   * The first paint runs while the panel is still being attached, so the stage measures at its CSS
   * minimum — and the density tier, which decides whether forty-three names go on the page, was being
   * chosen from a box a quarter of the real size and never revisited. One frame later the flexbox has
   * run and the measurement means something.
   */
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => paint(lastSelected));

  return {
    node: box,
    paint,
    markCall: (callID) => {
      for (const node of graph.nodes) {
        const touched = node.writeCallIDs.includes(callID) || node.readByCallIDs.includes(callID);
        buttons.get(node.itemID)?.classList.toggle("is-linked", touched);
      }
    },
  };
}

function titleOf(node: GraphNode): string {
  return [
    `${node.label} · ${node.shortID}`,
    t("panels.bytes", { bytes: node.bytes }),
    node.modality ?? t("panels.modalityNotStated"),
    node.writtenByCallID === null ? t("panels.writeNotRecorded") : t("panels.writtenBy", { writtenByCallID: node.writtenByCallID }),
    // Two arrows into one node, said in words: the store did not grow and the model wrote twice.
    node.writeCallIDs.length > 1 ? t("panels.storedAgainAtAlreadyPresent", { join: node.writeCallIDs.slice(1).join(", ") }) : null,
    node.readByCallIDs.length > 0 ? t("panels.readBackBy", { join: node.readByCallIDs.join(", ") }) : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

/** A head on the reference arrows, stopping at the target node's edge rather than at its centre. */
function arrowhead(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  radius: number,
  // Passed in rather than read here: a canvas cannot resolve a CSS var, and this function has no
  // element to read the theme from.
  ink: string,
): void {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const tipX = x2 - Math.cos(angle) * radius;
  const tipY = y2 - Math.sin(angle) * radius;
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(tipX - Math.cos(angle - 0.4) * 6, tipY - Math.sin(angle - 0.4) * 6);
  ctx.lineTo(tipX - Math.cos(angle + 0.4) * 6, tipY - Math.sin(angle + 0.4) * 6);
  ctx.closePath();
  ctx.fillStyle = ink;
  ctx.fill();
}
