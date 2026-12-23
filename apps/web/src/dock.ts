import { t } from "./i18n.js";
/**
 * Where the panels are, as a shape rather than a list.
 *
 * A binary tree: leaves are *tabsets* (one or more panels, tabbed), branches are splits with an
 * orientation and a ratio. Nothing else makes "snap in place" well defined. A flat list of rectangles
 * has no answer to "put this one to the left of that one" that survives the next resize, and a fixed
 * grid — which is what this application had, twelve columns with every panel spanning six — has no
 * answer at all: it can only stack.
 *
 * Everything in this file is pure. It takes a tree and returns a new one, so the drag handler in
 * `dock-view.ts` has nothing to reason about beyond which tabset the cursor is over, and so all of it
 * can be tested without a browser. That division is deliberate: layout bugs are the ones a green test
 * suite is worst at catching, and the half that can be tested should be.
 */

/** A panel type, resolved against whatever the workspace has registered. Not a closed enum here. */
export type PanelType = string;

export interface PanelInstance {
  instanceID: string;
  type: PanelType;
  /** What this instance is showing: which trace, which grid, which tab. Opaque to the dock. */
  params: Record<string, unknown>;
}

export interface DockSplit {
  kind: "split";
  /**
   * An id on the branch as well as the leaf.
   *
   * The specification's tree has ids on neither, which is enough to describe a layout and not enough
   * to interact with one: a divider drag has to name the split it is adjusting, and a drop has to name
   * the tabset it landed on. Addressing them by path — "a.b.a" — works right up until the drag
   * rebalances the tree underneath the pointer.
   */
  splitID: string;
  orientation: "row" | "column";
  /** Fraction of the axis given to `a`, between `MIN_RATIO` and `1 - MIN_RATIO`. */
  ratio: number;
  a: DockNode;
  b: DockNode;
}

export interface DockTabset {
  kind: "tabset";
  tabsetID: string;
  panels: PanelInstance[];
  activeIndex: number;
}

export type DockNode = DockSplit | DockTabset;

/** Where a drop landed on a tabset: an edge splits it, the centre adds a tab. */
export type DropZone = "left" | "right" | "top" | "bottom" | "center";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The outer fraction of each edge that counts as an edge drop rather than a centre drop. */
export const EDGE_FRACTION = 0.28;

/** No pane may be dragged below this, in pixels. */
export const MIN_PANE_PX = 120;

/** The ratio floor a divider is clamped to when the container's size is not known. */
const MIN_RATIO = 0.05;

let counter = 0;

/** Ids that are unique within a page and stable inside a serialised layout. */
export function dockID(prefix: string): string {
  counter += 1;
  return `${prefix}-${counter.toString(36)}`;
}

/**
 * Move the counter past ids that came from somewhere else.
 *
 * `counter` starts at 0 on every page load and a stored layout brings its ids back unchanged, so the
 * first panel added after a reload was handed `p-1` — an id a restored panel already had. The dock
 * mounts by id and returns the record it already holds, so the new tab rendered the *other* panel's
 * body under its own label: a tab reading "Made again" showing the well panel's "This run indexed no
 * logs", and the reproducibility panel nowhere at all. Found by adding a panel, reloading, and adding
 * another, which is ordinary use.
 *
 * The comment above was half right: ids are stable inside a serialised layout, and were not unique
 * within a page once one had been read back. Nothing reconciled the two.
 */
export function reserveIDs(tree: DockNode): void {
  for (const id of idsIn(tree)) reserve(id);
}

function reserve(id: string): void {
  const tail = id.slice(id.lastIndexOf("-") + 1);
  const value = Number.parseInt(tail, 36);
  /*
   * Only a tail a counter could have produced. `p-zzzzzzzzzzzzzzzz` parses past 2^53, and a counter
   * moved there stops counting — adding one to it gives it back — so every panel added afterwards got
   * the same id. No layout holds four billion panels; a tail beyond that is not one of these ids, and a
   * counter starting from zero will never reach it to collide.
   */
  if (Number.isSafeInteger(value) && value < 2 ** 32 && value > counter) counter = value;
}

/**
 * Every id a stored layout carries, reserved from the raw JSON before any node is read.
 *
 * `reserveIDs` ran on the finished tree, and reading the tree is where a record missing its id is
 * given one — so the id was minted from a counter that had not yet seen the stored ones. A layout
 * whose Evidence record had no `instanceID` gave it `p-1` beside a map already holding `p-1`, and the
 * Evidence tab rendered the map's body. The sibling of the reload collision `reserveIDs` was written
 * for, missed by it because it reserved one step too late.
 */
function reserveRawIDs(raw: unknown): void {
  if (Array.isArray(raw)) {
    for (const item of raw) reserveRawIDs(item);
    return;
  }
  if (typeof raw !== "object" || raw === null) return;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if ((key === "instanceID" || key === "tabsetID" || key === "splitID") && typeof value === "string") {
      reserve(value);
    } else if (typeof value === "object") {
      reserveRawIDs(value);
    }
  }
}

function idsIn(node: DockNode): string[] {
  if (node.kind === "tabset") return [node.tabsetID, ...node.panels.map((item) => item.instanceID)];
  return [node.splitID, ...idsIn(node.a), ...idsIn(node.b)];
}

export const tabset = (panels: PanelInstance[], activeIndex = 0): DockTabset => ({
  kind: "tabset",
  tabsetID: dockID("ts"),
  panels,
  activeIndex: Math.max(0, Math.min(activeIndex, panels.length - 1)),
});

export const split = (
  orientation: "row" | "column",
  a: DockNode,
  b: DockNode,
  ratio = 0.5,
): DockSplit => ({ kind: "split", splitID: dockID("sp"), orientation, ratio, a, b });

export const panel = (type: PanelType, params: Record<string, unknown> = {}): PanelInstance => ({
  instanceID: dockID("p"),
  type,
  params,
});

/* --------------------------------------------------------------------------------- reading it */

/** Every tabset, left to right and top to bottom, which is the order the keyboard numbers them in. */
export function tabsets(node: DockNode): DockTabset[] {
  if (node.kind === "tabset") return [node];
  return [...tabsets(node.a), ...tabsets(node.b)];
}

export function splits(node: DockNode): DockSplit[] {
  if (node.kind === "tabset") return [];
  return [node, ...splits(node.a), ...splits(node.b)];
}

/** Every panel in reading order, which is the order `⌘1..9` addresses them in. */
export function panels(node: DockNode): PanelInstance[] {
  return tabsets(node).flatMap((leaf) => leaf.panels);
}

export function findPanel(
  node: DockNode,
  instanceID: string,
): { panel: PanelInstance; tabsetID: string; index: number } | null {
  for (const leaf of tabsets(node)) {
    const index = leaf.panels.findIndex((item) => item.instanceID === instanceID);
    if (index >= 0) return { panel: leaf.panels[index]!, tabsetID: leaf.tabsetID, index };
  }
  return null;
}

/* ------------------------------------------------------------------------------- changing it */

const mapNode = (node: DockNode, change: (leaf: DockTabset) => DockNode): DockNode =>
  node.kind === "tabset"
    ? change(node)
    : { ...node, a: mapNode(node.a, change), b: mapNode(node.b, change) };

/**
 * Drop `moving` onto `targetTabsetID` at `zone`.
 *
 * An edge drop splits the target in half with the dropped panel on that side; a centre drop adds it as
 * a tab and makes it active. The panel is removed from wherever it was first, so dragging a panel onto
 * its own tabset's centre is a no-op rather than a duplication.
 */
export function dropPanel(
  tree: DockNode,
  moving: PanelInstance,
  targetTabsetID: string,
  zone: DropZone,
): DockNode {
  /*
   * A panel dropped where it already is stays where it is.
   *
   * A lone panel dragged a few pixels within its own strip was removed — collapsing its tabset out of the
   * tree — and then, finding its target gone, added to the first tabset elsewhere: its pane vanished and
   * it reappeared as the fourth tab somewhere else. Dropped in the centre of its own tabset it is already
   * there; alone in its tabset, splitting that tabset only moves it next to nothing.
   */
  const home = findPanel(tree, moving.instanceID);
  if (home !== null && home.tabsetID === targetTabsetID) {
    const leaf = tabsets(tree).find((item) => item.tabsetID === targetTabsetID);
    if (zone === "center" || (leaf !== undefined && leaf.panels.length === 1)) return tree;
  }
  const without = removePanel(tree, moving.instanceID) ?? tabset([]);
  // The target may have been the only panel in its tabset, in which case removing it collapsed the
  // tabset out of the tree. Landing back on the root is the sane reading of "put it back".
  const survives = tabsets(without).some((leaf) => leaf.tabsetID === targetTabsetID);
  if (!survives) return addTo(without, moving);
  return mapNode(without, (leaf) => {
    if (leaf.tabsetID !== targetTabsetID) return leaf;
    if (zone === "center") {
      return { ...leaf, panels: [...leaf.panels, moving], activeIndex: leaf.panels.length };
    }
    const dropped = tabset([moving]);
    const orientation = zone === "left" || zone === "right" ? "row" : "column";
    return zone === "left" || zone === "top"
      ? split(orientation, dropped, leaf)
      : split(orientation, leaf, dropped);
  });
}

/** Drop on the workspace's own edge: split the root, so the panel takes a full side of the screen. */
export function dropOnRoot(tree: DockNode, moving: PanelInstance, zone: DropZone): DockNode {
  const without = removePanel(tree, moving.instanceID) ?? tabset([]);
  if (zone === "center") return addTo(without, moving);
  const dropped = tabset([moving]);
  const orientation = zone === "left" || zone === "right" ? "row" : "column";
  return zone === "left" || zone === "top"
    ? split(orientation, dropped, without)
    : split(orientation, without, dropped);
}

/** Add to the first tabset, or make one. Used when there is no meaningful target. */
function addTo(tree: DockNode, moving: PanelInstance): DockNode {
  const first = tabsets(tree)[0];
  if (!first) return tabset([moving]);
  return mapNode(tree, (leaf) =>
    leaf.tabsetID === first.tabsetID
      ? { ...leaf, panels: [...leaf.panels, moving], activeIndex: leaf.panels.length }
      : leaf,
  );
}

/**
 * Take a panel out, collapsing any tabset and split it emptied.
 *
 * Returns `null` when the tree held nothing else, which the callers turn into an empty workspace
 * rather than a crash. A dock with no panels is a legitimate state — it is what "close the last one"
 * means — and it still has to be a drop target.
 */
export function removePanel(tree: DockNode, instanceID: string): DockNode | null {
  if (tree.kind === "tabset") {
    const kept = tree.panels.filter((item) => item.instanceID !== instanceID);
    if (kept.length === 0) return null;
    const removedIndex = tree.panels.findIndex((item) => item.instanceID === instanceID);
    const active =
      removedIndex < 0
        ? tree.activeIndex
        : Math.max(0, Math.min(tree.activeIndex > removedIndex ? tree.activeIndex - 1 : tree.activeIndex, kept.length - 1));
    return { ...tree, panels: kept, activeIndex: active };
  }
  const a = removePanel(tree.a, instanceID);
  const b = removePanel(tree.b, instanceID);
  if (a === null && b === null) return null;
  if (a === null) return b;
  if (b === null) return a;
  return { ...tree, a, b };
}

/** Close a panel, keeping an empty workspace rather than an absent one. */
export function closePanel(tree: DockNode, instanceID: string): DockNode {
  return removePanel(tree, instanceID) ?? tabset([]);
}

/** Add a panel beside the focused one — what `⌘\` does. */
export function splitTabset(
  tree: DockNode,
  targetTabsetID: string,
  orientation: "row" | "column",
  added: PanelInstance,
): DockNode {
  return mapNode(tree, (leaf) =>
    leaf.tabsetID === targetTabsetID ? split(orientation, leaf, tabset([added])) : leaf,
  );
}

export function activateTab(tree: DockNode, targetTabsetID: string, index: number): DockNode {
  return mapNode(tree, (leaf) =>
    leaf.tabsetID === targetTabsetID
      ? { ...leaf, activeIndex: Math.max(0, Math.min(index, leaf.panels.length - 1)) }
      : leaf,
  );
}

/** Make the tabset holding this panel show it. Used when a link brings a background panel forward. */
export function revealPanel(tree: DockNode, instanceID: string): DockNode {
  const found = findPanel(tree, instanceID);
  if (!found) return tree;
  return activateTab(tree, found.tabsetID, found.index);
}

export function setRatio(tree: DockNode, splitID: string, ratio: number): DockNode {
  if (tree.kind === "tabset") return tree;
  const next: DockSplit = { ...tree, a: setRatio(tree.a, splitID, ratio) as DockNode, b: setRatio(tree.b, splitID, ratio) as DockNode };
  return tree.splitID === splitID ? { ...next, ratio: clampRatio(ratio) } : next;
}

/**
 * Keep both sides of a divider usable.
 *
 * Given the pixel size of the container, neither side may go below `MIN_PANE_PX`; without one, the
 * clamp falls back to a fraction. A container too small to hold two minimum panes gets 0.5, because
 * the alternative — a clamp whose lower bound exceeds its upper — silently inverts and pins the
 * divider to whichever end the arithmetic happened to favour.
 */
export function clampRatio(ratio: number, containerPx?: number): number {
  const safe = Number.isFinite(ratio) ? ratio : 0.5;
  if (containerPx !== undefined && containerPx > 0) {
    const floor = MIN_PANE_PX / containerPx;
    if (floor * 2 >= 1) return 0.5;
    return Math.max(floor, Math.min(1 - floor, safe));
  }
  return Math.max(MIN_RATIO, Math.min(1 - MIN_RATIO, safe));
}

/* -------------------------------------------------------------------------------- where a drop lands */

/**
 * Which zone a point is in, over a rectangle.
 *
 * The four edge bands are the outer 28% of each edge; the middle is a centre drop. A point in a corner
 * belongs to whichever edge it is proportionally deeper into, so the corners do not become dead zones
 * or belong arbitrarily to whichever axis was tested first.
 */
export function zoneOf(rect: Rect, x: number, y: number, edge = EDGE_FRACTION): DropZone {
  const left = (x - rect.x) / Math.max(1, rect.width);
  const top = (y - rect.y) / Math.max(1, rect.height);
  const depth = { left, right: 1 - left, top, bottom: 1 - top };
  const nearest = (Object.keys(depth) as Array<keyof typeof depth>).reduce((best, side) =>
    depth[side] < depth[best] ? side : best,
  );
  return depth[nearest] < edge ? nearest : "center";
}

/* ------------------------------------------------------------------------------------ persistence */

interface StoredLayout {
  version: 1;
  tree: DockNode;
}

export function serialiseLayout(tree: DockNode): string {
  return JSON.stringify({ version: 1, tree } satisfies StoredLayout);
}

/**
 * Read a stored layout back, dropping panels whose type no longer exists.
 *
 * A layout is written by one version of the application and read by the next, and a panel type can be
 * renamed or withdrawn between them. Refusing the whole layout would throw away an arrangement someone
 * built because one panel in it moved on; keeping the unknown panel would render a permanent empty
 * frame nobody can identify or fix. So the unknown panel goes and the rest of the arrangement stays,
 * which is the outcome that loses the least.
 *
 * Anything structurally wrong — not an object, wrong version, no tabsets left — returns `null`, and the
 * caller falls back to a preset. Storage is not a trusted input.
 */
export function deserialiseLayout(raw: string | null, knownTypes: ReadonlySet<PanelType>): DockNode | null {
  if (raw === null || raw === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const stored = parsed as Partial<StoredLayout>;
  if (stored.version !== 1 || stored.tree === undefined) return null;
  // Before reading, because reading is where a missing id is minted.
  reserveRawIDs(stored.tree);
  const tree = readNode(stored.tree, knownTypes, new Set());
  if (tree === null) return null;
  if (panels(tree).length === 0) return null;
  // And after, so an id minted while reading is reserved too before anything is added beside it.
  reserveIDs(tree);
  return tree;
}

/**
 * An id this layout has not already used, keeping the stored one when it is free.
 *
 * Reserving ids stopped new panels colliding with stored ones; it did nothing about stored ones
 * colliding with each other, and the defect it was written for had already saved such layouts. Two
 * panels stored as `p-1` kept their collision for good: pressing the well tab showed the
 * reproducibility body. The first keeps its id, because that is the one anything else refers to.
 */
function unused(raw: unknown, prefix: string, seen: Set<string>): string {
  const id = typeof raw === "string" && raw !== "" && !seen.has(raw) ? raw : dockID(prefix);
  seen.add(id);
  return id;
}

function readNode(raw: unknown, knownTypes: ReadonlySet<PanelType>, seen: Set<string>): DockNode | null {
  if (typeof raw !== "object" || raw === null) return null;
  const node = raw as Record<string, unknown>;
  if (node["kind"] === "split") {
    const a = readNode(node["a"], knownTypes, seen);
    const b = readNode(node["b"], knownTypes, seen);
    if (a === null && b === null) return null;
    if (a === null) return b;
    if (b === null) return a;
    return {
      kind: "split",
      splitID: unused(node["splitID"], "sp", seen),
      orientation: node["orientation"] === "column" ? "column" : "row",
      ratio: clampRatio(typeof node["ratio"] === "number" ? node["ratio"] : 0.5),
      a,
      b,
    };
  }
  if (node["kind"] !== "tabset") return null;
  const rawPanels = Array.isArray(node["panels"]) ? node["panels"] : [];
  const kept: PanelInstance[] = [];
  for (const item of rawPanels) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const type = record["type"];
    if (typeof type !== "string" || !knownTypes.has(type)) continue;
    kept.push({
      instanceID: unused(record["instanceID"], "p", seen),
      type,
      params:
        typeof record["params"] === "object" && record["params"] !== null && !Array.isArray(record["params"])
          ? (record["params"] as Record<string, unknown>)
          : {},
    });
  }
  if (kept.length === 0) return null;
  const activeIndex = typeof node["activeIndex"] === "number" ? node["activeIndex"] : 0;
  return {
    kind: "tabset",
    tabsetID: unused(node["tabsetID"], "ts", seen),
    panels: kept,
    activeIndex: Math.max(0, Math.min(activeIndex, kept.length - 1)),
  };
}

/* ---------------------------------------------------------------------------------------- presets */

/**
 * Arrangements to start from, named for what somebody is doing rather than for what is in them.
 *
 * A workspace whose first screen is empty and whose only instruction is "drag something in" is a
 * workspace nobody arranges. These are the readings of a run the design was drawn around: following
 * the work, checking the work, checking the science, looking at the data, and reading a georeferenced
 * result against the arithmetic behind it.
 *
 * Progress is in none of them, because it is in all of them: it pins under the workspace title bar
 * rather than being a tab a reader has to choose.
 */
export const PRESETS: ReadonlyArray<{ id: string; readonly name: string; describe: string; build(): DockNode }> = [
  {
    id: "investigate",
    get name() { return t("preset.investigate"); },
    describe: "The chain, the data it touched, and what the model made of it.",
    build: () =>
      split(
        "row",
        tabset([panel("chain")]),
        split(
          "row",
          tabset([panel("data", { view: "waveform" }), panel("data", { view: "raster" })]),
          // The arithmetic beside the answer it produced, which is the pairing the whole panel is for.
          tabset([panel("reasoning"), panel("computation")]),
          0.55,
        ),
        0.34,
      ),
  },
  {
    id: "audit",
    get name() { return t("preset.audit"); },
    describe: "The answer beside the claims and the calls behind them.",
    build: () =>
      split(
        "row",
        tabset([panel("reasoning", { tab: "answer" })]),
        split(
          "column",
          tabset([panel("reasoning", { tab: "audit" })]),
          // Auditing an answer means asking where its numbers came from, which is what these three do.
          tabset([panel("calls"), panel("computation"), panel("evidence")]),
          0.45,
        ),
        0.5,
      ),
  },
  {
    id: "project",
    get name() { return t("preset.project"); },
    describe:
      "What is being asked for, who is on it, what it may spend and what is due — beside what a run " +
      "made of it. Where work is specified before it is submitted.",
    /*
     * The plan alone, because the conversation that changes it is already beside the workbench.
     *
     * This preset used to put a copy of the conversation in the second pane, which was how the plan
     * and the typing got onto one screen while the workbench was a view of its own. The workbench now
     * sits next to the chat, so that pane was showing a borrowed copy of something two inches to its
     * left — and borrowing it emptied the real one.
     */
    build: () =>
      split(
        "row",
        // Opens on the specification: the first question is what is being asked for.
        tabset([panel("project", { tab: "spec" })]),
        tabset([panel("evidence"), panel("knowledge")]),
        0.62,
      ),
  },
  {
    id: "derivation",
    get name() { return t("preset.derivation"); },
    describe:
      "The three panels a reviewer checking the science needs together: the arithmetic, the way " +
      "estimates were combined, and the store the findings were written to.",
    /*
     * Not a subset of Audit. Audit asks whether the answer is supported by the run; this asks whether
     * the run's numbers are right, which is a different question read from different panels — and one
     * that has no use for the answer text at all.
     */
    build: () =>
      split(
        "row",
        tabset([panel("computation")]),
        split("column", tabset([panel("evidence")]), tabset([panel("knowledge")]), 0.55),
        0.46,
      ),
  },
  {
    id: "spatial-evidence",
    get name() { return `${t("panel.map")} · ${t("panel.evidence")}`; },
    describe:
      "Searchable geospatial evidence beside its claims, producing calls and native map layers.",
    build: () =>
      split(
        "row",
        tabset([panel("spatial-evidence")]),
        split(
          "row",
          tabset([panel("reasoning", { tab: "audit" }), panel("calls")]),
          tabset([panel("map")]),
          0.38,
        ),
        0.27,
      ),
  },
  {
    id: "field",
    get name() { return t("preset.field"); },
    describe:
      "A georeferenced result beside the arithmetic that produced it and the way its estimates " +
      "were combined.",
    /*
     * The map takes the larger half.
     *
     * Not symmetry: reading a map is reading a shape, and a shape squeezed into a third of the width
     * is a shape somebody checks by squinting. The two panels beside it are read a line at a time and
     * survive being narrow.
     */
    build: () =>
      split(
        "row",
        tabset([panel("map")]),
        split("column", tabset([panel("computation")]), tabset([panel("evidence")]), 0.55),
        0.58,
      ),
  },
  {
    id: "data",
    get name() { return t("preset.data"); },
    describe: "Four data panels tiled, one per modality.",
    build: () =>
      split(
        "column",
        split(
          "row",
          tabset([panel("data", { view: "waveform" })]),
          tabset([panel("data", { view: "raster" })]),
        ),
        split(
          "row",
          tabset([panel("data", { view: "series" })]),
          tabset([panel("data", { view: "table" })]),
        ),
      ),
  },
];

export function preset(id: string): DockNode {
  const found = PRESETS.find((item) => item.id === id) ?? PRESETS[0]!;
  return found.build();
}
