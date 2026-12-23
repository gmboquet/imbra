import type { WorkspaceGraphPage } from "@imbra/client-contracts";

/**
 * Everything the store knows, as a picture: facts, the files they were read from, and the evidence
 * they cite that the store does not hold.
 *
 * The daemon has paged over every live fact as a graph since the knowledge graph route was written,
 * and the only thing that ever read it drew a text list of the first two hundred rows. This is the
 * model behind the drawing in the Info view: pages merged as they arrive, and a layout that settles a
 * little on every frame, so a store of thousands of facts draws at once and keeps moving towards a
 * readable shape rather than freezing the window while it computes one.
 *
 * **The layout is seeded, never random.** Two people looking at the same store should be able to point
 * at the same place, and a reload should not rearrange what somebody had just found. Positions come
 * from a hash of the ids, and the forces are a fixed sequence of arithmetic on them.
 */

/**
 * What a node is, as a reader would say it.
 *
 * The daemon calls everything a fact cites and the store does not hold a `gap`. Two of those are not
 * missing at all, and drawing them as missing said the wrong thing about most of the store: a chat
 * turn a fact was remembered from (`mixle-agent://run/…`) can be opened, and the agent that recorded
 * a reading (`agent://runtime:indexer`, cited by every fact read from a file) is who did it, not a
 * source that went astray. Only what is left is a missing source.
 *
 * Only the indexer is a recorder. Every `agent://` id was, which hid the persona a fact from a chat
 * cites (`agent://persona:lead:mid`) behind the recorders' toggle, off by default, and left the fact
 * drawn with nothing beside it. It is what the daemon says it is: cited, and not held here.
 */
export type InfoNodeKind = "fact" | "file" | "chat" | "agent" | "missing" | "folder" | "person" | "other";

export interface InfoNode {
  id: string;
  kind: InfoNodeKind;
  /** The node's line: a fact's statement, cut; a file's name; a missing item's id. */
  label: string;
  /** What the daemon says a reader needs to judge it by: the basis, the path, why it is missing. */
  detail: string;
  /** The file a fact was read from, or the file itself. Null for a fact remembered from a chat. */
  path: string | null;
  modality: string;
  /** How it was read (`decoded`, `recognized`, `described`), when the daemon says. */
  basis: string | null;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Lines touching it, which sizes it: a file forty facts came from should look like it. */
  degree: number;
  /** A folder drawn as itself (`foldFolders`): whether its files are shown. */
  open?: boolean;
}

export interface InfoEdge {
  id: string;
  source: string;
  target: string;
  /** `derived_from` (fact to file), `evidenced_by` (fact to what it cites), `references`. */
  kind: string;
  predicate: string | null;
  /** The far end is not in the store. Drawn dashed, because it is a claim resting on nothing shown. */
  missing: boolean;
}

export interface InfoGraph {
  nodes: InfoNode[];
  edges: InfoEdge[];
  byId: Map<string, InfoNode>;
  counts: { facts: number; files: number; chats: number; agents: number; missing: number; people: number };
  complete: boolean;
  nextCursor: string | null;
  /** The store's revision the first page was drawn from; opaque, compared and never read. */
  revision: string | null;
  /** A later page came from another revision: the store moved while it was being drawn. */
  moved: boolean;
}

/** The agent that records every reading of a file: a hub, true and uninteresting, hidden by default. */
export const RECORDER = "agent://runtime:indexer";

export function kindOf(kind: string, id = ""): InfoNodeKind {
  if (kind === "knowledge") return "fact";
  if (kind === "artifact") return "file";
  // Somebody the workspace knows, drawn beside the facts that name them.
  if (kind === "person") return "person";
  if (kind !== "gap") return "other";
  if (id.startsWith("mixle-agent://run/")) return "chat";
  if (id === RECORDER) return "agent";
  return "missing";
}

/**
 * One node per chat, not per turn of it.
 *
 * A fact remembered from a chat cites the turn it came from (`mixle-agent://run/run-…#assistant_text:507`),
 * and two facts from the same answer cite different turns. Drawn as given, one conversation became a
 * scatter of unconnected dots; folded to its run, it is one node with the facts it produced around it.
 */
export function canonicalId(id: string): string {
  const run = /^mixle-agent:\/\/run\/(run-[A-Za-z0-9-]+)/.exec(id);
  return run ? `chat:${run[1]}` : id;
}

/** The run a chat node stands for. */
export function runOfNode(node: InfoNode): string | null {
  return node.kind === "chat" && node.id.startsWith("chat:") ? node.id.slice("chat:".length) : null;
}

/** Mulberry32 over an FNV hash: stable across machines, reloads and resizes. */
export function seeded(seed: string): () => number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let state = hash >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function emptyGraph(): InfoGraph {
  return {
    nodes: [], edges: [], byId: new Map(), counts: { facts: 0, files: 0, chats: 0, agents: 0, missing: 0, people: 0 },
    complete: false, nextCursor: null, revision: null, moved: false,
  };
}

/** Degrees and counts from scratch: an edge can arrive on a later page than either of its ends. */
function tally(nodes: readonly InfoNode[], edges: readonly InfoEdge[], byId: ReadonlyMap<string, InfoNode>): InfoGraph["counts"] {
  for (const node of nodes) node.degree = 0;
  for (const edge of edges) {
    const a = byId.get(edge.source);
    const b = byId.get(edge.target);
    if (a && b) { a.degree += 1; b.degree += 1; }
  }
  const counts = { facts: 0, files: 0, chats: 0, agents: 0, missing: 0, people: 0 };
  for (const node of nodes) {
    if (node.kind === "fact") counts.facts += 1;
    else if (node.kind === "file") counts.files += 1;
    else if (node.kind === "chat") counts.chats += 1;
    else if (node.kind === "agent") counts.agents += 1;
    else if (node.kind === "missing") counts.missing += 1;
    else if (node.kind === "person") counts.people += 1;
  }
  return counts;
}

/**
 * Add a page to what is already drawn.
 *
 * A node already placed keeps its place, so loading more never rearranges what somebody is looking
 * at; a new node starts beside a neighbour that is already placed, if it has one, and settles from
 * there. Returns a new graph object over the same node objects, which is what lets a running layout
 * carry on with the positions it had.
 *
 * `paging: false` is for a page that is not the next one — facts fetched by id for the find box —
 * which must not end the walk through the store or restart it.
 */
export function mergePage(graph: InfoGraph, page: WorkspaceGraphPage, options: { paging?: boolean } = {}): InfoGraph {
  const paging = options.paging !== false;
  const byId = new Map(graph.byId);
  const nodes = [...graph.nodes];
  const added: InfoNode[] = [];
  for (const raw of page.nodes) {
    const id = canonicalId(raw.id);
    if (byId.has(id)) continue;
    const random = seeded(id);
    const node: InfoNode = {
      id,
      kind: kindOf(raw.kind, raw.id),
      label: raw.label,
      detail: raw.detail,
      path: raw.locator?.path ?? null,
      modality: raw.modality,
      basis: raw.provenance?.fidelity ?? null,
      x: (random() - 0.5) * 600,
      y: (random() - 0.5) * 600,
      vx: 0,
      vy: 0,
      degree: 0,
    };
    // A file starts where its folder gathers, so folders begin apart rather than all at the middle.
    const folder = folderOf(node);
    if (folder !== null) {
      const [ax, ay] = folderAnchor(folder);
      node.x = ax + (random() - 0.5) * 240;
      node.y = ay + (random() - 0.5) * 240;
    }
    byId.set(node.id, node);
    nodes.push(node);
    added.push(node);
  }
  const seen = new Set(graph.edges.map((edge) => edge.id));
  const edges = [...graph.edges];
  for (const raw of page.edges) {
    if (seen.has(raw.id)) continue;
    seen.add(raw.id);
    const source = canonicalId(raw.source);
    const target = canonicalId(raw.target);
    // Missing means a reader cannot follow it. A chat turn can be followed, whatever the store holds.
    const far = byId.get(target);
    const followable = far?.kind === "chat" || far?.kind === "agent";
    edges.push({ id: raw.id, source, target, kind: raw.kind, predicate: raw.predicate, missing: raw.target_status !== "in_scope" && !followable });
  }
  const counts = tally(nodes, edges, byId);
  // Beside a neighbour that was already placed, so a new page grows out of the old one -- or beside the
  // file it was read from when that file came on this page, which starts where its folder gathers.
  const placed = new Set(graph.byId.keys());
  for (const node of added) if (folderOf(node) !== null) placed.add(node.id);
  for (const node of added) {
    if (folderOf(node) !== null) continue;
    const edge = edges.find((e) => (e.source === node.id && placed.has(e.target)) || (e.target === node.id && placed.has(e.source)));
    const anchor = edge ? byId.get(edge.source === node.id ? edge.target : edge.source) : undefined;
    if (anchor) {
      const random = seeded(`${node.id}@${anchor.id}`);
      node.x = anchor.x + (random() - 0.5) * 60;
      node.y = anchor.y + (random() - 0.5) * 60;
    }
  }
  return {
    nodes, edges, byId, counts,
    complete: paging ? page.complete : graph.complete,
    nextCursor: paging ? page.next_cursor : graph.nextCursor,
    revision: graph.revision ?? (paging ? page.revision : null),
    moved: graph.moved || (paging && graph.revision !== null && page.revision !== graph.revision),
  };
}

/**
 * The graph without one fact, once the store has retired it: its lines go, and so does anything
 * drawn only because it cited — a chat, a recorder, a missing source with nothing left pointing at it.
 * Everything else keeps its place.
 */
export function withoutNode(graph: InfoGraph, id: string): InfoGraph {
  if (!graph.byId.has(id)) return graph;
  const edges = graph.edges.filter((edge) => edge.source !== id && edge.target !== id);
  const linked = new Set(edges.flatMap((edge) => [edge.source, edge.target]));
  const nodes = graph.nodes.filter((node) => node.id !== id && (node.kind === "fact" || node.kind === "file" || linked.has(node.id)));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return { ...graph, nodes, edges, byId, counts: tally(nodes, edges, byId) };
}

/** Radius in world units: a file grows with the facts drawn from it, a fact barely at all. */
export function radiusOf(node: InfoNode): number {
  const grown = Math.sqrt(node.degree);
  if (node.kind === "folder") return Math.min(30, 12 + grown * 0.9);
  if (node.kind === "file") return Math.min(18, 7 + grown * 1.6);
  if (node.kind === "chat" || node.kind === "person") return Math.min(14, 6 + grown * 1.2);
  if (node.kind === "missing" || node.kind === "agent") return 5;
  return Math.min(9, 4 + grown * 0.8);
}

/** Whether a node answers a search: its line, what it rests on, and where it came from. */
export function matches(node: InfoNode, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return node.label.toLowerCase().includes(q) || node.detail.toLowerCase().includes(q) ||
    (node.path ?? "").toLowerCase().includes(q) || node.id.toLowerCase().includes(q);
}

/**
 * What the find box found, best first: a file whose name answers comes before the facts read from
 * it, then facts that say it, then anything that matched only on its path or id. Enter goes to the
 * first, so a file's name typed in finds the file.
 */
export function rankMatches(nodes: readonly InfoNode[], query: string): InfoNode[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [];
  const score = (node: InfoNode): number => {
    const label = node.label.toLowerCase();
    if (node.kind === "file") {
      const name = (node.path ?? node.label).split("/").pop()!.toLowerCase();
      if (name === q || label === q) return 0;
      if (name.includes(q) || label.includes(q)) return 1;
    }
    // A person found by their own name comes before the facts that name them, as a file does.
    if (node.kind === "person" && label === q) return 0;
    if (label.includes(q)) return node.kind === "fact" ? 2 : 3;
    return 4;
  };
  return nodes
    .filter((node) => matches(node, q))
    .map((node, at) => ({ node, at, score: score(node) }))
    .sort((a, b) => a.score - b.score || a.at - b.at)
    .map(({ node }) => node);
}

/** Recognize chat uploads and drops in local storage so cards can show their origin. */
export function addedInChat(path: string | null): boolean {
  return path !== null && /[\\/]\.(?:imbra-gateway|mixle-agent)[\\/]daemon[\\/](?:dropped|upload-groups)[\\/]/.test(path);
}

/** The group everything added in a chat is drawn in; see `folderOf`. */
export const IN_CHATS = "\u0000in chats";

/**
 * The folder a file is drawn with: its directory, and one group for everything added in a chat.
 *
 * A store of two thousand notes drew as a disc of two thousand dots. Each note is one file with one
 * fact, so nothing held anything together, and nothing could be read at the size it drew. Files now
 * gather by the folder they came from, and the folder is named over them. What was added in a chat
 * the daemon keeps under a folder of its own per file, which would be a group of one each; it is one
 * group instead.
 */
export function folderOf(node: Pick<InfoNode, "kind" | "path">): string | null {
  if (node.kind !== "file" || !isRealPath(node.path)) return null;
  if (addedInChat(node.path)) return IN_CHATS;
  const path = node.path!;
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : null;
}

/** More files than this in one folder, and the folder is drawn as itself until it is opened. */
export const FOLD_AT = 40;

/**
 * More files than this drawn in all, and a folder of more than `CROWDED_FOLD_AT` folds as well. A store of
 * 667 files in thirty folders of 4 to 51 drew as one cloud with the folders' names over each other's
 * files, only the two past forty folded (2026-09-30); folded, it is thirty named plates to open.
 */
export const CROWDED_FILES = 200;
export const CROWDED_FOLD_AT = 8;

export interface FoldOptions {
  /** Folders the reader opened. */
  opened: ReadonlySet<string>;
  /** What a search found: a folder holding any of it is shown open while the search stands. */
  sought?: (node: InfoNode) => boolean;
  /** Folder nodes already made, kept so each keeps its place and the layout's hold on it. */
  hubs: Map<string, InfoNode>;
  /** A folder node's name, from its folder and how many files it holds. */
  name: (folder: string, files: number) => string;
}

/**
 * The graph with each large folder drawn as one node until it is opened.
 *
 * Grouped by folder, a store of two thousand notes in one folder was still one disc of two thousand
 * dots: named, and no easier to find anything in. A folder of more than `FOLD_AT` files is now one
 * node, sized by what it holds, and its files and the facts read only from them are left out; opened,
 * its files gather round it on lines of their own. A search shows open every folder holding something
 * it found, so what was asked for is never folded away.
 */
export function foldFolders(base: InfoGraph, options: FoldOptions): InfoGraph {
  const byFolder = new Map<string, InfoNode[]>();
  for (const node of base.nodes) {
    const folder = folderOf(node);
    if (folder === null) continue;
    const files = byFolder.get(folder);
    if (files) files.push(node); else byFolder.set(folder, [node]);
  }
  const drawn = [...byFolder.values()].reduce((count, files) => count + files.length, 0);
  const foldAt = drawn > CROWDED_FILES ? CROWDED_FOLD_AT : FOLD_AT;
  const large = [...byFolder].filter(([, files]) => files.length > foldAt);
  if (large.length === 0) return base;
  // Which files each fact was read from, and the facts read from each file.
  const filesOf = new Map<string, string[]>();
  const factsOf = new Map<string, string[]>();
  for (const edge of base.edges) {
    if (edge.kind !== "derived_from") continue;
    (filesOf.get(edge.source) ?? filesOf.set(edge.source, []).get(edge.source)!).push(edge.target);
    (factsOf.get(edge.target) ?? factsOf.set(edge.target, []).get(edge.target)!).push(edge.source);
  }
  const hidden = new Set<string>();
  const hubs: InfoNode[] = [];
  const contains: InfoEdge[] = [];
  for (const [folder, files] of large) {
    const facts = [...new Set(files.flatMap((file) => factsOf.get(file.id) ?? []))]
      .map((id) => base.byId.get(id))
      .filter((node): node is InfoNode => node !== undefined);
    const open = options.opened.has(folder) || (options.sought !== undefined && [...files, ...facts].some(options.sought));
    let hub = options.hubs.get(folder);
    if (!hub) {
      hub = {
        id: `folder:${folder}`, kind: "folder", label: "", detail: folder, path: folder, modality: "folder", basis: null,
        x: files.reduce((sum, file) => sum + file.x, 0) / files.length,
        y: files.reduce((sum, file) => sum + file.y, 0) / files.length,
        vx: 0, vy: 0, degree: 0,
      };
      options.hubs.set(folder, hub);
    }
    hub.label = options.name(folder, files.length);
    hub.degree = files.length;
    hub.open = open;
    hubs.push(hub);
    if (open) {
      for (const file of files) contains.push({ id: `contains:${hub.id}>${file.id}`, source: hub.id, target: file.id, kind: "contains", predicate: null, missing: false });
      continue;
    }
    for (const file of files) hidden.add(file.id);
    for (const fact of facts) if ((filesOf.get(fact.id) ?? []).every((id) => hidden.has(id))) hidden.add(fact.id);
  }
  const nodes = [...base.nodes.filter((node) => !hidden.has(node.id)), ...hubs];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges = [...base.edges.filter((edge) => byId.has(edge.source) && byId.has(edge.target)), ...contains];
  return { ...base, nodes, edges, byId };
}

/** Where a folder's files first gather, from its name, so a reload puts them in the same place. */
function folderAnchor(folder: string): [number, number] {
  const random = seeded(`folder:${folder}`);
  return [(random() - 0.5) * 1400, (random() - 0.5) * 1400];
}

/** A path on a disk, rather than a place inside an upload group ("7f6e97b0…/porosity.csv"). */
export function isRealPath(path: string | null): boolean {
  return path !== null && (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\"));
}

/**
 * The path a file node's "Show in Files" follows.
 *
 * Its own, once the daemon sends a real one. Until then the node carries where the file sits in its
 * upload group, which nothing can open, and it borrows the whole path of a fact read from it — one
 * that ends in the same file name, so a neighbouring file's path is never taken.
 */
export function filePathFor(node: Pick<InfoNode, "path" | "label">, borrowed: readonly (string | null)[]): string | null {
  if (isRealPath(node.path)) return node.path;
  const name = (node.path ?? node.label).split("/").pop() ?? "";
  const found = borrowed.find((candidate): candidate is string =>
    candidate !== null && (name === "" || candidate === name || candidate.endsWith(`/${name}`) || candidate.endsWith(`\\${name}`)));
  return found ?? node.path;
}

/** The node drawn at a point, nearest first, allowing a few pixels of slack for a small target. */
export function nodeAt(graph: InfoGraph, x: number, y: number, slack: number): InfoNode | null {
  let best: InfoNode | null = null;
  let bestDistance = Infinity;
  for (const node of graph.nodes) {
    const distance = Math.hypot(node.x - x, node.y - y);
    if (distance <= radiusOf(node) + slack && distance < bestDistance) {
      best = node;
      bestDistance = distance;
    }
  }
  return best;
}

/** The nodes one line away, and the lines to them. */
export function neighbours(graph: InfoGraph, id: string): { node: InfoNode; edge: InfoEdge }[] {
  const out: { node: InfoNode; edge: InfoEdge }[] = [];
  for (const edge of graph.edges) {
    const other = edge.source === id ? edge.target : edge.target === id ? edge.source : null;
    const node = other === null ? undefined : graph.byId.get(other);
    if (node) out.push({ node, edge });
  }
  return out;
}

/** The box around every node, for fitting the view. */
export function boundsOf(graph: InfoGraph): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (graph.nodes.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const node of graph.nodes) {
    const r = radiusOf(node);
    minX = Math.min(minX, node.x - r); minY = Math.min(minY, node.y - r);
    maxX = Math.max(maxX, node.x + r); maxY = Math.max(maxY, node.y + r);
  }
  return { minX, minY, maxX, maxY };
}

/** One node as the view fits it: where it is, and how wide its name is when drawn beside it. */
export interface FitItem {
  x: number;
  y: number;
  /** Radius in world units, before the view's clamp is applied. */
  radius: number;
  /** Width of its name in screen pixels, drawn to its right; 0 for a node whose name is never drawn. */
  label: number;
  /** The scale above which its name is drawn: 0 for always, 0.45 for files and chats. */
  labelFrom: number;
}

/**
 * The view that shows every node and every name drawn beside one.
 *
 * Fitting the nodes alone put a file on the right edge with its name drawn off the canvas, cut at the
 * border after every Fit. Names are drawn at a fixed size whatever the zoom, so how much room they
 * need depends on the scale being chosen: the largest scale at which nodes and names both fit is
 * found by halving, and the picture is centred on what it spans, names included.
 */
export function fitView(
  items: readonly FitItem[],
  width: number,
  height: number,
  bounds: { pad: number; min: number; max: number },
): { scale: number; x: number; y: number } {
  if (items.length === 0) return { scale: 1, x: width / 2, y: height / 2 };
  const LABEL_HEIGHT = 13;
  const span = (scale: number): { minX: number; maxX: number; minY: number; maxY: number } => {
    const r = Math.min(1.6, Math.max(0.55, scale));
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const item of items) {
      const radius = item.radius * r;
      const named = item.label > 0 && scale > item.labelFrom;
      const sx = item.x * scale;
      const sy = item.y * scale;
      const half = named ? Math.max(radius, LABEL_HEIGHT / 2) : radius;
      minX = Math.min(minX, sx - radius);
      maxX = Math.max(maxX, named ? sx + radius + 6 + item.label : sx + radius);
      minY = Math.min(minY, sy - half);
      maxY = Math.max(maxY, sy + half);
    }
    return { minX, maxX, minY, maxY };
  };
  const room = { w: Math.max(width - bounds.pad * 2, 1), h: Math.max(height - bounds.pad * 2, 1) };
  const fits = (scale: number): boolean => {
    const box = span(scale);
    return box.maxX - box.minX <= room.w && box.maxY - box.minY <= room.h;
  };
  let scale = bounds.min;
  if (fits(bounds.max)) scale = bounds.max;
  else {
    let low = bounds.min;
    let high = bounds.max;
    for (let i = 0; i < 30; i += 1) {
      const mid = (low + high) / 2;
      if (fits(mid)) low = mid;
      else high = mid;
    }
    scale = low;
  }
  const box = span(scale);
  return {
    scale,
    x: bounds.pad + (room.w - (box.maxX - box.minX)) / 2 - box.minX,
    y: bounds.pad + (room.h - (box.maxY - box.minY)) / 2 - box.minY,
  };
}

/* --------------------------------------------------------------------------------------- the names */

/** A box on the screen: left, top, right, bottom. */
export type Box = readonly [number, number, number, number];

/** A place a name may be drawn: the point its text is anchored at, and which way from it the text runs. */
export interface LabelSpot {
  x: number;
  y: number;
  align: "left" | "right" | "center";
}

/** One name to place, with where it may go. */
export interface LabelRequest {
  /** Where it may go, best first. */
  spots: readonly LabelSpot[];
  /** The text's measured width. */
  width: number;
  /** The height of its box: 13 for an eleven-pixel line. */
  height?: number;
  /** Room kept either side of the text. */
  pad?: number;
  /**
   * What it may be drawn over where nowhere is free, at the spot where it covers least: facts' dots for
   * any name, any node for a folder's name on the plate that hides what is under it, and anything at
   * all for the name of what is picked or hovered.
   */
  over?: "dots" | "nodes" | "anything";
  /** The node it names, by its place in the placer's `nodes`; a name never counts as covering its own node. */
  node?: number;
}

export interface PlacedLabel extends LabelSpot {
  box: Box;
}

/** A node as a name must keep off it: its box on the screen, and whether it is a fact's dot. */
export interface LabelObstacle {
  box: Box;
  /** A dot small enough that a name written over it, with its halo, is still read. */
  small?: boolean;
}

/**
 * Where a node's name may go, best first: beside it, above or below it, then off one of its corners.
 *
 * The corners are for a folder's small cluster. Files thirty pixels apart left most names nowhere to
 * go on the four sides without covering a neighbour, and a name just above or below the node's
 * right-hand edge usually fits: over six settled drawings of one store at 1024 by 680, the four sides
 * left two of ninety names unnamed and fifteen over a fact's dot, the eight places none and two.
 */
export function spotsAround(x: number, y: number, r: number, height = 13): LabelSpot[] {
  const up = y - r - height / 2;
  const down = y + r + height / 2;
  return [
    { x: x + r + 4, y, align: "left" },
    { x: x - r - 4, y, align: "right" },
    { x, y: up - 2, align: "center" },
    { x, y: down + 2, align: "center" },
    { x: x + r + 2, y: up + 2, align: "left" },
    { x: x + r + 2, y: down - 2, align: "left" },
    { x: x - r - 2, y: up + 2, align: "right" },
    { x: x - r - 2, y: down - 2, align: "right" },
  ];
}

/**
 * Names placed so that each one drawn can be read.
 *
 * Found on 2026-09-29: names only kept clear of other names, never of the nodes around them, so in a
 * folder's small cluster "w43-w44.csv" was written across the square of w42.md, "q35.md" across q33.md
 * and "q36.md" across q34.md -- nine of the eighteen names on the screen crossed another node. A name
 * now takes the first of its spots that covers no name placed before it and no node but its own.
 *
 * Failing that, the spot covering least of the facts' dots. A file forty facts came from sits in a
 * ring of their dots, and a name longer than the ring is wide crosses it whichever way it goes; kept
 * clear of every dot, the store drawn whole at 1024 by 680 lost eight of its twenty-five names. A dot
 * under a haloed name leaves it readable, where another name or a file's square does not, so a name
 * that could only be drawn over one of those is left for the reader to hover or zoom into.
 *
 * Asked in order of how much each name matters, so what is picked, hovered or found goes first and
 * wins the room. Where nowhere is free, a name is drawn where it covers least -- never off the canvas
 * if it can help it, then over as little of any other name, then of any file, then of any dot -- if
 * its request allows what that spot covers (`LabelRequest.over`). Only the picked and hovered names are
 * drawn whatever they cover: drawn that way, a search that found a small cluster's files and their
 * facts wrote two found names over each other, so a found name, once placed first, gives way like any.
 */
export function labelPlacer(area: { width: number; height: number; nodes: readonly LabelObstacle[] }): (request: LabelRequest) => PlacedLabel | null {
  // Nodes are looked up by the cells of a grid, since a frame asks about thousands of them.
  const CELL = 64;
  const cols = Math.max(1, Math.ceil(area.width / CELL));
  const rows = Math.max(1, Math.ceil(area.height / CELL));
  const cells: number[][] = Array.from({ length: cols * rows }, () => []);
  const cellsOf = (box: Box): [number, number, number, number] | null =>
    box[2] <= 0 || box[3] <= 0 || box[0] >= area.width || box[1] >= area.height ? null
      : [Math.max(0, Math.floor(box[0] / CELL)), Math.max(0, Math.floor(box[1] / CELL)),
        Math.min(cols - 1, Math.floor(box[2] / CELL)), Math.min(rows - 1, Math.floor(box[3] / CELL))];
  area.nodes.forEach(({ box }, index) => {
    const span = cellsOf(box);
    if (span === null) return;
    for (let cy = span[1]; cy <= span[3]; cy += 1) for (let cx = span[0]; cx <= span[2]; cx += 1) cells[cy * cols + cx]!.push(index);
  });
  const overlap = (a: Box, b: Box): number =>
    Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const placed: Box[] = [];
  /** How much of the nodes a box covers: the larger ones, then the dots. */
  const onNodes = (box: Box, own: number | undefined): [number, number] => {
    const covered: [number, number] = [0, 0];
    const span = cellsOf(box);
    if (span === null) return covered;
    const counted = new Set<number>();
    for (let cy = span[1]; cy <= span[3]; cy += 1) {
      for (let cx = span[0]; cx <= span[2]; cx += 1) {
        for (const index of cells[cy * cols + cx]!) {
          if (index === own || counted.has(index)) continue;
          counted.add(index);
          const node = area.nodes[index]!;
          covered[node.small ? 1 : 0] += overlap(box, node.box);
        }
      }
    }
    return covered;
  };
  const whole = (box: Box): number => (box[2] - box[0]) * (box[3] - box[1]);
  const outside = (box: Box): number => whole(box) - overlap(box, [0, 0, area.width, area.height]);
  /** Off the canvas, over names, over larger nodes, over dots: each worse than everything after it. */
  const less = (a: readonly number[], b: readonly number[]): boolean => {
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i]! < b[i]!;
    return false;
  };
  return (request) => {
    const height = request.height ?? 13;
    const pad = request.pad ?? 2;
    let best: { spot: LabelSpot; box: Box; cost: number[] } | null = null;
    for (const spot of request.spots) {
      const x0 = spot.align === "left" ? spot.x : spot.align === "right" ? spot.x - request.width : spot.x - request.width / 2;
      const box: Box = [x0 - pad, spot.y - height / 2, x0 + request.width + pad, spot.y + height / 2];
      const cost = [outside(box), placed.reduce((sum, other) => sum + overlap(box, other), 0), ...onNodes(box, request.node)];
      if (cost.every((part) => part === 0)) {
        placed.push(box);
        return { ...spot, box };
      }
      if (best === null || less(cost, best.cost)) best = { spot, box, cost };
    }
    if (best === null) return null;
    const [off, names, large] = best.cost;
    const over = request.over ?? "dots";
    if (over !== "anything" && (off! > 0 || names! > 0 || (over === "dots" && large! > 0))) return null;
    placed.push(best.box);
    return { ...best.spot, box: best.box };
  };
}

/* -------------------------------------------------------------------------------------- the layout */

interface Cell {
  x0: number; y0: number; size: number;
  mass: number; cx: number; cy: number;
  node: InfoNode | null;
  children: Cell[] | null;
}

function cell(x0: number, y0: number, size: number): Cell {
  return { x0, y0, size, mass: 0, cx: 0, cy: 0, node: null, children: null };
}

function insert(into: Cell, node: InfoNode, depth = 0): void {
  if (into.mass === 0 && into.children === null) {
    into.node = node; into.mass = 1; into.cx = node.x; into.cy = node.y;
    return;
  }
  if (into.children === null) {
    // Two nodes on the same spot cannot be split by subdividing; past a depth they share the cell.
    if (depth > 24) {
      into.cx = (into.cx * into.mass + node.x) / (into.mass + 1);
      into.cy = (into.cy * into.mass + node.y) / (into.mass + 1);
      into.mass += 1;
      return;
    }
    const half = into.size / 2;
    into.children = [cell(into.x0, into.y0, half), cell(into.x0 + half, into.y0, half), cell(into.x0, into.y0 + half, half), cell(into.x0 + half, into.y0 + half, half)];
    const moved = into.node;
    into.node = null;
    if (moved) place(into, moved, depth);
  }
  into.cx = (into.cx * into.mass + node.x) / (into.mass + 1);
  into.cy = (into.cy * into.mass + node.y) / (into.mass + 1);
  into.mass += 1;
  place(into, node, depth);
}

function place(parent: Cell, node: InfoNode, depth: number): void {
  const half = parent.size / 2;
  const index = (node.x >= parent.x0 + half ? 1 : 0) + (node.y >= parent.y0 + half ? 2 : 0);
  insert(parent.children![index]!, node, depth + 1);
}

const REPULSION = 900;
const THETA2 = 0.81;

function repel(node: InfoNode, at: Cell, strength: number): void {
  if (at.mass === 0 || at.node === node) return;
  const dx = node.x - at.cx;
  const dy = node.y - at.cy;
  let d2 = dx * dx + dy * dy;
  if (at.children === null || (at.size * at.size) / (d2 || 1) < THETA2) {
    if (d2 < 1) d2 = 1;
    const push = (REPULSION * at.mass * strength) / d2;
    const d = Math.sqrt(d2);
    node.vx += (dx / d) * push;
    node.vy += (dy / d) * push;
    return;
  }
  for (const child of at.children) repel(node, child, strength);
}

/**
 * Forces that settle a step at a time.
 *
 * Repulsion by a Barnes–Hut quadtree, so each step is n log n rather than n², springs along the lines,
 * and a weak pull to the middle so a disconnected fact does not drift away. `alpha` cools towards zero
 * and the host stops asking for steps once it has; adding a page warms it again.
 */
export class InfoLayout {
  alpha = 1;

  constructor(private graph: InfoGraph) {}

  /** Swap in a graph with more nodes, keeping every position, and let it settle again. */
  update(graph: InfoGraph, warmth = 0.6): void {
    this.graph = graph;
    this.alpha = Math.max(this.alpha, warmth);
  }

  get settled(): boolean {
    return this.alpha < 0.02;
  }

  step(): void {
    const { nodes, edges, byId } = this.graph;
    if (nodes.length === 0) { this.alpha = 0; return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const node of nodes) {
      minX = Math.min(minX, node.x); minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x); maxY = Math.max(maxY, node.y);
    }
    const size = Math.max(maxX - minX, maxY - minY, 1) + 2;
    const root = cell(minX - 1, minY - 1, size);
    for (const node of nodes) insert(root, node);
    for (const node of nodes) repel(node, root, this.alpha);
    for (const edge of edges) {
      const a = byId.get(edge.source);
      const b = byId.get(edge.target);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      // A fact sits close to the file it was read from; what it cites can be further off.
      const rest = edge.kind === "derived_from" ? 46 : 80;
      const pull = (d - rest) * 0.06 * this.alpha;
      a.vx += (dx / d) * pull; a.vy += (dy / d) * pull;
      b.vx -= (dx / d) * pull; b.vy -= (dy / d) * pull;
    }
    // Files gather by folder (`folderOf`): each is drawn a little towards the middle of its folder's files.
    const folders = new Map<string, { x: number; y: number; n: number }>();
    const folderOfNode = new Map<InfoNode, string>();
    for (const node of nodes) {
      const folder = folderOf(node);
      if (folder === null) continue;
      folderOfNode.set(node, folder);
      const at = folders.get(folder) ?? { x: 0, y: 0, n: 0 };
      at.x += node.x; at.y += node.y; at.n += 1;
      folders.set(folder, at);
    }
    for (const [node, folder] of folderOfNode) {
      const at = folders.get(folder)!;
      if (at.n < 2) continue;
      node.vx += (at.x / at.n - node.x) * 0.02 * this.alpha;
      node.vy += (at.y / at.n - node.y) * 0.02 * this.alpha;
    }
    for (const node of nodes) {
      node.vx -= node.x * 0.004 * this.alpha;
      node.vy -= node.y * 0.004 * this.alpha;
      node.vx *= 0.6;
      node.vy *= 0.6;
      // Bounded per step, so one violent push on a crowded first frame cannot fling a node away.
      const speed = Math.hypot(node.vx, node.vy);
      const cap = 40;
      if (speed > cap) { node.vx = (node.vx / speed) * cap; node.vy = (node.vy / speed) * cap; }
      node.x += node.vx;
      node.y += node.vy;
    }
    this.alpha *= 0.985;
  }
}
