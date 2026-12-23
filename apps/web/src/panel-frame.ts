import type { PanelType } from "./dock.js";
import type { ResearchRun } from "./research-run.js";
import { expresses, type Selection, type SelectionBus, type SelectionKind } from "./selection.js";
import { formatNumberIn, marker, labelled, t } from "./i18n.js";

/**
 * What every panel is, before it is anything in particular.
 *
 * A fixed 22-pixel title bar carrying the type name, one line of parameters and an overflow menu; a
 * body that fills the rest and scrolls itself; and two states that are not a spinner:
 *
 *   - **empty** says *why* it is empty, because "no rows" and "this run did not do that" are different
 *     findings and only one of them is about the data;
 *   - **error** says which request failed, because an error a reader cannot name is one nobody can fix.
 *
 * This listed a third, **loading**, and shipped a `loadingState` for it that no panel ever rendered —
 * a contract stated in the one place a reader would trust it and honoured nowhere. Panels that wait
 * say so in their own words, naming the thing they are waiting for: "reading…", "decoding…",
 * "fitting…", "re-running 25…". That reads better than "Loading derivations…" and it is what the code
 * actually does, so the header says it instead.
 *
 * A panel below its declared minimum renders a compact summary instead of a broken layout. A view
 * squeezed to 90 pixels does not become a smaller view; it becomes an unreadable one, and the reader
 * cannot tell whether it is empty or crushed.
 */

export interface PanelContext {
  instanceID: string;
  params: Record<string, unknown>;
  run: ResearchRun | null;
  bus: SelectionBus;
  /** Ask the workspace to remember a parameter change, so it survives a reload. */
  setParams(next: Record<string, unknown>): void;
  /** Ask the workspace to bring another panel forward, for a link that crosses panels. */
  reveal(type: PanelType, params?: Record<string, unknown>): void;
}

export interface PanelHandle {
  /** The one-line parameter summary in the title bar. Re-read whenever the panel says it changed. */
  subtitle(): string;
  /**
   * React to the workspace selection.
   *
   * Highlight and scroll into view. Never rebuild: a panel that re-renders here throws away the
   * reader's scroll position, sort order and brush, which is the cost of following a link and the
   * reason people stop following them.
   */
  react?(selection: Selection, origin: string): void;
  /** The pane changed size. Canvases redraw here; nothing re-mounts. */
  resize?(width: number, height: number): void;
  /**
   * One line for when the pane is below this panel's declared minimum.
   *
   * A view squeezed to ninety pixels does not become a smaller view, it becomes an unreadable one —
   * and the reader cannot tell a crushed panel from an empty one. So below the minimum the body is
   * replaced by this sentence, which says what is in here and how much of it.
   */
  compact?(): string;
  destroy?(): void;
}

export interface PanelDefinition {
  type: PanelType;
  /**
   * What a reader calls this panel, in their language.
   *
   * Read every time rather than captured at module load: the panel definitions are constructed once,
   * before anybody has chosen a language, so a fixed string here would be the name in whatever
   * language the page started in and would never change again.
   */
  readonly name: string;
  minWidth: number;
  minHeight: number;
  /** Selection kinds this panel can say something about. Anything else dims it rather than clearing. */
  expresses: SelectionKind[];
  mount(body: HTMLElement, context: PanelContext): PanelHandle;
}

export const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * A list from a reply, read rather than trusted.
 *
 * Every panel here renders its answer and *then* reads a second field off the same reply, so a
 * gateway that omits one throws after the correct answer is already on screen — and the `.catch`
 * replaces it with "could not be read", which is a claim about the transport for a reply that
 * arrived intact. Fourteen sites did this across nine panels; each was fixed one at a time until it
 * became clear the fix belonged in one place.
 *
 * `absent` distinguishes the two states the panels care about: a field that was sent and is empty,
 * and a field that was never sent. The first is an answer; the second is a hole in the reply, and
 * saying so is better than either throwing or pretending it was empty.
 */
export function listOf(value: unknown): { items: unknown[]; absent: boolean } {
  if (value === undefined || value === null) return { items: [], absent: true };
  if (!Array.isArray(value)) return { items: [], absent: true };
  return { items: value, absent: false };
}

/** A number from a reply, or null. Never a substituted zero, and never `undefined` on screen. */
export function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Text from a reply, or null — so an absent sentence is a silence rather than the word undefined. */
export function textOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** A short uppercase label. The workbench's smallest type; used for column heads and chips. */
/** Through the catalogue, for the reason `chip` is: the panels pass English and this finds it. */
export const label = (text: string, className = ""): HTMLElement =>
  element("span", `wb-label${className ? ` ${className}` : ""}`, labelled(text));

/** A value that must line up with the values above and below it. */
export const value = (text: string, className = ""): HTMLElement =>
  element("span", `wb-num${className ? ` ${className}` : ""}`, text);

/**
 * A chip. Used for `NOT RUN`, `FAILED`, `UNSUPPORTED`, `UNCHANGED` and the like.
 *
 * These carry the honesty requirements, so they are marked rather than muted: a reader skimming for
 * what went wrong should find them before they find anything else.
 */
/*
 * Every marker goes through the catalogue on its way to the screen.
 *
 * One place rather than forty call sites: the panels pass what the marker says in English and this
 * finds it, so a marker added to the catalogue is translated without anyone remembering to wire it,
 * and one that is not in the catalogue reads exactly as it was written.
 */
export const chip = (text: string, tone: "plain" | "warn" | "bad" | "good" = "plain"): HTMLElement =>
  element("span", `wb-chip wb-chip-${tone}`, marker(text));

/**
 * Empty, and saying why.
 *
 * The reason is required rather than optional, because the panel that falls back to a bare empty state
 * is exactly how a negative finding disappears: "rain does not explain this failure" is an output, and
 * a screen that renders it as nothing has deleted a result.
 */
export function emptyState(reason: string): HTMLElement {
  const box = element("div", "wb-state wb-state-empty");
  box.append(element("p", "wb-state-line", reason));
  return box;
}

/** Failed, naming the request that failed. */
export function errorState(message: string, request: string): HTMLElement {
  const box = element("div", "wb-state wb-state-error");
  box.append(element("p", "wb-state-line", message));
  if (request !== "") box.append(element("code", "wb-state-request", request));
  return box;
}

/**
 * Mount a panel so that nothing it does can take its container with it.
 *
 * The dock contains every call into a panel; the other containers contained none. In the guided
 * workbench a panel whose mount threw made pressing the Data stage throw and left the stage empty, a
 * panel whose `react` threw escaped `bus.publish` so the subscribers after it never heard the selection,
 * and one whose `destroy` threw made leaving the workbench throw. The same failure the dock's guard
 * exists for, in the places that mount panels without a dock.
 *
 * A panel that throws once says so in its own body and is not called into again; `destroy` is still
 * attempted, because a panel that failed may hold a timer or a listener that releasing it frees.
 */
export function mountContained(name: string, body: HTMLElement, mount: () => PanelHandle): PanelHandle {
  let failed = false;
  let handle: PanelHandle | null = null;
  const fail = (error: unknown): void => {
    failed = true;
    const why = error instanceof Error ? error.message : String(error);
    body.replaceChildren(errorState(t("app.thePanelStoppedWorking", { name }), why));
  };
  try {
    handle = mount();
  } catch (error) {
    fail(error);
  }
  const call = <T>(run: (held: PanelHandle) => T, fallback: T): T => {
    if (failed || handle === null) return fallback;
    try {
      return run(handle);
    } catch (error) {
      fail(error);
      return fallback;
    }
  };
  const contained: PanelHandle = {
    subtitle: () => call((held) => held.subtitle(), "stopped working"),
    destroy: () => {
      try {
        handle?.destroy?.();
      } catch {
        // Going away either way; a throw here must not stop the container releasing everything else.
      }
    },
  };
  // Only what the panel offers: a container reads an absent `compact` as "no compact form".
  const offered = handle;
  if (offered?.react) contained.react = (selection, origin) => call((held) => held.react?.(selection, origin), undefined);
  if (offered?.resize) contained.resize = (width, height) => call((held) => held.resize?.(width, height), undefined);
  if (offered?.compact) contained.compact = () => call((held) => held.compact?.() ?? "", "");
  return contained;
}

/** Too small to render honestly: say what is here and how much of it. */
export function compactState(summary: string): HTMLElement {
  const box = element("div", "wb-state wb-state-compact");
  box.append(element("p", "wb-state-line", summary));
  return box;
}

/**
 * A number, formatted so a column of them lines up, none of them lies about its precision, and it is
 * written the way its reader writes numbers.
 *
 * Six significant figures at most: a tool that returned `758.9217` should not be rendered as
 * `758.9217000000001`, which is what the double's decimal expansion offers and what a reader will
 * read as a claim about the ten-thousandth.
 *
 * Then written for the locale, which is the half of internationalisation that matters most in an
 * application whose findings are numbers: `1,234.5` and `1 234,5` are the same number for different
 * readers, and a German reader shown `1,234` reads one point two three four.
 */
export function formatNumber(input: unknown): string {
  return formatNumberIn(input);
}

/** A cell's text, whatever the cell holds. Arrays and objects say their size rather than their bytes. */
export function formatCell(input: unknown): string {
  if (input === null || input === undefined) return "—";
  if (typeof input === "number") return formatNumber(input);
  if (typeof input === "boolean") return input ? t("app.yes") : t("app.no");
  if (Array.isArray(input)) return `[${input.length}]`;
  if (typeof input === "object") return "{…}";
  return String(input);
}

export function formatSeconds(input: number | null): string {
  if (input === null) return "—";
  if (input < 1) return `${Math.round(input * 1000)} ms`;
  if (input < 60) return `${input.toFixed(1)} s`;
  return `${Math.floor(input / 60)}m ${Math.round(input % 60)}s`;
}

/**
 * Whether this panel should dim for the current selection.
 *
 * Dimming rather than clearing, at 40%: the panel is still there, still readable, and still says the
 * same thing it said before — it simply has nothing to add about what is selected. Clearing it would
 * assert that nothing here relates to the selection, which is a claim about the data that the panel is
 * in no position to make.
 */
export function shouldDim(selection: Selection, definition: PanelDefinition): boolean {
  return !expresses(selection, definition.expresses);
}

export type { SelectionBus };
