import { completionsFor, groupLabel, insertionFor, matchingCount, type Candidate } from "./completion.js";
import { t } from "./i18n.js";

/**
 * The list that drops out of the composer when someone types `@`.
 *
 * A completion box is one of the few places where a keyboard contract is not a preference. Down, up,
 * Enter and Escape do what they do everywhere, and Enter selects rather than sending — a box that
 * appears over the send key and then lets Enter send is worse than no box, because the first time it
 * happens the message goes to the wrong place.
 *
 * Grouped by where a candidate runs. Location alone does not establish whether API calls are billed.
 */

export class CompletionViewError extends Error {}

export interface CompletionState {
  candidates: readonly Candidate[];
  /** Index into `candidates`, always valid when the list is non-empty. */
  active: number;
  open: boolean;
  /**
   * How many candidates the query matched, which is not how many are shown.
   *
   * Optional so a state built by hand is still a state. Absent means "all of them", which is what
   * every caller that does not set it means.
   */
  matched?: number;
}

export const EMPTY: CompletionState = { candidates: [], active: 0, open: false };

/**
 * Move the selection, wrapping at both ends.
 *
 * Wrapping because the list is short and a person holding Down expects to come back round rather than
 * to stop silently on the last row and wonder whether the key registered.
 */
export function moveSelection(state: CompletionState, delta: number): CompletionState {
  if (state.candidates.length === 0) return state;
  const n = state.candidates.length;
  return { ...state, active: (((state.active + delta) % n) + n) % n };
}

/** What a keystroke means while the box is open. `null` means the composer should handle it. */
export type Key = "up" | "down" | "select" | "dismiss" | null;

export function keyFor(event: { key: string; shiftKey?: boolean }): Key {
  switch (event.key) {
    case "ArrowDown":
      return "down";
    case "ArrowUp":
      return "up";
    case "Enter":
    case "Tab":
      return "select";
    case "Escape":
      return "dismiss";
    default:
      return null;
  }
}

/**
 * Build the state for a query, keeping the selection on the first row.
 *
 * Reset rather than preserved, because the list under the caret has changed and holding an index into
 * the old one selects something arbitrary. The first row is the best match by construction.
 */
export function stateFor(query: string, candidates: readonly Candidate[]): CompletionState {
  const matches = completionsFor(query, candidates);
  // What matched, beside what is being shown. A list that stops without saying so reads as the whole
  // of what there is, which is how a machine holding nine local models looked like it held two.
  return { candidates: matches, active: 0, open: matches.length > 0, matched: matchingCount(query, candidates) };
}

/**
 * Render the box.
 *
 * Rows carry the text that would be inserted rather than only the name, so a collision shows
 * `@api:opal5` on its face and clicking it does what it says.
 */
export function renderCompletions(
  container: HTMLElement,
  state: CompletionState,
  all: readonly Candidate[],
): void {
  if (!state.open || state.candidates.length === 0) {
    container.replaceChildren();
    container.hidden = true;
    return;
  }
  container.hidden = false;

  const list = document.createElement("ul");
  list.className = "completion-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", t("chat.addressSomeone"));

  let lastGroup: string | null = null;
  state.candidates.forEach((candidate, index) => {
    if (candidate.source !== lastGroup) {
      lastGroup = candidate.source;
      const heading = document.createElement("li");
      heading.className = "completion-group";
      heading.setAttribute("role", "presentation");
      heading.textContent = groupLabel(candidate.source);
      list.append(heading);
    }
    const row = document.createElement("li");
    row.className = "completion-row";
    row.setAttribute("role", "option");
    row.id = `completion-${index}`;
    row.dataset.index = String(index);
    row.dataset.source = candidate.source;
    // The insertion, not the bare name: a collision shows @api:opal5 and clicking it does that.
    row.dataset.insertion = insertionFor(candidate, all);
    row.setAttribute("aria-selected", String(index === state.active));

    const name = document.createElement("span");
    name.className = "completion-name";
    name.textContent = candidate.mention ? `@${candidate.displayName}` : row.dataset.insertion;
    const detail = document.createElement("span");
    detail.className = "completion-detail";
    detail.textContent = candidate.detail;
    row.append(name, detail);
    list.append(row);
  });
  /*
   * And a word when the list is a window.
   *
   * Nothing said the rows had been cut, so a person who pressed `@` to find out what was addressable
   * read the last row as the last one there is. Outside the listbox, because it is not an option and
   * arrowing onto it would be arrowing onto a sentence.
   */
  const hidden = Math.max(0, (state.matched ?? state.candidates.length) - state.candidates.length);
  if (hidden === 0) {
    container.replaceChildren(list);
    return;
  }
  const note = document.createElement("p");
  note.className = "completion-more";
  note.textContent = t("chat.moreKeepTypingToNarrow2", { hidden });
  container.replaceChildren(list, note);
}

/**
 * Point the textbox at the option Enter would take.
 *
 * The rows carried `aria-selected` and the textbox carried `aria-expanded`, but nothing joined them:
 * `aria-activedescendant` stayed empty, so a screen reader announced that a list had opened and never
 * said what was in it or which entry was about to be chosen. The list is only usable by sight without
 * this, which for a list whose whole job is to save typing is most of the point gone.
 */
export function announceActive(input: HTMLElement, state: CompletionState): void {
  if (!state.open || state.candidates.length === 0) {
    input.removeAttribute("aria-activedescendant");
    return;
  }
  input.setAttribute("aria-activedescendant", `completion-${state.active}`);
}

/** Keep the highlighted row in view when the selection moves past the visible edge. */
export function scrollActiveIntoView(container: HTMLElement, state: CompletionState): void {
  const row = container.querySelector<HTMLElement>(`[data-index="${state.active}"]`);
  row?.scrollIntoView({ block: "nearest" });
}
