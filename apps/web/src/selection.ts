/**
 * One selection, shared by every panel. This is the difference between a workbench and a dashboard.
 *
 * A dashboard is a set of pictures that happen to be on the same screen. A workbench is a set of views
 * of one thing, and what makes them views of one thing is that pointing at something in any of them
 * points at it in all of them. Clicking a call in the chain has to highlight the claims that cite it,
 * the store items it wrote, and its footprint on a map; brushing a time range on a waveform has to
 * filter the catalogue to scenes in that range.
 *
 * Two rules that are easy to get wrong and expensive to get wrong:
 *
 *   - **Reaction is highlight-and-scroll, never re-render.** A panel that rebuilds itself on every
 *     selection loses the reader's scroll position, their sort order and their brush — so following a
 *     link costs them the place they were reading from, and they stop following links.
 *   - **A panel that cannot express the selection dims. It does not clear.** Clearing says "there is
 *     nothing here for this", which is a claim about the data; dimming says "this view has nothing to
 *     say about that", which is a claim about the view, and is the true one.
 */

import { t } from "./i18n.js";

/**
 * Which revision of what a selection points into, and what was done to it on the way.
 *
 * A selection said *where* and never *which version of what*. That is the difference between a
 * workbench and a set of coordinates: a box drawn on evidence revision D0 and the same box under
 * D0+D1 are the same four numbers and two different scientific statements, and a panel handed the
 * second while showing the first has no way to know it is now describing somewhere it has not read.
 * The failure that makes this worth a type: a target area adopted into a decision under one revision,
 * the evidence revised beneath it, and the decision still reading as though it had been checked.
 *
 * Every field is what the producer actually stated. `revision: null` is a producer that did not say,
 * and it stays distinguishable from one that said "D0" — an unstated revision is unknown, not current.
 */
export interface SelectionSource {
  /** The artifact this points into, at full length. A shortened id is a different id. */
  readonly artifactID: string;
  /** Which revision of it, exactly as recorded, or null when the producer stated none. */
  readonly revision: string | null;
  /**
   * What was applied between the artifact as stored and what was selected, in order.
   *
   * Named rather than counted, because "converted from OGC longitude-first" is the kind of step that
   * silently turns a box in the Atlantic into a box in the Cobalt Basin, and a reader checking a
   * suspicious extent needs to see that a conversion happened at all.
   */
  readonly through: readonly string[];
}

export type Selection =
  | { kind: "call"; callID: string; source?: SelectionSource }
  | { kind: "claim"; claimID: string; source?: SelectionSource }
  | { kind: "kbItem"; itemID: string; source?: SelectionSource }
  /**
   * A place, as `[south, west, north, east]` — latitude first.
   *
   * Stated on the type because it was not stated anywhere, and the codebase had split in half over
   * it: the map brush, the grid brush, the decision setup and the coverage matrix all read latitude
   * first, while the case bar published the daemon's study area unchanged and the daemon emits the
   * OGC order, longitude first. Nothing refuses a transposed box — swapping the axes of a rectangle
   * gives another valid rectangle, in the wrong hemisphere — so both halves passed their own tests
   * and the answer was a confident "0% measured" about somewhere nobody had asked about.
   *
   * Latitude first because that is what this module already names and what most of the client
   * already does.
   *
   * One ingress converts: `case-bar.ts` takes the study area, which is the only `bbox` the daemon
   * emits anywhere — `case-record.ts` builds it, no contract in `contracts/upstream/` mentions the
   * field, and no other route carries one. Two readers would accept a box from a record that does
   * not exist yet, `task-outline.ts`'s `readSelects` and `panel-evidence-coverage.ts`'s `readBBox`,
   * and both pass it straight through. That is safe only for as long as nothing produces it, so both
   * say at the site what order they require rather than leaving it to be discovered as an answer
   * about the wrong hemisphere.
   */
  | { kind: "region"; bbox: [number, number, number, number]; crs: string; source?: SelectionSource }
  | { kind: "timeRange"; startISO: string; endISO: string; source?: SelectionSource }
  | null;

export type SelectionKind = NonNullable<Selection>["kind"];

export type SelectionListener = (selection: Selection, origin: string) => void;

/**
 * The one place a selection lives.
 *
 * `origin` is the instance id of the panel that published, and it is passed back to every listener so
 * a panel can decline to react to itself. Without it, a panel that publishes on click and scrolls on
 * react fights its own click: the reader clicks row 40, the panel reacts by scrolling row 40 into
 * view, and the list jumps under the cursor they just used.
 */
export class SelectionBus {
  private current: Selection = null;
  private readonly listeners = new Set<SelectionListener>();

  get selection(): Selection {
    return this.current;
  }

  subscribe(listener: SelectionListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Publish, unless nothing changed.
   *
   * Re-publishing an identical selection would be a stream of no-op scroll-into-view calls on every
   * panel each time somebody clicks the row that is already selected.
   */
  publish(selection: Selection, origin = ""): void {
    if (sameSelection(this.current, selection)) return;
    this.current = selection;
    for (const listener of [...this.listeners]) listener(selection, origin);
  }

}

/** The source a selection was published with, or null when its producer stated none. */
export function sourceOf(selection: Selection): SelectionSource | null {
  return selection?.source ?? null;
}

/**
 * Whether two selections point into the same version of the same thing.
 *
 * Part of `sameSelection`, so re-selecting the same box after the evidence moved underneath it does
 * republish: the four numbers have not changed and what they describe has, and a panel that suppressed
 * that as a no-op would keep showing a reading of a revision nobody is looking at any more.
 */
function sameSource(left: SelectionSource | undefined, right: SelectionSource | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.artifactID === right.artifactID &&
    left.revision === right.revision &&
    left.through.length === right.through.length &&
    left.through.every((step, index) => step === right.through[index])
  );
}

export function sameSelection(left: Selection, right: Selection): boolean {
  if (left === null || right === null) return left === right;
  if (left.kind !== right.kind) return false;
  if (!sameSource(left.source, right.source)) return false;
  switch (left.kind) {
    case "call":
      return left.callID === (right as { callID: string }).callID;
    case "claim":
      return left.claimID === (right as { claimID: string }).claimID;
    case "kbItem":
      return left.itemID === (right as { itemID: string }).itemID;
    case "region": {
      const other = right as { bbox: number[]; crs: string };
      return left.crs === other.crs && left.bbox.every((value, index) => value === other.bbox[index]);
    }
    case "timeRange": {
      const other = right as { startISO: string; endISO: string };
      return left.startISO === other.startISO && left.endISO === other.endISO;
    }
  }
}

/**
 * Whether a panel has anything to say about the current selection.
 *
 * The panel declares which kinds it can express; anything else dims it. `null` — nothing selected — is
 * never a reason to dim, because "no selection" is the ordinary state and a workspace that opens
 * entirely greyed out looks broken.
 */
export function expresses(selection: Selection, kinds: readonly SelectionKind[]): boolean {
  return selection === null || kinds.includes(selection.kind);
}

/** How a selection reads in a title bar, so a reader can see what the workspace is pointed at. */
export function describeSelection(selection: Selection): string {
  if (selection === null) return "";
  switch (selection.kind) {
    case "call":
      return t("app.call", { callID: selection.callID });
    case "claim":
      return t("app.claim", { claimID: selection.claimID });
    case "kbItem":
      // Twelve characters, the way the store panel shows them. A sixty-four character digest in a
      // 22-pixel strip pushes everything else off it to say nothing the reader can use.
      return t("app.item", { slice: selection.itemID.slice(0, 12) });
    case "region": {
      // Named edges, so this and the case bar's extent read as the same box rather than two.
      const [south, west, north, east] = selection.bbox;
      return t("app.sWToNE", { round: round(south), round2: round(west), round3: round(north), round4: round(east), crs: selection.crs });
    }
    case "timeRange":
      return t("app.to", { startISO: selection.startISO, endISO: selection.endISO });
  }
}

/**
 * One degree label, for everywhere a coordinate is printed.
 *
 * Three places here and five in the case bar printed the same box as two different sets of numbers,
 * directly beneath a comment saying the two should read as one. That was fixed by making the two
 * implementations agree, which leaves the next edit free to make them disagree again — so there is
 * one of them now, and the case bar imports it.
 *
 * Five decimal places is about a metre of latitude, finer than any study area is known to and far
 * finer than a strip can be read at. The full value is what goes to the map; this is the label, and
 * a label carrying fourteen decimal places claims a precision the extent does not have while being
 * harder to read than one that does not.
 */
export const degreeLabel = (value: number): string =>
  Number.isFinite(value) ? String(Number(value.toFixed(5))) : "?";

const round = degreeLabel;
