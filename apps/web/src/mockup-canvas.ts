import { BOX_KINDS, type BoxKind, type MockupBox } from "./project-store.js";

/**
 * The sketch, as geometry.
 *
 * The point of a mockup here is to say what the deliverable *looks like* before arguing about how to
 * produce it, and to do that in the twenty seconds somebody will actually spend. So: boxes, labels and
 * a kind. No arrows, no z-order, no styling — every one of those is a feature that would then have to
 * be maintained in a panel whose whole justification is being quicker than opening a drawing program.
 *
 * Everything here is arithmetic on a fixed 1000 × 1000 logical space. Nothing touches the DOM, so the
 * hit-testing, the resize handles and the keyboard nudges can be tested without a browser — which is
 * the half of a canvas that a screenshot cannot check.
 */

/** The logical space. Square and constant, so a sketch is the same sketch in any shaped pane. */
export const SPACE = 1000;

/** Boxes snap to this. A wobbly sketch reads as a wobbly plan, and nobody is drawing for precision. */
export const GRID = 10;

/** Smallest a box may be. Below this it cannot be grabbed, labelled or told apart from a click. */
export const MIN_SIZE = 40;

export interface Viewport {
  /** Where the logical square sits in the canvas, in CSS pixels. */
  x: number;
  y: number;
  size: number;
}

/**
 * Letterbox the square into whatever shape the panel is.
 *
 * The alternative — stretching to fill — would make a box's proportions depend on the pane, so a
 * sketch drawn in a wide panel would describe a different layout when the panel is narrow.
 */
export function viewportFor(width: number, height: number): Viewport {
  const size = Math.max(1, Math.min(width, height));
  return { x: (width - size) / 2, y: (height - size) / 2, size };
}

export const toCanvas = (view: Viewport, value: number): number => view.x + (value / SPACE) * view.size;
export const toCanvasY = (view: Viewport, value: number): number => view.y + (value / SPACE) * view.size;

/** A canvas point in logical units, unclamped — the caller decides what out of bounds means. */
export function toSpace(view: Viewport, x: number, y: number): { x: number; y: number } {
  return {
    x: ((x - view.x) / Math.max(1, view.size)) * SPACE,
    y: ((y - view.y) / Math.max(1, view.size)) * SPACE,
  };
}

export const snap = (value: number): number => Math.round(value / GRID) * GRID;

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

/** Keep a box inside the space and above the minimum, without moving it more than it has to. */
export function normaliseBox(box: MockupBox): MockupBox {
  const w = clamp(snap(box.w), MIN_SIZE, SPACE);
  const h = clamp(snap(box.h), MIN_SIZE, SPACE);
  return {
    ...box,
    w,
    h,
    x: clamp(snap(box.x), 0, SPACE - w),
    y: clamp(snap(box.y), 0, SPACE - h),
  };
}

/** A rectangle from two corners, however they were dragged. */
export function boxFromDrag(
  from: { x: number; y: number },
  to: { x: number; y: number },
  boxID: string,
): MockupBox {
  return normaliseBox({
    boxID,
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    w: Math.abs(to.x - from.x),
    h: Math.abs(to.y - from.y),
    label: "",
    kind: "none",
    note: null,
  });
}

/** Whether a drag was long enough to mean a box rather than a click that missed. */
export const isDrawn = (from: { x: number; y: number }, to: { x: number; y: number }): boolean =>
  Math.abs(to.x - from.x) >= MIN_SIZE / 2 && Math.abs(to.y - from.y) >= MIN_SIZE / 2;

export type Grab = "move" | "resize" | null;

/** How close to a corner counts as grabbing it, in logical units. */
const HANDLE = 36;

/**
 * What a press at this point is grabbing.
 *
 * Last box first, because later boxes are drawn on top and the thing under the cursor is the thing
 * that looks like it is under the cursor.
 */
export function grabAt(
  boxes: readonly MockupBox[],
  at: { x: number; y: number },
): { box: MockupBox; grab: Grab } | null {
  for (let index = boxes.length - 1; index >= 0; index -= 1) {
    const box = boxes[index]!;
    if (at.x < box.x || at.y < box.y || at.x > box.x + box.w || at.y > box.y + box.h) continue;
    const corner = at.x > box.x + box.w - HANDLE && at.y > box.y + box.h - HANDLE;
    return { box, grab: corner ? "resize" : "move" };
  }
  return null;
}

export function moveBox(box: MockupBox, dx: number, dy: number): MockupBox {
  return normaliseBox({ ...box, x: box.x + dx, y: box.y + dy });
}

export function resizeBox(box: MockupBox, dx: number, dy: number): MockupBox {
  return normaliseBox({ ...box, w: box.w + dx, h: box.h + dy });
}

/**
 * The keyboard equivalent of a drag.
 *
 * A canvas that can only be used with a pointer is a section of the specification some people cannot
 * write. Arrows move by one grid step, shift resizes, and holding neither does nothing surprising.
 */
export function nudge(
  box: MockupBox,
  key: string,
  shift: boolean,
): MockupBox | null {
  const step = GRID;
  const delta: Record<string, [number, number]> = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step],
    ArrowDown: [0, step],
  };
  const move = delta[key];
  if (!move) return null;
  return shift ? resizeBox(box, move[0], move[1]) : moveBox(box, move[0], move[1]);
}

/** The kinds a box may declare, in the order they are offered. */
export const kindOptions: readonly BoxKind[] = BOX_KINDS;

/**
 * One line about a sketch, for the panel's title bar.
 *
 * Counts the boxes that say what they are, because a sketch of six unlabelled rectangles specifies
 * nothing — and the count is the quickest way to see that without looking.
 */
export function describeMockup(boxes: readonly MockupBox[]): string {
  if (boxes.length === 0) return "empty — drag to draw a region";
  const typed = boxes.filter((box) => box.kind !== "none").length;
  const labelled = boxes.filter((box) => box.label.trim() !== "").length;
  const plural = boxes.length === 1 ? "region" : "regions";
  return `${boxes.length} ${plural} · ${labelled} labelled · ${typed} say which renderer`;
}
