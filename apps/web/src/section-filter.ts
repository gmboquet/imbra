import { inEnglish, t, type MessageKey } from "./i18n.js";

/**
 * Narrowing a long page to the sections that mention what was typed, as an editor's settings search does.
 *
 * Whole sections, because a page's sections are unlike each other -- a form, a list, a paragraph -- and
 * a section is the smallest piece that still reads on its own. Every word typed must appear somewhere in
 * a section (its headings, labels, the choices in its menus) for it to stay. A collapsed section that
 * matches is opened while the search holds and closed again when it is cleared, as it was.
 */
export interface SectionFilterWords {
  /** The box's name and placeholder, e.g. "Search settings". */
  label: string;
  /** What is said when nothing matches. */
  none: (query: string) => string;
}

export interface SectionFilter {
  readonly element: HTMLInputElement;
  /** Filter again, after the page's content changed under a search. */
  apply(): void;
  /** Restore the unfiltered page before navigating to a particular setting. */
  clear(): void;
  relabel(words: SectionFilterWords): void;
  destroy(): void;
}

const isDetails = (node: HTMLElement): node is HTMLDetailsElement => node.tagName.toLowerCase() === "details";

// Common names for the controls, including the words used in a different interface language.
const settingAliases = new Map<string, MessageKey>([
  ["layout-interfaceSize", "settings.searchLayoutInterfaceSize"],
  ["layout-chatSize", "settings.searchLayoutChatSize"],
  ["layout-density", "settings.searchLayoutDensity"],
  ["layout-theme", "settings.searchLayoutTheme"],
  ["layout-navLabels", "settings.searchLayoutNavLabels"],
  ["layout-history", "settings.searchLayoutHistory"],
  ["experience-mode", "settings.searchExperienceMode"],
  ["language-pick", "settings.searchLanguagePick"],
  ["default-model", "settings.searchDefaultModel"],
  ["default-approval", "settings.approvalSearch"],
  ["default-execution", "settings.searchDefaultExecution"],
  ["param-wall-seconds", "settings.searchParamWallSeconds"],
  ["param-cost-limit", "settings.searchParamCostLimit"],
  ["param-evidence", "settings.searchParamEvidence"],
  ["knowledge-store-root", "settings.searchKnowledgeStoreRoot"],
]);

function keywords(label: HTMLLabelElement): string {
  const key = settingAliases.get(label.control?.id ?? "");
  return key ? `${t(key)} ${inEnglish(key)}` : "";
}

export function mountSectionFilter(body: HTMLElement, initial: SectionFilterWords, changed: () => void): SectionFilter {
  let words = initial;
  const input = document.createElement("input");
  input.type = "search";
  input.className = "view-filter";
  input.autocomplete = "off";
  input.spellcheck = false;
  const empty = document.createElement("p");
  empty.className = "view-filter-empty muted";
  empty.setAttribute("role", "status");
  empty.hidden = true;
  // Last, where it disturbs nothing: when it shows, every section above it is filtered out.
  body.append(empty);
  // Whether each section was open before a search opened it, so clearing puts it back.
  const wasOpen = new Map<HTMLDetailsElement, boolean>();
  const innerWasOpen = new Map<HTMLDetailsElement, boolean>();
  /*
   * And within a section that matches, the collapsed items that match, where some do and some do not.
   *
   * Settings' "Advanced runtime settings" holds nine diagnostics, each collapsed: "routing" opened the
   * section and left the Routing one closed among the other eight (2026-10-01). Those that match are
   * opened and the rest set aside, and clearing puts each back as it was.
   */
  const nested = (item: HTMLElement, section: HTMLElement): boolean => {
    for (let at = item.parentElement; at && at !== section; at = at.parentElement) if (isDetails(at)) return true;
    return false;
  };
  const narrowWithin = (section: HTMLElement, terms: readonly string[]): void => {
    // The first level of collapsed items only: one inside another goes with the one holding it.
    const items = [...section.querySelectorAll<HTMLDetailsElement>("details")].filter((item) => item !== section && !nested(item, section));
    const hits = terms.length === 0 ? [] : items.filter((item) => terms.every((term) => (item.textContent?.toLocaleLowerCase() ?? "").includes(term)));
    const narrow = hits.length > 0 && hits.length < items.length;
    for (const item of items) {
      const out = narrow && !hits.includes(item);
      if (out && item.dataset["filteredOut"] !== "true") item.dataset["filteredOut"] = "true";
      else if (!out && "filteredOut" in item.dataset) delete item.dataset["filteredOut"];
      if (narrow && !out) {
        if (!innerWasOpen.has(item)) innerWasOpen.set(item, item.open);
        if (!item.open) item.open = true;
      } else if (innerWasOpen.has(item)) {
        const open = innerWasOpen.get(item)!;
        if (item.open !== open) item.open = open;
        innerWasOpen.delete(item);
      }
    }
  };

  const apply = (): void => {
    const query = input.value.trim();
    const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const node of [...body.children]) {
      if (node === empty || !("dataset" in node)) continue;
      const child = node as HTMLElement;
      const labels = [...child.querySelectorAll<HTMLLabelElement>("label")];
      const text = terms.length ? `${child.textContent ?? ""} ${labels.map(keywords).join(" ")}`.toLocaleLowerCase() : "";
      const match = terms.every((term) => text.includes(term));
      for (const label of labels) {
        const direct = match && terms.length > 0 && terms.every(term =>
          `${label.textContent ?? ""} ${keywords(label)}`.toLocaleLowerCase().includes(term));
        if (direct && label.dataset["settingMatch"] !== "true") label.dataset["settingMatch"] = "true";
        else if (!direct && "settingMatch" in label.dataset) delete label.dataset["settingMatch"];
      }
      const out = terms.length > 0 && !match;
      if (out && child.dataset["filteredOut"] !== "true") child.dataset["filteredOut"] = "true";
      else if (!out && "filteredOut" in child.dataset) delete child.dataset["filteredOut"];
      if (isDetails(child)) {
        if (terms.length > 0 && match) {
          if (!wasOpen.has(child)) wasOpen.set(child, child.open);
          if (!child.open) child.open = true;
        } else if (terms.length === 0 && wasOpen.has(child)) {
          const open = wasOpen.get(child)!;
          if (child.open !== open) child.open = open;
          wasOpen.delete(child);
        }
      }
      narrowWithin(child, terms.length > 0 && match ? terms : []);
      if (match && !child.hidden) shown++;
    }
    const said = terms.length > 0 && shown === 0 ? words.none(query) : "";
    /*
     * Everything is written only when it changes. The page watches its sections for changes and filters
     * again when it sees one, and setting even an unchanged attribute is a change it sees: \`hidden\` set
     * to the value it had looped the filter on itself until the window stopped answering.
     */
    if (empty.hidden !== (said === "")) empty.hidden = said === "";
    if (empty.textContent !== said) empty.textContent = said;
    changed();
  };
  const relabel = (next: SectionFilterWords): void => {
    words = next;
    input.placeholder = next.label;
    input.setAttribute("aria-label", next.label);
    if (input.value.trim()) apply();
  };
  relabel(initial);
  const clear = (): void => {
    if (!input.value) return;
    input.value = "";
    apply();
    body.scrollTop = 0;
  };
  const firstMatch = (): HTMLElement | null => {
    for (const label of body.querySelectorAll<HTMLLabelElement>("label")) {
      if (!label.dataset["settingMatch"] || !label.control || label.control.matches(":disabled") || !label.control.getClientRects().length) continue;
      return label.control;
    }
    for (const item of body.querySelectorAll<HTMLElement>("summary, select, input, button, textarea")) {
      if (item.getClientRects().length && !item.matches(":disabled")) return item;
    }
    return null;
  };
  input.addEventListener("input", () => {
    apply();
    body.scrollTop = 0;
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || !input.value) return;
    if (event.key === "Enter" || event.key === "ArrowDown") {
      event.preventDefault();
      firstMatch()?.focus();
      return;
    }
    if (event.key !== "Escape") return;
    // Escape clears the search first; a second Escape is the page's again.
    event.preventDefault();
    event.stopPropagation();
    clear();
  });

  return {
    element: input,
    apply: () => { if (input.value.trim()) apply(); },
    clear,
    relabel,
    destroy() {
      input.value = "";
      apply();
      empty.remove();
      input.remove();
    },
  };
}
