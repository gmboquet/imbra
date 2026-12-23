import { browserPreferences } from "./experience.js";

/**
 * A sash: the one way a pane is resized in this workbench, whichever pane it is.
 *
 * Each divider used to be written where it was needed -- the chat history, the research split, the
 * workbench column -- with its own drag, its own keys and its own idea of what a double-click does,
 * and the panes nobody had written one for (the research navigator, its context, the settings list)
 * could not be resized at all. A sash is placed beside its pane and behaves the same everywhere: drag
 * it, or focus it and use the arrow keys (Shift for bigger steps, Home and End for the limits);
 * double-click returns the pane to its first size; dragging a collapsible pane well past its smallest
 * size hides it, as an editor's side bar does.
 *
 * The size is the pane's alone. It is kept on this device under `storageKey`, or handed to `commit`
 * when the pane's size belongs to some larger record, and a value read back is clamped again, so a
 * size saved on a wide screen cannot push a pane off a narrow one.
 */
export interface SashOptions {
  /** The pane the sash sizes. */
  pane: HTMLElement;
  /** The pane's edge the sash sits on. Dragging away from the pane grows it. */
  edge: "left" | "right" | "top" | "bottom";
  /**
   * Limits in CSS pixels. The largest may depend on the window, so it can be a function; one that
   * cannot tell yet (its container is not laid out) returns Infinity, and nothing is clamped to it.
   */
  min: number;
  max: number | (() => number);
  /** The size before anybody drags, and the one a double-click returns to. */
  initial: number;
  /** What a screen reader calls the sash, e.g. "Resize the navigator". */
  label: string;
  /** Where the size is kept between visits. Without it (and without `read`), it lasts as long as the page. */
  storageKey?: string;
  /** The current size when it is kept somewhere else (a layout record, say). */
  read?: () => number;
  /** How a size reaches the pane. By default it becomes the pane's fixed width or height. */
  apply?: (size: number) => void;
  /** Called once a drag or a key press has finished, with the size it ended at. */
  commit?: (size: number) => void;
  /** Hides the pane. Given, a drag that ends far below `min` collapses the pane instead of resizing it. */
  collapse?: () => void;
  /** Where the sash goes. By default it is put beside the pane, on the edge it sizes. */
  place?: (sash: HTMLElement) => void;
}

export interface Sash {
  readonly element: HTMLElement;
  /** The size in effect now. */
  size(): number;
  /** Set the size as if the person had, and record it. */
  set(size: number): void;
  /** Back to `initial`, and forget what was stored. */
  reset(): void;
  /** Re-read the size (after `read`'s record changed) and redraw. */
  sync(): void;
  relabel(label: string): void;
  destroy(): void;
}

const KEY_STEP = 16;
const LARGE_STEP = 64;

export function createSash(options: SashOptions): Sash {
  const vertical = options.edge === "left" || options.edge === "right";
  // Which way along the axis grows the pane: a sash on its right edge grows it when dragged right.
  const growth = options.edge === "right" || options.edge === "bottom" ? 1 : -1;
  const storage = options.storageKey ? browserPreferences() : null;
  const limit = (): { low: number; high: number } => {
    const high = typeof options.max === "function" ? options.max() : options.max;
    return { low: options.min, high: Number.isNaN(high) ? Number.POSITIVE_INFINITY : Math.max(options.min, high) };
  };
  const clamp = (value: number): number => {
    const { low, high } = limit();
    return Math.round(Math.min(high, Math.max(low, value)));
  };
  const stored = (): number | null => {
    if (!storage || !options.storageKey) return null;
    try {
      const held = storage.getItem(options.storageKey);
      const value = held === null ? Number.NaN : Number(held);
      return Number.isFinite(value) && value > 0 ? value : null;
    } catch {
      return null;
    }
  };
  const persist = (value: number | null): void => {
    if (!storage || !options.storageKey) return;
    try {
      if (value === null) storage.removeItem(options.storageKey);
      else storage.setItem(options.storageKey, String(value));
    } catch {
      /* A browser refusing storage keeps the size for this page and nothing else. */
    }
  };

  const element = document.createElement("div");
  element.className = "sash";
  element.tabIndex = 0;
  element.setAttribute("role", "separator");
  // A separator's orientation is the line's: a sash between two columns is a vertical line.
  element.setAttribute("aria-orientation", vertical ? "vertical" : "horizontal");
  element.dataset["edge"] = options.edge;
  if (options.pane.id) element.setAttribute("aria-controls", options.pane.id);

  let current = clamp(options.read?.() ?? stored() ?? options.initial);
  const draw = (value: number): void => {
    current = value;
    if (options.apply) options.apply(value);
    else {
      options.pane.style.flex = "0 0 auto";
      options.pane.style[vertical ? "width" : "height"] = `${value}px`;
    }
    const { low, high } = limit();
    element.setAttribute("aria-valuenow", String(value));
    element.setAttribute("aria-valuemin", String(low));
    if (Number.isFinite(high)) element.setAttribute("aria-valuemax", String(high));
    else element.removeAttribute("aria-valuemax");
  };
  const finish = (value: number): void => {
    persist(value);
    options.commit?.(value);
  };
  const relabel = (label: string): void => {
    element.setAttribute("aria-label", label);
    element.title = label;
  };
  relabel(options.label);
  draw(current);

  const controller = new AbortController();
  const { signal } = controller;
  element.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    element.focus({ preventScroll: true });
    const start = vertical ? event.clientX : event.clientY;
    const from = current;
    let wanted = from;
    const drag = new AbortController();
    try {
      element.setPointerCapture(event.pointerId);
    } catch {
      /* The window's listeners below keep the drag going without capture. */
    }
    element.dataset["dragging"] = "true";
    document.documentElement.dataset["sashDragging"] = vertical ? "column" : "row";
    window.addEventListener("pointermove", (move) => {
      wanted = from + ((vertical ? move.clientX : move.clientY) - start) * growth;
      draw(clamp(wanted));
    }, { signal: drag.signal });
    const stop = (): void => {
      drag.abort();
      delete element.dataset["dragging"];
      delete document.documentElement.dataset["sashDragging"];
      // Well past the smallest size, the pane was being put away rather than made small.
      if (options.collapse && wanted < options.min / 2) {
        draw(from);
        options.collapse();
        return;
      }
      if (current !== from) finish(current);
    };
    window.addEventListener("pointerup", stop, { once: true, signal: drag.signal });
    window.addEventListener("pointercancel", stop, { once: true, signal: drag.signal });
    window.addEventListener("blur", stop, { once: true, signal: drag.signal });
  }, { signal });

  element.addEventListener("keydown", (event) => {
    const { low, high } = limit();
    const step = event.shiftKey ? LARGE_STEP : KEY_STEP;
    const forward = vertical ? "ArrowRight" : "ArrowDown";
    const backward = vertical ? "ArrowLeft" : "ArrowUp";
    let next: number | null = null;
    if (event.key === forward) next = current + step * growth;
    else if (event.key === backward) next = current - step * growth;
    else if (event.key === "Home") next = low;
    else if (event.key === "End" && Number.isFinite(high)) next = high;
    if (next === null) return;
    event.preventDefault();
    draw(clamp(next));
    finish(current);
  }, { signal });

  element.addEventListener("dblclick", () => sash.reset(), { signal });

  // The window can shrink under a pane sized on a wider one; the limit is read again when it does.
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", () => {
      const fitted = clamp(current);
      if (fitted !== current) draw(fitted);
    }, { signal });
  }

  if (options.place) options.place(element);
  else if (growth > 0) options.pane.after(element);
  else options.pane.before(element);

  const sash: Sash = {
    element,
    size: () => current,
    set(size) {
      draw(clamp(size));
      finish(current);
    },
    reset() {
      draw(clamp(options.initial));
      persist(null);
      options.commit?.(current);
    },
    sync() {
      draw(clamp(options.read?.() ?? stored() ?? current));
    },
    relabel,
    destroy() {
      controller.abort();
      element.remove();
    },
  };
  return sash;
}
