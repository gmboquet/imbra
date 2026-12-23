/**
 * Focus that survives the screen being drawn again.
 *
 * Much of this application redraws by replacing elements: the workbench is read again every ten
 * seconds and the conversation, the Settings lists and the Library's facets are rebuilt from it; the
 * project editor rebuilds its stage after an edit; the guided workbench rebuilds its claim pages. Each
 * redraw that replaced the focused control dropped focus to the page body — watched in the running app:
 * a focused starter button in the chat gone by five seconds, a "Correct" button in Settings by nine,
 * the Library's "all 533" by seven, with nothing pressed. Somebody moving by keyboard is put back at
 * the top of the document by a poll they did not start.
 *
 * So the element that had focus is described while it has it — the nearest ancestor with an id, its
 * tag, the attributes that name it, its text — and when a redraw removes it and focus has fallen to
 * nothing, focus goes to the element in its place that answers to the same description. Only then: a
 * control that is still on the page, or focus that something else has already moved, is left alone.
 */

export interface FocusMark {
  /** The nearest ancestor with an id, or null for the root itself. */
  anchorID: string | null;
  tag: string;
  /** The attributes that say which control this is, as name and value. */
  names: ReadonlyArray<readonly [string, string]>;
  text: string;
  /** Which of the elements answering to this description it was, in document order. */
  index: number;
}

interface Node {
  id?: string;
  tagName?: string;
  textContent?: string | null;
  parentElement?: Node | null;
  children?: ArrayLike<Node>;
  dataset?: Record<string, string | undefined>;
  getAttribute?(name: string): string | null;
  hidden?: boolean;
  disabled?: boolean;
  focus?(options?: { preventScroll?: boolean }): void;
}

const NAMING = ["role", "aria-label", "name", "type", "placeholder"] as const;

function namesOf(element: Node): [string, string][] {
  const names: [string, string][] = [];
  for (const key of NAMING) {
    const value = element.getAttribute?.(key);
    if (typeof value === "string" && value !== "") names.push([key, value]);
  }
  for (const [key, value] of Object.entries(element.dataset ?? {})) {
    if (typeof value === "string") names.push([`data:${key}`, value]);
  }
  return names;
}

const textOf = (element: Node): string => (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120);

function descendants(from: Node): Node[] {
  const found: Node[] = [];
  const walk = (node: Node): void => {
    for (const child of Array.from(node.children ?? [])) {
      found.push(child);
      walk(child);
    }
  };
  walk(from);
  return found;
}

function answers(candidate: Node, mark: FocusMark): boolean {
  if ((candidate.tagName ?? "").toLowerCase() !== mark.tag) return false;
  if (textOf(candidate) !== mark.text) return false;
  const names = namesOf(candidate);
  return names.length === mark.names.length && mark.names.every(([key, value]) => names.some(([k, v]) => k === key && v === value));
}

function anchorOf(element: Node, root: Node): Node {
  for (let at = element.parentElement ?? null; at !== null && at !== undefined; at = at.parentElement ?? null) {
    if (at === root) return root;
    if (typeof at.id === "string" && at.id !== "") return at;
  }
  return root;
}

/** A description of `element` that a redrawn copy of it will still answer to. */
export function describeFocus(element: Node, root: Node): FocusMark {
  const anchor = anchorOf(element, root);
  const mark: FocusMark = {
    anchorID: anchor === root ? null : anchor.id ?? null,
    tag: (element.tagName ?? "").toLowerCase(),
    names: namesOf(element),
    text: textOf(element),
    index: 0,
  };
  const index = descendants(anchor).filter((candidate) => answers(candidate, mark)).indexOf(element);
  return { ...mark, index: Math.max(0, index) };
}

/** The element that now stands where the described one stood, or null when nothing answers. */
export function findEquivalent(root: Node, mark: FocusMark): Node | null {
  const anchor = mark.anchorID === null
    ? root
    : descendants(root).find((node) => node.id === mark.anchorID) ?? null;
  if (anchor === null) return null;
  const candidates = descendants(anchor).filter((candidate) => answers(candidate, mark) && !candidate.hidden && !candidate.disabled);
  // The same position when the list is the same length; the nearest one left when it is shorter,
  // which is where focus lands after the row it was on is removed.
  return candidates[Math.min(mark.index, candidates.length - 1)] ?? null;
}

/**
 * Keep focus on the equivalent control when a redraw under `root` replaces the focused one.
 *
 * Returns a function that stops watching.
 */
export function keepFocusAcrossRedraws(root: HTMLElement, doc: Document = document): () => void {
  if (typeof MutationObserver !== "function") return () => {};
  let focused: HTMLElement | null = null;
  let mark: FocusMark | null = null;
  const onFocus = (event: FocusEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target === null || !root.contains(target)) return;
    focused = target;
    mark = describeFocus(target as unknown as Node, root as unknown as Node);
  };
  const observer = new MutationObserver(() => {
    /*
     * Focus placed without a focus event reaching here — a page in a window that does not have focus
     * moves `activeElement` and fires nothing — is noticed at the next redraw instead, while the element
     * is still on the page to be described.
     */
    const now = doc.activeElement as HTMLElement | null;
    if (now !== null && now !== focused && now !== doc.body && now.isConnected && root.contains(now)) {
      focused = now;
      mark = describeFocus(now as unknown as Node, root as unknown as Node);
      return;
    }
    if (focused === null || mark === null || focused.isConnected) return;
    // Focus that something else has already placed is not ours to move.
    const active = doc.activeElement;
    if (active !== null && active !== doc.body && active !== doc.documentElement) return;
    const replacement = findEquivalent(root as unknown as Node, mark) as HTMLElement | null;
    if (replacement === null) return;
    replacement.focus({ preventScroll: true });
  });
  root.addEventListener("focusin", onFocus);
  observer.observe(root, { childList: true, subtree: true });
  return () => {
    root.removeEventListener("focusin", onFocus);
    observer.disconnect();
  };
}
