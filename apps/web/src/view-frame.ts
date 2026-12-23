import { createSash, type Sash } from "./sash.js";
import { iconButton, nameButton } from "./icons.js";
import { browserPreferences } from "./experience.js";
import { mountSectionFilter, type SectionFilter, type SectionFilterWords } from "./section-filter.js";

/**
 * The frame a top-level view is drawn in: a title bar, and a body that scrolls under it.
 *
 * Each view wrote its own top: a large heading, sometimes a paragraph saying what the page is for,
 * sometimes a row of buttons, all of which scrolled away with the page. Framed, every view has the
 * same bar -- its name, its one-line purpose, its own actions on the right -- and the page scrolls
 * beneath it. A long page (Settings, the Library, Team, Resources) also gets an outline beside it: the
 * page's sections by name, the one being read marked, each a click away, in a list that can be
 * resized or put away like an editor's side bar.
 *
 * The frame moves the view's own elements rather than rebuilding them, so everything that finds them
 * by id keeps finding them. Anything added to the view later lands in the body, wherever its author
 * put it.
 */
export interface ViewHeader {
  element: HTMLElement;
  title: HTMLElement;
  actions: HTMLElement;
}

export interface ViewFrame {
  header: ViewHeader;
  body: HTMLElement;
  /** The page's search box, when it has one. */
  filter: SectionFilter | null;
  /** Re-read the page's sections into its outline. */
  refresh(): void;
  /** Rename the outline's own controls after a language change. */
  relabel(words: OutlineWords): void;
  destroy(): void;
}

export interface OutlineWords {
  outline: string;
  resize: string;
  show: string;
  hide: string;
}

export interface ViewFrameOptions {
  /** Draw an outline of the page's sections beside it, remembered under this key. */
  outline?: { storageKey: string; words: OutlineWords };
  /** The page's own row of actions (a selector within it), moved to the right of the title bar. */
  actions?: string;
  /** A box in the title bar that narrows the page to the sections mentioning what is typed. */
  filter?: SectionFilterWords;
}

/** Put a view's heading, and its introduction if it has one, into a title bar. */
export function adoptViewHeader(panel: HTMLElement, extraClass = ""): ViewHeader | null {
  const held = panel.querySelector<HTMLElement>(":scope > .view-header");
  if (held) {
    return { element: held, title: held.querySelector<HTMLElement>("h2") ?? held, actions: held.querySelector<HTMLElement>(":scope > .view-actions") ?? held };
  }
  const title = panel.querySelector<HTMLElement>(":scope > h2");
  if (!title) return null;
  const header = document.createElement("header");
  header.className = `view-header ${extraClass}`.trim();
  title.before(header);
  header.append(title);
  // One line saying what the view is for belongs beside its name, not in a paragraph of its own.
  const intro = panel.querySelector<HTMLElement>(":scope > p.workspace-intro");
  if (intro) {
    intro.classList.add("view-subtitle");
    header.append(intro);
  }
  const actions = document.createElement("div");
  actions.className = "view-actions";
  header.append(actions);
  return { element: header, title, actions };
}

/** A section's name, from its first heading or the summary that opens it. */
function sectionTitle(section: HTMLElement): string {
  const heading = section.matches("details") ? section.querySelector(":scope > summary") : section.querySelector("h3, summary");
  return heading?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

/**
 * The sections a framed page lists in its outline, with their titles, for anything else that goes to
 * one -- the command palette offers each as a place to go. Hidden sections are left out; a section a
 * stylesheet hides can only be told apart while the page is showing, which the outline handles itself.
 */
export function pageSections(panel: HTMLElement): Array<{ title: string; element: HTMLElement }> {
  const body = panel.querySelector<HTMLElement>(".view-body");
  if (!body) return [];
  return [...body.children].flatMap((child) => child instanceof HTMLElement && !child.hidden && sectionTitle(child) !== ""
    ? [{ title: sectionTitle(child), element: child }] : []);
}

export function mountViewFrame(panel: HTMLElement, options: ViewFrameOptions = {}): ViewFrame | null {
  const header = adoptViewHeader(panel);
  if (!header) return null;
  // Actions that belong to the whole page sit with its name, not above its first section.
  const pageActions = options.actions ? panel.querySelector<HTMLElement>(options.actions) : null;
  if (pageActions) header.actions.prepend(pageActions);
  const body = document.createElement("div");
  body.className = "view-body";
  const own = new Set<Element>([header.element]);
  const settle = (): void => {
    for (const child of [...panel.children]) if (!own.has(child)) body.append(child);
  };

  let outline: HTMLElement | null = null;
  let sash: Sash | null = null;
  let toggle: HTMLButtonElement | null = null;
  let words = options.outline?.words ?? null;
  const storage = browserPreferences();
  const hiddenKey = options.outline ? `${options.outline.storageKey}:hidden` : "";
  const readHidden = (): boolean => {
    try { return storage?.getItem(hiddenKey) === "true"; } catch { return false; }
  };
  const writeHidden = (hidden: boolean): void => {
    try { storage?.setItem(hiddenKey, String(hidden)); } catch { /* Kept for this page only. */ }
  };
  const setHidden = (hidden: boolean): void => {
    panel.dataset["outlineHidden"] = String(hidden);
    if (toggle && words) {
      nameButton(toggle, hidden ? words.show : words.hide);
      toggle.setAttribute("aria-pressed", String(!hidden));
    }
  };

  const frame = document.createElement("div");
  frame.className = "view-body-frame";
  if (options.outline) {
    const { storageKey } = options.outline;
    outline = document.createElement("nav");
    outline.className = "view-outline";
    outline.id = `${panel.id || "view"}-outline`;
    frame.append(outline, body);
    sash = createSash({
      pane: outline, edge: "right", min: 140, max: 360, initial: 200, label: words!.resize,
      storageKey: `${storageKey}:width`,
      apply: (size) => panel.style.setProperty("--outline-width", `${size}px`),
      collapse: () => { setHidden(true); writeHidden(true); },
    });
    toggle = iconButton("panelLeft", words!.hide, () => {
      const hidden = panel.dataset["outlineHidden"] !== "true";
      setHidden(hidden);
      writeHidden(hidden);
      if (!hidden) outline?.querySelector<HTMLElement>("[aria-current]")?.focus();
    }, "view-outline-toggle");
    toggle.setAttribute("aria-controls", outline.id);
    header.actions.append(toggle);
    setHidden(readHidden());
  } else {
    frame.append(body);
  }
  own.add(frame);
  header.element.after(frame);
  settle();
  panel.dataset["frame"] = options.outline ? "outline" : "page";
  const filter = options.filter ? mountSectionFilter(body, options.filter, () => later(true)) : null;
  if (filter) header.actions.prepend(filter.element);

  let sections: HTMLElement[] = [];
  let links = new Map<HTMLElement, HTMLButtonElement>();
  let chosen: HTMLElement | null = null;
  // The chosen section is as far up as the page can bring it.
  let parked = false;
  /** Where the page stood when a chosen section was parked at its foot, so only the person's own scroll lets it go. */
  let parkedAt = -1;
  const mark =(section: HTMLElement | null): void => {
    for (const [each, link] of links) {
      if (each === section) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  };
  let drawn = "";
  const draw = (): void => {
    if (!outline) return;
    // Only what is drawn: a section a stylesheet hides is as absent as one marked hidden. Whether it
    // is drawn can only be read while the view is showing.
    const showing = body.clientHeight > 0;
    const found = [...body.children].filter((child): child is HTMLElement =>
      child instanceof HTMLElement && !child.hidden && sectionTitle(child) !== "" && (!showing || child.getClientRects().length > 0));
    // Rebuilt only when the sections themselves changed, so a status line updating inside one does
    // not take focus away from somebody moving through the outline.
    const signature = found.map(sectionTitle).join("\n");
    if (signature === drawn && found.length === sections.length && found.every((each, index) => each === sections[index])) {
      follow();
      return;
    }
    drawn = signature;
    sections = found;
    const list = document.createElement("ul");
    links = new Map();
    for (const section of sections) {
      const item = document.createElement("li");
      const link = document.createElement("button");
      link.type = "button";
      link.className = "view-outline-link";
      link.textContent = sectionTitle(section);
      // A name the outline's width cuts short is said whole on hover; one that fits gets no tooltip repeating it.
      link.addEventListener("mouseenter", () => {
        if (link.scrollWidth > link.clientWidth) link.title = link.textContent ?? "";
        else link.removeAttribute("title");
      });
      link.addEventListener("click", () => {
        if (section instanceof HTMLDetailsElement) section.open = true;
        chosen = section;
        parked = false;
        mark(section);
        section.scrollIntoView({ block: "start", behavior: "smooth" });
      });
      item.append(link);
      list.append(item);
      links.set(section, link);
    }
    outline.replaceChildren(list);
    if (words) outline.setAttribute("aria-label", words.outline);
    follow();
  };
  // The section being read is the last one whose top has scrolled to the top of the body.
  const follow = (): void => {
    // A view that is not showing has no positions to read; it is followed again when it shows.
    if (!outline || sections.length === 0 || body.clientHeight === 0) return;
    const top = body.getBoundingClientRect().top + 24;
    let current: HTMLElement = sections[0]!;
    for (const section of sections) if (section.getBoundingClientRect().top <= top) current = section;
    // Scrolled as far as it goes, the last section is the one being read: those after the last to reach
    // the top never can, and scrolling down to Library's Skills kept "Watched folders" marked (2026-10-01).
    if (body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 2) current = sections[sections.length - 1]!;
    // A section chosen from the outline stays marked while the smooth scroll is still on its way, from
    // above or below, and where it is as far up as the page goes: one near the end cannot reach the top,
    // and marking whichever section's top had got there named "Appearance and layout" for a click on
    // "Model connections". Scrolling on from there follows the page again.
    if (chosen && sections.includes(chosen)) {
      const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 2;
      const arrived = Math.abs(chosen.getBoundingClientRect().top - top) <= 28;
      if (!arrived && atBottom) { parked = true; parkedAt = body.scrollTop; }
      // Still where it was parked: a form opening below grew the page, and the mark moved to the section
      // above it though nobody had scrolled (Library's "Knowledge stores" and its Query, 2026-09-30).
      if (parked && body.scrollTop === parkedAt) { mark(chosen); return; }
      if (!arrived && (!parked || atBottom)) { mark(chosen); return; }
      chosen = null;
      parked = false;
    }
    mark(current);
  };
  // At most one redraw a frame, however many changes arrive in it; a redraw also follows the scroll.
  const nextFrame = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (run: () => void) => setTimeout(run, 16) as unknown as number;
  const dropFrame = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : (id: number) => clearTimeout(id);
  let pending = 0;
  let redraw = false;
  const later = (full: boolean): void => {
    redraw ||= full;
    if (pending) return;
    pending = nextFrame(() => {
      pending = 0;
      if (redraw) { redraw = false; draw(); } else follow();
    });
  };
  const controller = new AbortController();
  body.addEventListener("scroll", () => later(false), { passive: true, signal: controller.signal });
  // Whatever is put straight into the view after it was framed belongs in its body.
  const arrivals = new MutationObserver(() => {
    if ([...panel.children].some((child) => !own.has(child))) settle();
    if (outline) later(true);
  });
  arrivals.observe(panel, { childList: true });
  // A search holds while the page changes under it: what arrives is filtered as what was there was.
  const changes = new MutationObserver(() => { filter?.apply(); if (outline) later(true); });
  changes.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"], characterData: true });
  // Shown, or resized: where the reader is has to be read again.
  const shown = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (outline) later(true); }) : null;
  shown?.observe(body);
  draw();

  return {
    header,
    body,
    filter,
    refresh: draw,
    relabel(next) {
      words = next;
      sash?.relabel(next.resize);
      setHidden(panel.dataset["outlineHidden"] === "true");
      drawn = "";
      draw();
    },
    destroy() {
      controller.abort();
      arrivals.disconnect();
      changes.disconnect();
      shown?.disconnect();
      filter?.destroy();
      sash?.destroy();
      if (pending) dropFrame(pending);
    },
  };
}
