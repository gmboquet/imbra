import type { WorkspaceGraphPage } from "@imbra/client-contracts";
import { t } from "./i18n.js";
import { deletionWarning } from "./admin-model.js";
import { claimExtras, readClaim } from "./claim-shape.js";
import { dressRetire, retireControl } from "./retire-control.js";
import {
  addedInChat, canonicalId, emptyGraph, filePathFor, fitView, foldFolders, folderOf, IN_CHATS, InfoLayout, labelPlacer, matches, mergePage, neighbours, nodeAt, radiusOf,
  rankMatches, runOfNode, spotsAround, withoutNode, type FitItem, type InfoEdge, type InfoGraph, type InfoNode, type LabelObstacle, type LabelRequest, type PlacedLabel,
} from "./info-graph.js";

/**
 * Info: everything the app knows from the chats and files it was given, in one place.
 *
 * It was three things in three corners of the Library — a claim list inside a collapsed section named
 * "Evidence, connections and gaps", an explorer under two store-connection forms, and a graph that the
 * daemon served and nothing drew. Here they are one view with three ways of looking:
 *
 * - **Graph** — facts, the files they were read from, and the sources they cite that the store does
 *   not hold, drawn and explorable.
 * - **Facts** — the searchable list, reaching the whole store rather than the page the window holds.
 * - **Files** — what was given to the app, as files, with each one's contents.
 *
 * The panes other than the graph are the Library's own components, moved rather than rebuilt: the
 * page's markup places them, and this only chooses which one is showing.
 */

export type InfoTab = "graph" | "facts" | "files";
const TABS: readonly InfoTab[] = ["graph", "facts", "files"];

/** A fact in full, where the workbench holds it; the graph only carries a cut line. */
export interface InfoFactDetail {
  statement: string;
  source: string | null;
  sourcePath: string | null;
  /** The run a fact was remembered from, read off its evidence. */
  runId: string | null;
}

/**
 * What the Facts list lends the graph, connected once both exist (see `connect`).
 *
 * All optional: without them the find box searches what is drawn, and the card offers no Retire.
 */
export interface InfoConnections {
  /** The store searched for facts, as the Facts list searches it: ids, best first. */
  searchFacts?: (query: string) => Promise<{ ids: string[]; searched: number }>;
  /** Named facts and their lines, as a graph page. Throws where the daemon has no such route. */
  graphNodes?: (ids: readonly string[]) => Promise<WorkspaceGraphPage>;
  /** A press on Retire: null when it only armed the fact, else whether the store retired it. */
  retireFact?: (id: string) => Promise<boolean> | null;
  /** The fact a Retire press has armed, wherever it was pressed, so the card can show it armed. */
  armedFact?: () => string | null;
}

export interface InfoViewOptions extends InfoConnections {
  /** One page of the store's graph, from the start when `cursor` is null. Absent when not served. */
  graphPage?: (cursor: string | null) => Promise<WorkspaceGraphPage>;
  /** How many facts the store holds, when known, so "drawn" can say "of how many". */
  totalFacts: () => number | null;
  /** The full record for a fact the graph shows by its cut line, when the workbench holds it. */
  factDetail: (id: string) => InfoFactDetail | null;
  /** Show a file in the Files view, with its contents. False when the Files view does not hold it. */
  showFile: (path: string) => boolean;
  /** Open the chat a run belongs to. False when this window has no saved chat for it. */
  openRun: (runId: string) => boolean;
  /** The title of the chat a run belongs to, where this window holds it; the graph names the chat by it. */
  chatTitle?: (runId: string) => string | null;
  /** Show a fact in the list, by what to search for. */
  showInFacts: (query: string) => void;
  /** Start a question in chat with this opening; absent where there is no chat to start one in. */
  askAbout?: (opening: string) => void;
  /** Open the Library, where files are added; offered while the store holds nothing. */
  openLibrary?: () => void;
  /**
   * The people the workspace knows, as a key that changes when they do. The graph draws them, and a
   * person added in Team was missing from it until the page was reloaded, since no fact had changed
   * (2026-09-30).
   */
  peopleKey?: () => string;
  /** The stored items closest in meaning to a text, best first; absent where the store cannot say. */
  similarTo?: (text: string) => Promise<ReadonlyArray<{ id: string; score: number }>>;
  announce: (message: string, isError?: boolean) => void;
  storage?: Pick<Storage, "getItem" | "setItem">;
}

/** How close in meaning another fact must be to be offered as like this one. */
const RELATED_FLOOR = 0.6;

export interface InfoViewHandle {
  /** Follow the workbench: counts, and whether the store has moved on since the graph was drawn. */
  refresh(): void;
  /** Make a tab the one showing, and draw the graph if that is the one and it has not been drawn. */
  show(tab?: InfoTab): void;
  /** Called when the Info view itself is shown or hidden, so the graph animates only while seen. */
  visible(seen: boolean): void;
  /** Take what the Facts list lends the graph: its store search, facts by id, and retiring. */
  connect(more: InfoConnections): void;
  destroy(): void;
}

const TAB_KEY = "imbra:info:tab";
const MIN_SCALE = 0.05;
const MAX_SCALE = 6;
/**
 * How many facts are drawn without anybody asking.
 *
 * The first page was all that was drawn, and a page is about a hundred nodes: on a store whose first
 * page is facts read from files, every fact from a chat waited behind "Draw more facts". Pages now
 * follow each other in the background, with the count said as it grows, up to about a thousand facts;
 * past that the store is large enough that drawing more is a choice.
 */
const AUTO_FACTS = 1000;
/** How many more facts one press of "Draw more facts" reads, a page at a time. */
const MORE_FACTS = 500;
/** How far the find box pages on for facts the daemon cannot send by id, before it says so. */
const FIND_PAGES = 40;
/** Under this width the card sits under the graph instead of over it: see `info.css`. */
const NARROW = "(max-width: 600px)";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

/** The run a fact was remembered from, if its evidence names one. */
export function runOfEvidence(evidence: readonly string[] | null | undefined): string | null {
  for (const item of evidence ?? []) {
    const found = /mixle-agent:\/\/run\/(run-[A-Za-z0-9-]+)/.exec(item);
    if (found) return found[1]!;
  }
  return null;
}

/**
 * Which kinds are drawn.
 *
 * Everything but the recorder to begin with. Every fact read from a file cites the indexer that read
 * it, so drawn by default the indexer is a hub that every file's facts are pulled towards — true, and
 * the least interesting fact in the store. It is one press away for anybody asking who did the reading.
 */
type Shown = Record<"fact" | "file" | "chat" | "missing" | "agent" | "person", boolean>;

/** A fact's name, read once: labels do not change, and names are asked for on every frame. */
const factNames = new WeakMap<InfoNode, string>();

/**
 * The titles of the chats this window holds, by run, as the mounted view was given them.
 *
 * A chat was drawn as "Chat 3a59321c", the first characters of its run's id, beside files drawn by
 * their names: six diamonds nobody could tell apart without opening each. Where this window holds the
 * chat, it is named as its list names it; a chat from another window keeps the id.
 */
let chatTitleOf: ((runId: string) => string | null) | null = null;

/**
 * A fact short enough to quote in a question: its first sentence when that is enough to know it by,
 * else its words up to `max`, and never a word cut in two. "Ask about this" opened a question on
 * "…the stacking velocity model b” from standup-0925.wav" (2026-09-29).
 */
export function quotedFact(text: string, max = 80): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const sentence = /^.{20,}?[.!?](?= )/.exec(line)?.[0];
  if (sentence !== undefined && sentence.length <= max) return sentence;
  const space = line.lastIndexOf(" ", max);
  return `${(space > max / 2 ? line.slice(0, space) : line.slice(0, max)).replace(/[,;:]$/, "")}…`;
}

/** How many of the find box's matches are named on the graph; the others are marked without their names. */
const NAMED_FINDINGS = 24;

/** A chat's title cut to fit beside its node. */
function clipped(title: string, max = 40): string {
  const line = title.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

/**
 * A node's name as a reader would say it, rather than the identifier the store keeps.
 *
 * A fact is named as its card says it: a grid's cut line of numbers was drawn beside it as its name,
 * "DSAA 60 40 -60.2 -59.9 …", and a slice of JSON or code likewise.
 */
export function displayLabel(node: InfoNode): string {
  if (node.kind === "chat") {
    const run = runOfNode(node);
    const title = run !== null ? chatTitleOf?.(run)?.trim() : undefined;
    if (title) return clipped(title);
    // The question the daemon says was asked in it, where it said one rather than the turn's address.
    if (node.label !== "" && !node.label.startsWith("mixle-agent://")) return clipped(node.label);
    return t("info.chatLabel", { run: (run ?? node.id).replace(/^run-/, "").slice(0, 8) });
  }
  if (node.kind === "agent") return t("info.agentLabel", { name: node.id.replace(/^agent:\/\//, "").replace(/^runtime:/, "") });
  if (node.kind !== "fact") return node.label;
  let name = factNames.get(node);
  if (name === undefined) {
    name = readClaim(node.label, { source: node.path, basis: node.basis }).line ?? node.label;
    factNames.set(node, name);
  }
  return name;
}

/** A name as the graph draws it: cut, so a statement cannot become a line across the picture. */
const cutName = (name: string): string => (name.length > 48 ? `${name.slice(0, 47)}…` : name);

/** Room kept right of a picked node for its label, before the card that opened for it. */
const LABEL_ROOM = 220;

/** Screen position of a world point under a view. */
function toScreen(view: { scale: number; x: number; y: number }, wx: number, wy: number): [number, number] {
  return [wx * view.scale + view.x, wy * view.scale + view.y];
}

export function mountInfoView(root: HTMLElement, panes: Record<InfoTab, HTMLElement>, given: InfoViewOptions): InfoViewHandle {
  // A copy, because `connect` adds to it after mounting.
  const options: InfoViewOptions = { ...given };
  chatTitleOf = options.chatTitle ?? null;
  const storage = options.storage;
  let tab: InfoTab = "graph";
  try {
    const saved = storage?.getItem(TAB_KEY);
    if (saved && (TABS as readonly string[]).includes(saved)) tab = saved as InfoTab;
  } catch { /* A remembered tab is a convenience; without storage the graph is where it starts. */ }

  /* ------------------------------------------------------------------------------------ the tabs */
  const bar = el("div", "info-tabs");
  bar.setAttribute("role", "tablist");
  bar.setAttribute("aria-label", t("info.tabsLabel"));
  const buttons = new Map<InfoTab, HTMLButtonElement>();
  const labels: Record<InfoTab, () => string> = {
    graph: () => t("info.tabGraph"),
    facts: () => t("info.tabFacts"),
    files: () => t("info.tabFiles"),
  };
  for (const name of TABS) {
    const button = el("button", "info-tab", labels[name]());
    button.type = "button";
    button.setAttribute("role", "tab");
    button.dataset["infoTab"] = name;
    button.addEventListener("click", () => show(name));
    // Arrow keys move along the tabs, which is what a tab list promises a keyboard.
    button.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      event.preventDefault();
      const at = TABS.indexOf(name);
      const next = TABS[(at + (event.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length]!;
      show(next);
      buttons.get(next)?.focus();
    });
    buttons.set(name, button);
    bar.append(button);
  }
  root.replaceChildren(bar);

  /* ----------------------------------------------------------------------------------- the graph */
  const graphPane = panes.graph;
  const toolbar = el("div", "info-graph-toolbar");
  const search = el("input", "info-graph-search");
  search.type = "search";
  search.placeholder = t("info.searchGraph");
  search.setAttribute("aria-label", t("info.searchGraph"));
  const shown: Shown = { fact: true, file: true, chat: true, missing: true, agent: false, person: true };
  const toggles = el("div", "info-kinds");
  const toggle = (kind: keyof Shown): HTMLButtonElement => {
    const button = el("button", `info-kind info-kind-${kind}`);
    button.type = "button";
    button.setAttribute("aria-pressed", String(shown[kind]));
    button.addEventListener("click", () => {
      shown[kind] = !shown[kind];
      button.setAttribute("aria-pressed", String(shown[kind]));
      // The layout follows what is shown, so a hidden hub stops pulling everything towards it.
      if (selected && !visibleGraph().byId.has(selected.id)) select(null);
      layout.update(visibleGraph(), 0.35);
      kick();
      draw();
    });
    toggles.append(button);
    return button;
  };
  const kindButtons = { fact: toggle("fact"), file: toggle("file"), chat: toggle("chat"), person: toggle("person"), missing: toggle("missing"), agent: toggle("agent") };
  const zoom = el("div", "info-zoom");
  const zoomButton = (label: string, text: string, run: () => void): HTMLButtonElement => {
    const button = el("button", "info-zoom-button", text);
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.addEventListener("click", run);
    zoom.append(button);
    return button;
  };
  zoomButton(t("info.zoomOut"), "−", () => zoomBy(1 / 1.4));
  zoomButton(t("info.zoomIn"), "+", () => zoomBy(1.4));
  zoomButton(t("info.fit"), "⤢", () => { following = false; fit(); draw(); });
  toolbar.append(search, toggles, zoom);

  /*
   * The card sits in a frame with the stage rather than inside it: over the graph where there is
   * room, and under it on a phone, where a card over a 390-pixel graph covered the very node it had
   * just been centred on.
   */
  const frame = el("div", "info-graph-frame");
  const stage = el("div", "info-graph-stage");
  const canvas = el("canvas", "info-graph-canvas");
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "img");
  const status = el("p", "info-graph-status muted");
  status.setAttribute("aria-live", "polite");
  const card = el("aside", "info-graph-card");
  card.hidden = true;
  const hover = el("div", "info-graph-hover");
  hover.hidden = true;
  stage.append(canvas, hover);
  frame.append(stage, card);
  const footer = el("div", "info-graph-footer");
  const drawn = el("span", "muted");
  const more = el("button", "secondary", t("info.drawMore"));
  more.type = "button";
  more.hidden = true;
  /*
   * Several pages a press, not one. A page is fifty facts, so a store of 2,300 took twenty-six presses
   * past the first thousand; a press now reads on until about five hundred more are drawn or the store
   * ends, and the count beside it moves as they arrive.
   */
  more.addEventListener("click", () => void (async () => {
    const until = graph.counts.facts + MORE_FACTS;
    while (!destroyed && !graph.complete && graph.nextCursor !== null && graph.counts.facts < until) {
      if (!(await nextPage())) break;
      counts();
    }
  })());
  const redraw = el("button", "secondary", t("info.redraw"));
  redraw.type = "button";
  redraw.hidden = true;
  redraw.addEventListener("click", () => void reload());
  footer.append(drawn, more, redraw);
  graphPane.prepend(toolbar, status, frame, footer);

  let graph: InfoGraph = emptyGraph();
  const layout = new InfoLayout(graph);
  let view = { scale: 1, x: 0, y: 0 };
  /**
   * Keep fitting the view while the layout spreads out, until somebody takes the controls: to everything
   * drawn, or to what the find box found once it has drawn what it found (`drawMissing`).
   */
  let following: boolean | "matches" = true;
  let selected: InfoNode | null = null;
  let hovered: InfoNode | null = null;
  let loaded = false;
  /** Set as the first page is asked for, before it is read, so a second `show` cannot ask again. */
  let starting = false;
  /** Pages following the first in the background, until the graph holds about `AUTO_FACTS` facts. */
  let autoloading = false;
  /** Whether the status line is saying something about loading, which a loaded page clears. */
  let loadSaid = false;
  let seen = false;
  let destroyed = false;
  let frameRequest: number | null = null;
  /** Facts the store held when the graph was drawn, so a change can be offered as a redraw. */
  let drawnAgainst: number | null = null;
  /** `options.peopleKey` as it was when the drawing started. */
  let drawnPeople: string | null = null;
  const peopleMoved = (): boolean => loaded && options.peopleKey !== undefined && drawnPeople !== null && options.peopleKey() !== drawnPeople;
  const context = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
  /** Names are measured once each: a name does not change, and measuring is the slow part of a fit. */
  const nameWidths = new Map<string, number>();
  /** Facts' names, read once from the whole statement where the workbench holds it. */
  const names = new Map<string, string>();

  /**
   * A node's name in this view. A fact the workbench holds whole is named from its statement: the
   * store's line for it has its line breaks folded away, so a CSV read as a run-on line of commas.
   */
  function nameOf(node: InfoNode): string {
    if (node.kind !== "fact") return displayLabel(node);
    let name = names.get(node.id);
    if (name === undefined) {
      const detail = options.factDetail(node.id);
      name = (detail ? readClaim(detail.statement, { source: detail.source ?? node.path, basis: node.basis }).line : null) ?? displayLabel(node);
      names.set(node.id, name);
    }
    return name;
  }
  const FONT = "11px system-ui, -apple-system, sans-serif";
  const FOLDER_FONT = "600 12px system-ui, -apple-system, sans-serif";

  const size = (): { width: number; height: number } => ({ width: canvas.clientWidth || 800, height: canvas.clientHeight || 520 });

  function nameWidth(node: InfoNode): number {
    const known = nameWidths.get(node.id);
    if (known !== undefined) return known;
    const width = context ? context.measureText(cutName(nameOf(node))).width : cutName(nameOf(node)).length * 6;
    nameWidths.set(node.id, width);
    return width;
  }

  /** Whose names are drawn whatever the zoom: what is picked, hovered, searched for, or beside the pick. */
  function namedAlways(shownGraph: InfoGraph): Set<string> {
    const always = new Set<string>();
    if (selected) {
      always.add(selected.id);
      for (const { node } of neighbours(shownGraph, selected.id)) always.add(node.id);
    }
    if (hovered) always.add(hovered.id);
    // The best of what was found, not all of it: "bg/many" matched 1,255 nodes, and naming every one
    // drew a disc of labels nobody could read (2026-09-30). The rest are still marked as found.
    for (const node of findings(shownGraph).slice(0, NAMED_FINDINGS)) always.add(node.id);
    return always;
  }

  /**
   * What the find box has found in what is drawn, best first: the drawn nodes that answer it, then
   * the facts the store's search found that are drawn under a line too short to show the word — a
   * fact's line is its first 110 characters, and "Mississauga" was in the rest.
   */
  function findings(shownGraph: InfoGraph = visibleGraph()): InfoNode[] {
    const query = search.value.trim();
    if (query === "") return [];
    const local = rankMatches(shownGraph.nodes, query);
    if (!found || found.query !== query) return local;
    const seen = new Set(local.map((node) => node.id));
    const stored = found.ids.map((id) => shownGraph.byId.get(id)).filter((node): node is InfoNode => node !== undefined && !seen.has(node.id));
    return [...local, ...stored];
  }

  function fit(): void {
    const shownGraph = visibleGraph();
    const { width, height } = size();
    if (context) context.font = FONT;
    const always = namedAlways(shownGraph);
    const items: FitItem[] = shownGraph.nodes.map((node) => {
      const named = always.has(node.id) ? 0 : node.kind === "file" || node.kind === "chat" ? 0.45 : Infinity;
      return { x: node.x, y: node.y, radius: radiusOf(node), label: named === Infinity ? 0 : nameWidth(node), labelFrom: named };
    });
    view = fitView(items, width, height, { pad: 24, min: MIN_SCALE, max: 2.2 });
  }

  /** Fit the view to what the find box found, each with room for its name, which a match always shows. */
  function fitMatches(): void {
    const hits = findings();
    if (hits.length === 0) return;
    const { width, height } = size();
    if (context) context.font = FONT;
    view = fitView(hits.map((node) => ({ x: node.x, y: node.y, radius: radiusOf(node), label: nameWidth(node), labelFrom: 0 })),
      width, height, { pad: 24, min: MIN_SCALE, max: 2.2 });
  }

  function zoomBy(factor: number, at?: [number, number]): void {
    following = false;
    const { width, height } = size();
    const [cx, cy] = at ?? [width / 2, height / 2];
    const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, view.scale * factor));
    const k = scale / view.scale;
    view = { scale, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k };
    draw();
  }

  /** Folders the reader opened, and the node drawn for each large folder (`foldFolders`). */
  const opened = new Set<string>();
  const hubs = new Map<string, InfoNode>();
  /** The last narrowing, reused while nothing it depends on has changed: it is asked for many times a frame. */
  let narrowed: { graph: InfoGraph; key: string; result: InfoGraph } | null = null;

  /** The graph as currently narrowed: hidden kinds and every line touching them left out, large folders folded. */
  function visibleGraph(): InfoGraph {
    const query = search.value.trim();
    const key = `${JSON.stringify(shown)}|${[...opened].join("\u0000")}|${query}|${found?.query === query ? found.ids.length : -1}`;
    if (narrowed && narrowed.graph === graph && narrowed.key === key) return narrowed.result;
    let base = graph;
    if (!(shown.fact && shown.file && shown.chat && shown.missing && shown.agent)) {
      const keep = (node: InfoNode): boolean => node.kind === "other" || node.kind === "folder" || shown[node.kind];
      const nodes = graph.nodes.filter(keep);
      const byId = new Map(nodes.map((node) => [node.id, node]));
      const edges = graph.edges.filter((edge) => byId.has(edge.source) && byId.has(edge.target));
      base = { ...graph, nodes, edges, byId };
    }
    const storeFound = found?.query === query ? new Set(found.ids) : null;
    const result = foldFolders(base, {
      opened,
      hubs,
      name: (folder, files) => `${folder === IN_CHATS ? t("info.addedInChats") : folder.split(/[\\/]/).filter(Boolean).slice(-2).join("/")} · ${t("info.kindFiles", { count: files })}`,
      ...(query !== "" ? { sought: (node: InfoNode) => matches(node, query) || (storeFound?.has(node.id) ?? false) } : {}),
    });
    narrowed = { graph, key, result };
    return result;
  }

  /** Let the layout follow a folder a search opened, or one it let fold again when it moved on. */
  let foldedShape = "";
  function refold(): void {
    const shape = visibleGraph().nodes.filter((node) => node.kind === "folder").map((node) => `${node.id}:${node.open}`).join("|");
    if (shape === foldedShape) return;
    foldedShape = shape;
    layout.update(visibleGraph(), 0.4);
    kick();
  }

  /** Open a folder drawn as itself, or fold it again, and let the files settle round it. */
  function toggleFolder(hub: InfoNode): void {
    if (hub.path === null) return;
    if (hub.open) opened.delete(hub.path); else opened.add(hub.path);
    if (selected) select(null);
    // The tip said what a click would do, and the click has done it.
    hovered = null;
    hover.hidden = true;
    layout.update(visibleGraph(), 0.6);
    kick();
    centerOn(hub);
  }

  function color(name: string, fallback: string): string {
    try {
      const value = getComputedStyle(stage).getPropertyValue(name).trim();
      return value || fallback;
    } catch {
      return fallback;
    }
  }

  function draw(): void {
    if (!context || destroyed) return;
    const { width, height } = size();
    const ratio = globalThis.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const shownGraph = visibleGraph();
    const query = search.value.trim();
    // What the find box found, best first: the best match's name is placed first and gets the best room.
    const litAt = query === "" ? null : new Map(findings(shownGraph).map((node, at) => [node.id, at]));
    const lit = litAt === null ? null : new Set(litAt.keys());
    // A selection lights its neighbourhood; everything else steps back so the lines can be followed.
    const near = selected ? new Set([selected.id, ...neighbours(shownGraph, selected.id).map((n) => n.node.id)]) : null;
    // A selection wins over a search: somebody who picked a node wants it and its lines, whatever
    // they typed a moment ago.
    const faded = (id: string): boolean => near !== null ? !near.has(id) : lit !== null && !lit.has(id);
    const palette = {
      fact: color("--info-fact", "#0d7a5a"),
      file: color("--info-file", "#2f6fbf"),
      chat: color("--info-chat", "#8a4fbf"),
      person: color("--info-person", "#b3590a"),
      agent: color("--text-3", "#5f6c67"),
      missing: color("--info-missing", "#b3261e"),
      other: color("--text-3", "#5f6c67"),
      edge: color("--info-edge", "#9aa7a2"),
      text: color("--text", "#17201c"),
      folder: color("--text-2", "#3d4a45"),
      halo: color("--surface", "#ffffff"),
    };

    context.lineWidth = 1;
    for (const edge of shownGraph.edges) {
      const a = shownGraph.byId.get(edge.source);
      const b = shownGraph.byId.get(edge.target);
      if (!a || !b) continue;
      const [x1, y1] = toScreen(view, a.x, a.y);
      const [x2, y2] = toScreen(view, b.x, b.y);
      context.globalAlpha = faded(a.id) && faded(b.id) ? 0.06 : near && near.has(a.id) && near.has(b.id) ? 0.9 : 0.32;
      context.strokeStyle = edge.missing ? palette.missing : palette.edge;
      context.setLineDash(edge.missing ? [4, 4] : []);
      context.beginPath();
      context.moveTo(x1, y1);
      context.lineTo(x2, y2);
      context.stroke();
    }
    context.setLineDash([]);

    /** Every node drawn in full, as a box a name keeps off (`labelPlacer`), and which box is whose. */
    const glyphs: LabelObstacle[] = [];
    const glyphOf = new Map<InfoNode, number>();
    for (const node of shownGraph.nodes) {
      const [x, y] = toScreen(view, node.x, node.y);
      const r = Math.max(2, radiusOf(node) * Math.min(1.6, Math.max(0.55, view.scale)));
      if (x < -r || y < -r || x > width + r || y > height + r) continue;
      if (!faded(node.id)) {
        // A diamond's points reach past its radius, and a ring is drawn round what is picked or hovered.
        const reach = Math.max(node.kind === "chat" || node.kind === "person" ? r * 1.25 : r, node === selected || node === hovered ? r + 4 : 0) + 1;
        glyphOf.set(node, glyphs.length);
        glyphs.push({ box: [x - reach, y - reach, x + reach, y + reach], small: node.kind === "fact" });
      }
      context.globalAlpha = faded(node.id) ? 0.14 : 1;
      context.fillStyle = palette[node.kind];
      context.beginPath();
      if (node.kind === "folder") {
        // A container of files: its colour, held lightly, with a firm edge, and the more it holds the larger.
        context.roundRect?.(x - r, y - r, r * 2, r * 2, 5);
        const whole = context.globalAlpha;
        context.globalAlpha = whole * (node.open ? 0.12 : 0.28);
        context.fillStyle = palette.file;
        context.fill();
        context.globalAlpha = whole;
        context.strokeStyle = palette.file;
        context.lineWidth = 2;
        context.stroke();
        context.lineWidth = 1;
        continue;
      }
      if (node.kind === "file") context.rect(x - r, y - r, r * 2, r * 2);
      else if (node.kind === "chat") {
        // A diamond: a conversation, told apart from a fact at a glance and without colour alone.
        context.moveTo(x, y - r * 1.25); context.lineTo(x + r * 1.25, y); context.lineTo(x, y + r * 1.25); context.lineTo(x - r * 1.25, y);
        context.closePath();
      } else if (node.kind === "person") {
        // A triangle: somebody the workspace knows, told apart from facts, files and chats without colour.
        context.moveTo(x, y - r * 1.25); context.lineTo(x + r * 1.1, y + r * 0.75); context.lineTo(x - r * 1.1, y + r * 0.75);
        context.closePath();
      } else context.arc(x, y, r, 0, Math.PI * 2);
      if (node.kind === "missing") {
        // Hollow: a source cited and not held is an outline of something, not a thing.
        context.strokeStyle = palette.missing;
        context.lineWidth = 1.5;
        context.stroke();
        context.lineWidth = 1;
      } else {
        context.fill();
      }
      if (node === selected || node === hovered) {
        context.globalAlpha = 1;
        context.strokeStyle = palette.text;
        context.lineWidth = 2;
        context.beginPath();
        context.arc(x, y, r + 3, 0, Math.PI * 2);
        context.stroke();
        context.lineWidth = 1;
      }
    }

    // Names where they help and never so many that they become texture: files once the view is close
    // enough to read them, anything searched for or selected, and every fact only up close.
    context.font = FONT;
    context.textBaseline = "middle";
    // Of what was found, files and chats before facts: a file's name is short and says which one it is.
    const rank = (node: InfoNode): number => node === selected ? 0 : node === hovered ? 1
      : litAt?.has(node.id) ? 2 + (node.kind === "fact" ? 0.2 : 0) + 0.2 * litAt.get(node.id)! / litAt.size
      : node.kind === "folder" ? 2.5 : near?.has(node.id) ? 3 : node.kind === "file" || node.kind === "chat" || node.kind === "person" ? 4 : 5;
    // Of two files, the one more facts came from is drawn larger and named first.
    const candidates = shownGraph.nodes.filter((node) => {
      const wanted = node === selected || node === hovered || node.kind === "folder" || (near?.has(node.id) ?? false) || (lit?.has(node.id) ?? false) ||
        ((node.kind === "file" || node.kind === "chat" || node.kind === "person") && view.scale > 0.45) || view.scale > 2.4;
      return wanted && !faded(node.id);
    }).sort((a, b) => rank(a) - rank(b) || b.degree - a.degree);
    /*
     * Placed, not just drawn. Written in node order at one fixed spot, a neighbourhood of fourteen
     * facts printed fourteen names over each other and none could be read. Each name takes the first
     * free spot around its node (`spotsAround`) in order of how much it matters, clear of the names
     * placed before it and of every node drawn but its own (`labelPlacer`); a name with no free spot
     * waits for the reader to hover or zoom in. What is selected, hovered or found is placed first, so
     * nothing else takes its room, and the selected and hovered names are drawn where they cover least
     * when nowhere is free.
     *
     * A spot off the canvas is not free either. The right-hand spot was taken even at the edge, so a
     * name beside a node there was drawn cut off at the border; it moves to the left instead.
     */
    const place = labelPlacer({ width, height, nodes: glyphs });
    // The best of what was found is kept; the rest is marked, not named (`NAMED_FINDINGS`).
    const litRank = (node: InfoNode): number => litAt?.get(node.id) ?? Number.POSITIVE_INFINITY;
    const kept = (node: InfoNode): boolean => node === selected || node === hovered || litRank(node) < NAMED_FINDINGS;
    const named: Array<{ text: string; at: PlacedLabel }> = [];
    const nameNode = (node: InfoNode): void => {
      const [x, y] = toScreen(view, node.x, node.y);
      if (x < 0 || y < 0 || x > width || y > height) return;
      // Around a selected file, its facts drop the file's name, as they do on its card.
      const text = cutName(selected?.kind === "file" && node !== selected ? withinFile(nameOf(node), selected) : nameOf(node));
      const r = radiusOf(node) * Math.min(1.6, Math.max(0.55, view.scale)) * (node.kind === "chat" ? 1.25 : 1) + (node === selected || node === hovered ? 3 : 0);
      const glyph = glyphOf.get(node);
      const at = place({
        spots: spotsAround(x, y, r), width: context.measureText(text).width,
        ...(node === selected || node === hovered ? { over: "anything" as const } : {}), ...(glyph !== undefined ? { node: glyph } : {}),
      });
      if (at) named.push({ text, at });
    };
    for (const node of candidates) if (named.length < 80 && kept(node)) nameNode(node);
    /*
     * Each folder's name over its files (`folderOf`), placed before any name but what is kept, so the
     * files' names keep clear of it. Not while something is selected, when the lines out of it are what
     * is being read. It goes a line or two higher where the first place would hide one of their facts
     * under its plate, and under the files only where there is no room above them at all: a folder's
     * name under its files read as the caption of whatever was drawn below.
     */
    if (near === null) {
      const groups = new Map<string, { x: number; top: number; bottom: number; n: number }>();
      for (const node of shownGraph.nodes) {
        const folder = folderOf(node);
        if (folder === null) continue;
        const [x, y] = toScreen(view, node.x, node.y);
        const at = groups.get(folder) ?? { x: 0, top: Infinity, bottom: -Infinity, n: 0 };
        at.x += x; at.top = Math.min(at.top, y); at.bottom = Math.max(at.bottom, y); at.n += 1;
        groups.set(folder, at);
      }
      context.font = FOLDER_FONT;
      context.textAlign = "center";
      const drawnAsItself = new Set(shownGraph.nodes.filter((node) => node.kind === "folder").map((node) => node.path));
      for (const [folder, at] of [...groups].sort((a, b) => b[1].n - a[1].n)) {
        if (at.n < 3 || drawnAsItself.has(folder)) continue;
        const name = folder === IN_CHATS ? t("info.addedInChats") : folder.split(/[\\/]/).filter(Boolean).slice(-2).join("/");
        const text = `${name} · ${t("info.kindFiles", { count: at.n })}`;
        const cx = at.x / at.n;
        const plate = (ys: number[]): LabelRequest => ({ spots: ys.map((y) => ({ x: cx, y, align: "center" })), width: context.measureText(text).width, height: 16, pad: 3, over: "nodes" });
        const spot = place(plate([at.top - 16, at.top - 30, at.top - 44])) ?? place(plate([at.bottom + 16, at.bottom + 30]));
        if (!spot) continue;
        const [x0, y0, x1, y1] = spot.box;
        // On a plate, since it sits over the folder's own dots, where a halo alone left it hard to read.
        context.globalAlpha = lit === null ? 0.85 : 0.35;
        context.fillStyle = palette.halo;
        context.beginPath();
        context.roundRect?.(x0, y0, x1 - x0, y1 - y0, 4);
        context.fill();
        context.globalAlpha = lit === null ? 1 : 0.4;
        context.fillStyle = palette.folder;
        context.fillText(text, spot.x, spot.y);
      }
      context.font = FONT;
    }
    /*
     * Then what there is room for, but not every one of a large find or a large neighbourhood: a folder
     * of 637 files, picked, named them all round it, a ring of labels nobody could read (2026-09-30).
     */
    let neighbourNames = 0;
    for (const node of candidates) {
      if (named.length >= 80 || kept(node) || litRank(node) !== Number.POSITIVE_INFINITY) continue;
      if (near?.has(node.id) && ++neighbourNames > NAMED_FINDINGS) continue;
      nameNode(node);
    }
    for (const { text, at } of named) {
      context.textAlign = at.align;
      context.globalAlpha = 1;
      context.lineWidth = 3;
      context.strokeStyle = palette.halo;
      context.strokeText(text, at.x, at.y);
      context.fillStyle = palette.text;
      context.fillText(text, at.x, at.y);
    }
    context.textAlign = "left";
    context.globalAlpha = 1;
    context.lineWidth = 1;
  }

  function animate(): void {
    frameRequest = null;
    if (destroyed || !seen || tab !== "graph") return;
    // More steps per frame for a small graph, fewer for a large one, so a frame stays a frame.
    const steps = graph.nodes.length > 1500 ? 1 : graph.nodes.length > 400 ? 2 : 4;
    for (let i = 0; i < steps && !layout.settled; i += 1) layout.step();
    if (following === "matches") fitMatches();
    else if (following) fit();
    draw();
    if (!layout.settled) frameRequest = requestAnimationFrame(animate);
  }

  function kick(): void {
    if (frameRequest === null && seen && tab === "graph" && typeof requestAnimationFrame === "function") frameRequest = requestAnimationFrame(animate);
  }

  function counts(): void {
    const c = graph.counts;
    kindButtons.fact.textContent = t("info.kindFacts", { count: c.facts });
    kindButtons.file.textContent = t("info.kindFiles", { count: c.files });
    kindButtons.chat.textContent = t("info.kindChats", { count: c.chats });
    kindButtons.missing.textContent = t("info.kindMissing", { count: c.missing });
    kindButtons.agent.textContent = t("info.kindAgents", { count: c.agents });
    kindButtons.person.textContent = t("info.kindPeople", { count: c.people });
    kindButtons.person.hidden = c.people === 0;
    kindButtons.file.hidden = c.files === 0;
    kindButtons.chat.hidden = c.chats === 0;
    kindButtons.missing.hidden = c.missing === 0;
    kindButtons.agent.hidden = c.agents === 0;
    const total = options.totalFacts();
    const of = { drawn: c.facts.toLocaleString(), total: (total ?? c.facts).toLocaleString() };
    drawn.textContent = !loaded || graph.nodes.length === 0 ? "" : graph.complete ? t("info.drawnAll", { total: c.facts.toLocaleString() })
      : autoloading ? t("info.drawing", of) : t("info.drawn", of);
    more.hidden = !loaded || autoloading || graph.complete || graph.nextCursor === null;
    canvas.setAttribute("aria-label", t("info.canvasLabel", { facts: c.facts, files: c.files, chats: c.chats, missing: c.missing }));
    const now = options.totalFacts();
    /*
     * The baseline is the first count the workbench reports after drawing, not the one at the moment
     * of drawing: the graph can arrive before the workbench's first read, and a count of nothing then
     * offered a redraw the moment the real count came in, over a graph that was already current.
     */
    if (loaded && drawnAgainst === null && now !== null) drawnAgainst = now;
    // A page from another revision of the store is a drawing of two states at once.
    redraw.hidden = !loaded || (!graph.moved && !peopleMoved() && (drawnAgainst === null || now === null || now === drawnAgainst));
  }

  /** Say something on the status line, replacing whatever it said, with any control that goes with it. */
  function say(text: string, ...controls: HTMLElement[]): void {
    status.replaceChildren(...(text ? [document.createTextNode(text)] : []), ...controls.flatMap((control) => [document.createTextNode(" "), control]));
  }

  function sayLoad(text: string, ...controls: HTMLElement[]): void {
    say(text, ...controls);
    loadSaid = true;
  }

  /**
   * One page, merged. False when there is nothing more to read, the read failed, or the page named
   * itself as the next one: a cursor that does not move would keep the background walk reading the
   * same page for ever.
   */
  async function loadPage(cursor: string | null): Promise<boolean> {
    if (!options.graphPage) return false;
    more.disabled = true;
    if (!loaded) sayLoad(t("info.loading"));
    try {
      const page = await options.graphPage(cursor);
      if (destroyed) return false;
      const advanced = cursor === null || page.next_cursor !== cursor;
      graph = mergePage(graph, advanced ? page : { ...page, next_cursor: null });
      layout.update(visibleGraph(), loaded ? 0.5 : 1);
      loaded = true;
      if (cursor === null) {
        drawnAgainst = options.totalFacts();
        drawnPeople = options.peopleKey?.() ?? null;
      }
      if (loadSaid) { say(""); loadSaid = false; }
      /*
       * With the way to the Library beside it. The line said to add files there and offered nothing to
       * press, on the one screen a new workspace opens onto with nothing in it (2026-09-30).
       */
      if (graph.nodes.length === 0) {
        const open = options.openLibrary;
        if (open) {
          const button = el("button", "secondary button-small info-open-library", t("info.openLibrary"));
          button.type = "button";
          button.addEventListener("click", () => open());
          sayLoad(t("info.empty"), button);
        } else sayLoad(t("info.empty"));
      }
      // A search stands over pages arriving under it: its counts grow with them.
      else if (search.value.trim() !== "") sayMatches();
      stage.hidden = graph.nodes.length === 0;
      // An empty store is its one sentence: a search box, a "0 facts" chip and zoom buttons had nothing
      // to act on around it.
      toolbar.hidden = graph.nodes.length === 0;
      counts();
      kick();
      return advanced;
    } catch (error) {
      const retry = el("button", "secondary", t("info.retry"));
      retry.type = "button";
      retry.addEventListener("click", () => { retry.remove(); void (loaded ? nextPage() : start()); });
      sayLoad(t("info.failed", { reason: error instanceof Error ? error.message : String(error) }), retry);
      return false;
    } finally {
      more.disabled = false;
    }
  }

  /*
   * Pages are read one at a time and in order: the background walk, "Draw more facts" and the find
   * box can each ask for the next one, and two reads of the same cursor would draw one page twice and
   * skip the next.
   */
  let chain: Promise<unknown> = Promise.resolve();
  function nextPage(): Promise<boolean> {
    const run = chain.then(() => (loaded && (graph.complete || graph.nextCursor === null) ? false : loadPage(loaded ? graph.nextCursor : null)));
    chain = run.catch(() => false);
    return run;
  }

  /** The first page, then the rest in the background up to about a thousand facts. */
  async function start(): Promise<void> {
    if (starting) return;
    starting = true;
    const first = await nextPage().finally(() => { starting = false; });
    if (!first) return;
    autoloading = true;
    counts();
    try {
      while (!destroyed && !graph.complete && graph.nextCursor !== null && graph.counts.facts < AUTO_FACTS) {
        if (!(await nextPage())) break;
      }
    } finally {
      autoloading = false;
      counts();
    }
  }

  async function reload(): Promise<void> {
    graph = emptyGraph();
    layout.update(visibleGraph(), 1);
    loaded = false;
    selected = null;
    card.hidden = true;
    following = true;
    nameWidths.clear();
    names.clear();
    await start();
  }

  /* ------------------------------------------------------------------------ what a node says */
  /*
   * A fact under its file's card, without the file's name it begins with.
   *
   * Every fact read out of a workbook starts "well-tops.xlsx, sheet Tops, row 2: …", so the card for
   * well-tops.xlsx listed its own name twelve times and cut each line off before the part that differs.
   */
  function withinFile(name: string, file: InfoNode): string {
    if (file.kind !== "file") return name;
    const own = displayLabel(file);
    for (const joint of [", ", ": ", " — ", " - "]) {
      if (name.startsWith(own + joint) && name.length > own.length + joint.length) return name.slice(own.length + joint.length);
    }
    return name;
  }

  function linkWords(edge: InfoEdge, outgoing: boolean): string {
    const said = edge.kind === "derived_from" ? (outgoing ? t("info.linkReadFrom") : t("info.linkSourceOf"))
      : edge.kind === "evidenced_by" ? (outgoing ? t("info.linkCites") : t("info.linkCitedBy"))
      : edge.predicate === "mentions" ? (outgoing ? t("info.linkNames") : t("info.linkNamedIn"))
      : (edge.predicate ?? t("info.linkRefersTo"));
    return edge.missing ? `${said} ${t("info.linkMissing")}` : said;
  }

  /**
   * A fact's Retire, on its card: the same two presses as a Facts row, and the fact is forgotten by
   * the drawing only once the store has retired it.
   */
  function retireButton(node: InfoNode, names: string): HTMLButtonElement | null {
    const retire = options.retireFact;
    if (!retire) return null;
    // Facts drawn here that cite this one rest on it; retiring it leaves their lineage pointing at nothing.
    const resting = graph.edges.filter((edge) => edge.target === node.id && graph.byId.get(edge.source)?.kind === "fact");
    const warning = deletionWarning(node.id, resting.map((edge) => ({ id: edge.source, provenance: [node.id] })));
    const button = retireControl(node.id, names, options.armedFact?.() === node.id, warning);
    button.addEventListener("click", () => {
      const sent = retire(node.id);
      // The application dresses every control for the fact; this one is dressed here as well, so the
      // card says what the press did wherever it is mounted.
      dressRetire(button, sent === null && (options.armedFact ? options.armedFact() === node.id : true));
      if (sent === null) return;
      button.disabled = true;
      void sent.then((retired) => {
        button.disabled = false;
        if (!retired || destroyed) return;
        graph = withoutNode(graph, node.id);
        // The store's count has dropped by the one fact the drawing has just dropped too.
        if (drawnAgainst !== null) drawnAgainst -= 1;
        layout.update(visibleGraph(), 0.2);
        select(null);
        counts();
        kick();
      });
    });
    return button;
  }

  function select(node: InfoNode | null): void {
    selected = node;
    // Somebody picked one: the view stops following the matches it was keeping in frame.
    if (node && following === "matches") following = false;
    if (!node) {
      card.hidden = true;
      draw();
      return;
    }
    const detail = node.kind === "fact" ? options.factDetail(node.id) : null;
    const kindLabel = node.kind === "fact" ? t("info.kindFact") : node.kind === "file" ? t("info.kindFile")
      : node.kind === "chat" ? t("info.kindChat") : node.kind === "agent" ? t("info.kindAgent") : node.kind === "person" ? t("info.kindPerson")
      : node.kind === "missing" ? t("info.kindMissingOne") : t("info.kindOther");
    const close = el("button", "info-card-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", t("info.close"));
    close.addEventListener("click", () => { select(null); canvas.focus(); });
    const heading = el("div", "info-card-heading");
    heading.append(el("span", `info-card-kind info-kind-${node.kind}`, kindLabel), close);
    /*
     * What a fact says, read for its shape first. A slice of JSON, code, a recogniser's broken letters
     * or a grid of numbers was shown as the fact's text; it is said in one line, a table is drawn as a
     * table, and the stored text is folded underneath.
     */
    const statement = detail?.statement ?? node.label;
    const read = node.kind === "fact"
      ? readClaim(statement, { source: detail?.source ?? node.path, basis: node.basis })
      : { shape: { kind: "prose" as const }, line: null };
    const body = el("p", "info-card-text", read.line ?? (node.kind === "fact" ? statement : node.kind === "chat" ? t("info.chatText")
      : node.kind === "agent" ? t("info.agentText", { name: displayLabel(node) }) : node.label));
    const extras = node.kind === "fact" ? claimExtras(statement, read) : [];
    const links = neighbours(graph, node.id);
    const chatRun = detail?.runId ?? runOfNode(node);
    // Where a fact came from, by the file's name, rather than the daemon's "basis: decoded · kind: document".
    const from = detail?.source ?? detail?.sourcePath?.split("/").pop() ?? node.path?.split("/").pop() ?? null;
    const factMeta = from ? (node.basis === "decoded" || node.basis === null ? t("info.readFrom", { name: from }) : t("info.fromFile", { name: from }))
      : chatRun ? t("info.rememberedInChat") : node.detail;
    const meta = el("p", "info-card-meta muted", node.kind === "file" ? (addedInChat(node.path) ? t("info.addedInChat") : node.path ?? node.detail)
      : node.kind === "chat" ? (runOfNode(node) ?? node.id) : node.kind === "agent" ? node.id
      : node.kind === "fact" ? factMeta : node.detail);
    const actions = el("div", "info-card-actions");
    /*
     * The path the Files view can open. A fact's own is whole. A file node's is its own once the
     * daemon sends a real path; until then it is where the file sits in its upload group, and the
     * whole path is borrowed from a fact read from it.
     */
    const path = node.kind === "file"
      ? filePathFor(node, links.map(({ node: other }) => other.kind === "fact" ? options.factDetail(other.id)?.sourcePath ?? null : null))
      : detail?.sourcePath ?? node.path;
    if (path) {
      const open = el("button", "secondary", t("info.showInFiles"));
      open.type = "button";
      open.addEventListener("click", () => { if (!options.showFile(path)) options.announce(t("info.fileNotListed"), true); });
      actions.append(open);
    }
    if (chatRun) {
      const runId = chatRun;
      const chat = el("button", "secondary", t("info.openChat"));
      chat.type = "button";
      chat.addEventListener("click", () => { if (!options.openRun(runId)) options.announce(t("info.noChat"), true); });
      actions.append(chat);
    }
    /*
     * From something found to a question about it. The graph was a place to look things up and nothing
     * led from it to the chat, so asking about a file meant retyping its name in another view. The
     * opening names it; the question is the person's, and the run recalls its passages by it.
     */
    const askAbout = options.askAbout;
    if (askAbout && (node.kind === "file" || node.kind === "fact" || node.kind === "person")) {
      const ask = el("button", "secondary", t("info.askAboutThis"));
      ask.type = "button";
      const opening = node.kind === "file" || node.kind === "person"
        ? t("info.askAboutFile", { name: displayLabel(node) })
        : from
          ? t("info.askAboutFactFrom", { fact: quotedFact(read.line ?? statement), source: from })
          : t("info.askAboutFact", { fact: quotedFact(read.line ?? statement) });
      ask.addEventListener("click", () => askAbout(opening));
      actions.append(ask);
    }
    // Every fact that names a person, in the list that reaches the whole store, by their name.
    if (node.kind === "person") {
      const list = el("button", "secondary", t("info.showInFacts"));
      list.type = "button";
      list.addEventListener("click", () => options.showInFacts(node.label));
      actions.append(list);
    }
    if (node.kind === "fact") {
      const list = el("button", "secondary", t("info.showInFacts"));
      list.type = "button";
      // By its first line: the list's box is one line, and a statement's line breaks would be lost in it.
      const firstLine = statement.split(/\r?\n/).find((line) => line.trim() !== "") ?? statement;
      list.addEventListener("click", () => options.showInFacts(firstLine.replace(/…$/, "").trim().slice(0, 80)));
      actions.append(list);
      const retire = retireButton(node, (read.line ?? statement).replace(/\s+/g, " ").trim().slice(0, 60));
      if (retire) actions.append(retire);
    }
    const linked = el("div", "info-card-links");
    if (links.length > 0) {
      linked.append(el("p", "info-card-subhead muted", t("info.linkedTo", { count: links.length })));
      const listing = el("ul", "plain-list");
      for (const { node: other, edge } of links.slice(0, 12)) {
        const item = el("li");
        const go = el("button", "info-card-link");
        go.type = "button";
        go.append(el("span", `info-dot info-kind-${other.kind}`), el("span", "", `${linkWords(edge, edge.source === node.id)} · ${withinFile(nameOf(other), node)}`));
        go.addEventListener("click", () => { select(other); centerOn(other); });
        item.append(go);
        listing.append(item);
      }
      linked.append(listing);
      if (links.length > 12) linked.append(el("p", "muted", t("info.andMore", { count: links.length - 12 })));
    }
    if (node.kind === "file" && node.path) meta.title = node.path;
    /*
     * What else the store says something like this, from other files.
     *
     * The graph links a fact to the file it came from and nothing else, so two notes about the same well
     * sat in separate corners with no line between them. Closeness in meaning is the link the store can
     * vouch for without a model inventing entities; it is asked once the card is open, and drawn only
     * for the card still showing.
     */
    const related = el("div", "info-card-related");
    const similarTo = options.similarTo;
    if (similarTo && node.kind === "fact") {
      const shown = node;
      const own = (other: InfoNode): boolean => links.some(({ node: linked }) => linked.kind === "file" && neighbours(graph, other.id).some(({ node: file }) => file.id === linked.id));
      void similarTo(statement.slice(0, 400)).then((matches) => {
        if (selected !== shown || card.hidden) return;
        const near = matches
          .filter((match) => match.score >= RELATED_FLOOR && match.id !== shown.id)
          .map((match) => graph.byId.get(canonicalId(match.id)))
          .filter((other): other is InfoNode => other !== undefined && other.kind === "fact" && !own(other))
          .slice(0, 5);
        if (near.length === 0) return;
        const listing = el("ul", "plain-list");
        for (const other of near) {
          const go = el("button", "info-card-link");
          go.type = "button";
          go.append(el("span", `info-dot info-kind-${other.kind}`), el("span", "", nameOf(other)));
          go.addEventListener("click", () => { select(other); centerOn(other); });
          const item = el("li");
          item.append(go);
          listing.append(item);
        }
        related.replaceChildren(el("p", "info-card-subhead muted", t("info.likeThis")), listing);
      }).catch(() => undefined);
    }
    card.replaceChildren(heading, body, ...extras, meta, actions, linked, related);
    card.hidden = false;
    // Under the graph on a phone, the card is below the fold; bring it up rather than leave it unseen.
    if (typeof matchMedia === "function" && matchMedia(NARROW).matches) card.scrollIntoView?.({ block: "nearest" });
    else clearOfCard(node);
    draw();
  }

  /*
   * The picked node moved out from under its own card.
   *
   * The card floats over the graph's right side, and a node picked near that edge sat under the card
   * that opened for it, with its label and its neighbours' cut off. The view moves left until the node
   * stands in the middle of the open part, with room for its label; one already clear stays put.
   */
  function clearOfCard(node: InfoNode): void {
    if (typeof card.getBoundingClientRect !== "function" || typeof canvas.getBoundingClientRect !== "function") return;
    const area = canvas.getBoundingClientRect(), box = card.getBoundingClientRect();
    if (box.width === 0 || box.left <= area.left) return;
    const open = box.left - area.left, [x] = toScreen(view, node.x, node.y);
    if (x + LABEL_ROOM <= open) return;
    following = false;
    view = { ...view, x: view.x + open / 2 - x };
  }

  function centerOn(node: InfoNode): void {
    following = false;
    const { width, height } = size();
    view = { ...view, x: width / 2 - node.x * view.scale, y: height / 2 - node.y * view.scale };
    draw();
  }

  /* ---------------------------------------------------------------------------- the pointer */
  const world = (event: { clientX: number; clientY: number }): [number, number] => {
    const box = canvas.getBoundingClientRect();
    return [(event.clientX - box.left - view.x) / view.scale, (event.clientY - box.top - view.y) / view.scale];
  };
  let dragging: { x: number; y: number; moved: boolean } | null = null;
  canvas.addEventListener("pointerdown", (event) => {
    dragging = { x: event.clientX, y: event.clientY, moved: false };
    canvas.setPointerCapture?.(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (dragging) {
      const dx = event.clientX - dragging.x;
      const dy = event.clientY - dragging.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) dragging.moved = true;
      if (dragging.moved) {
        following = false;
        view = { ...view, x: view.x + dx, y: view.y + dy };
        dragging.x = event.clientX;
        dragging.y = event.clientY;
        draw();
      }
      return;
    }
    const [wx, wy] = world(event);
    const found = nodeAt(visibleGraph(), wx, wy, 4 / view.scale);
    if (found !== hovered) {
      hovered = found;
      canvas.style.cursor = found ? "pointer" : "grab";
      if (found) {
        const box = canvas.getBoundingClientRect();
        hover.textContent = found.kind === "folder" ? `${nameOf(found)} — ${t(found.open ? "info.foldFolder" : "info.openFolder")}` : nameOf(found);
        hover.style.left = `${event.clientX - box.left + 12}px`;
        hover.style.top = `${event.clientY - box.top + 12}px`;
      }
      hover.hidden = !found;
      draw();
    }
  });
  canvas.addEventListener("pointerup", (event) => {
    const was = dragging;
    dragging = null;
    if (was?.moved) return;
    const [wx, wy] = world(event);
    const hit = nodeAt(visibleGraph(), wx, wy, 4 / view.scale);
    if (hit?.kind === "folder") toggleFolder(hit);
    else select(hit);
  });
  canvas.addEventListener("pointerleave", () => {
    hovered = null;
    hover.hidden = true;
    draw();
  });
  canvas.addEventListener("dblclick", () => { following = false; fit(); draw(); });
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    const box = canvas.getBoundingClientRect();
    zoomBy(Math.exp(-event.deltaY * 0.0015), [event.clientX - box.left, event.clientY - box.top]);
  }, { passive: false });
  canvas.addEventListener("keydown", (event) => {
    const step = 60;
    if (event.key === "+" || event.key === "=") zoomBy(1.4);
    else if (event.key === "-" || event.key === "_") zoomBy(1 / 1.4);
    else if (event.key === "0") { following = false; fit(); draw(); }
    else if (event.key === "Escape") select(null);
    else if (event.key.startsWith("Arrow")) {
      following = false;
      view = { ...view, x: view.x + (event.key === "ArrowLeft" ? step : event.key === "ArrowRight" ? -step : 0),
        y: view.y + (event.key === "ArrowUp" ? step : event.key === "ArrowDown" ? -step : 0) };
      draw();
    } else return;
    event.preventDefault();
  });

  /* ------------------------------------------------------------------------------- finding */
  /*
   * The find box searched only what was drawn: a node's 110-character line, its detail, path and id.
   * "vibroseis" found nothing in the graph and one fact in the store; "Mississauga" none and two. The
   * store is searched too now, the way the Facts list searches it, and what it finds that is not
   * drawn is offered: fetched by id where the daemon can send facts that way, and reached by paging
   * on where it cannot.
   */
  let found: { query: string; ids: string[] } | null = null;
  let findTimer: ReturnType<typeof setTimeout> | null = null;
  let drawing = false;
  const drawThem = el("button", "secondary");
  drawThem.type = "button";
  drawThem.addEventListener("click", () => void drawMissing());

  const notDrawn = (): string[] => (found && found.query === search.value.trim() ? found.ids.filter((id) => !graph.byId.has(id)) : []);

  function sayMatches(): void {
    const query = search.value.trim();
    loadSaid = false;
    if (query === "") { say(""); return; }
    const hits = findings();
    const line = hits.length === 0 ? t("info.searchNoMatch", { query }) : t("info.searchMatches", { count: hits.length });
    const missing = notDrawn();
    drawThem.disabled = drawing;
    if (drawing) drawThem.textContent = t("info.drawingMatches");
    else drawThem.textContent = t("info.drawMatches", { count: missing.length });
    say(line, ...(drawing || (missing.length > 0 && options.graphPage) ? [drawThem] : []));
  }

  async function askStore(query: string): Promise<void> {
    if (!options.searchFacts) return;
    try {
      const answer = await options.searchFacts(query);
      // Dropped if the box moved on while this was in flight, so an old answer cannot land on a new query.
      if (destroyed || search.value.trim() !== query) return;
      found = { query, ids: answer.ids };
      sayMatches();
      refold();
      draw();
    } catch {
      // What is drawn has already been searched and said; the store's answer is an addition to it.
    }
  }

  async function drawMissing(): Promise<void> {
    const wanted = notDrawn();
    if (wanted.length === 0 || drawing) return;
    drawing = true;
    sayMatches();
    try {
      let byId = false;
      if (options.graphNodes) {
        try {
          /*
           * Asked again for what a page did not carry. A page holds at most a hundred nodes and each fact
           * brings its file, so sixty matches came back as fifty and the box asked for another press to
           * draw "8 matches in the store"; a page that brings none of them ends it.
           */
          let left = wanted.filter((id) => !graph.byId.has(id));
          for (let asks = 0; asks < FIND_PAGES && left.length > 0; asks += 1) {
            const page = await options.graphNodes(left);
            if (destroyed) return;
            graph = mergePage(graph, page, { paging: false });
            byId = true;
            const now = wanted.filter((id) => !graph.byId.has(id));
            if (now.length === left.length) break;
            left = now;
          }
        } catch {
          // No route by id, or no answer from it: the pages still reach them.
        }
        if (byId) {
          layout.update(visibleGraph(), 0.5);
          counts();
          kick();
        }
      }
      if (!byId) {
        for (let pages = 0; pages < FIND_PAGES && wanted.some((id) => !graph.byId.has(id)); pages += 1) {
          if (!(await nextPage())) break;
        }
      }
    } finally {
      drawing = false;
      if (!destroyed) sayMatches();
    }
    if (destroyed) return;
    {
      const still = wanted.filter((id) => !graph.byId.has(id)).length;
      if (still > 0) options.announce(t("info.matchesNotReached", { count: still }));
      /*
       * All of what was found, not the first of it. Picking the first lit only its neighbourhood, so the
       * box said "75 matches" over a graph that showed one (2026-09-30). The matches stay lit and in view
       * while the layout settles, until somebody takes the controls; Enter still goes to the best. A find
       * of one is that one, opened.
       */
      const hits = findings();
      if (hits.length === 1) { select(hits[0]!); centerOn(hits[0]!); }
      else if (hits.length > 1) {
        if (selected) select(null);
        following = "matches";
        fitMatches();
        kick();
        draw();
      } else draw();
    }
  }

  search.addEventListener("input", () => {
    const query = search.value.trim();
    /*
     * Typing is the newer choice. A node picked a moment earlier kept its neighbourhood lit over the
     * matches, so the box said "2 matches" over a graph that showed none of them; the selection gives
     * way, and picking a node after typing still wins, as it did.
     */
    if (query !== "" && selected) select(null);
    if (following === "matches") following = false;
    found = null;
    if (findTimer !== null) clearTimeout(findTimer);
    findTimer = null;
    sayMatches();
    refold();
    draw();
    if (query !== "" && options.searchFacts) findTimer = setTimeout(() => { findTimer = null; void askStore(query); }, 250);
  });
  // Enter goes to the best match, which is what a find box does: a file whose name was typed first.
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const first = findings()[0];
    if (first?.kind === "folder") toggleFolder(first);
    else if (first) { select(first); centerOn(first); }
  });

  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => draw()) : null;
  resize?.observe(stage);

  if (!options.graphPage) {
    say(t("info.noGraphRoute"));
    stage.hidden = true;
  } else if (!context) {
    // No canvas here (a test document, a locked-down webview). The other two views still work.
    say(t("info.noCanvas"));
    stage.hidden = true;
  }

  /* ------------------------------------------------------------------------------ switching */
  function show(next: InfoTab = tab): void {
    tab = next;
    try { storage?.setItem(TAB_KEY, tab); } catch { /* see above */ }
    for (const [name, button] of buttons) {
      const on = name === tab;
      button.setAttribute("aria-selected", String(on));
      button.tabIndex = on ? 0 : -1;
      panes[name].hidden = !on;
    }
    if (tab === "graph" && seen) {
      if (!loaded && !starting && options.graphPage && context) void start();
      else { draw(); kick(); }
    }
  }

  counts();
  show(tab);

  return {
    refresh(): void {
      for (const name of TABS) buttons.get(name)!.textContent = labels[name]();
      counts();
    },
    show,
    visible(now: boolean): void {
      seen = now;
      // People changed while the graph was out of sight: drawn again before anybody looks at it.
      if (now && peopleMoved()) void reload();
      if (now) show(tab);
      else if (frameRequest !== null && typeof cancelAnimationFrame === "function") { cancelAnimationFrame(frameRequest); frameRequest = null; }
    },
    connect(more: InfoConnections): void {
      Object.assign(options, more);
    },
    destroy(): void {
      destroyed = true;
      resize?.disconnect();
      if (findTimer !== null) clearTimeout(findTimer);
      if (frameRequest !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frameRequest);
    },
  };
}
