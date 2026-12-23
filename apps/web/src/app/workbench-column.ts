import { readStored as readProjectStore, writeStored as writeProjectStore } from "../project-store.js";
import { t } from "../i18n.js";
import { install, WorkbenchApp } from "./core.js";

/*
 * The workbench beside the conversation (expert view): showing it, sizing it and revealing a panel
 * in it.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    workbenchWidth(): number;
    revealPanel(type: string, params?: Record<string, unknown>): void;
    showWorkbench(visible: boolean, remember?: boolean): void;
    wireWorkbenchColumn(): void;
  }
}

install({
  /* ------------------------------------------------------------------- the workbench column */

  /**
   * How wide the workbench is, and whether it is there at all.
   *
   * Per machine rather than per workspace: this is a statement about the screen somebody is sitting
   * at, not about the run they are reading, and carrying it between runs is the point.
   */
  workbenchWidth(): number {
    const held = Number(readProjectStore("imbra.app:workbench-width") ?? "");
    return Number.isFinite(held) && held >= 22 && held <= 78 ? held : 52;
  },

  /**
   * Open projects on the full Research canvas and attached files alongside their conversation.
   * Other results follow the active research layout. Planning panels open maximised within the dock.
   */
  revealPanel(type: string, params?: Record<string, unknown>): void {
    this.showWorkbench(true);
    const planning = WorkbenchApp.PLANNING_PANELS.has(type);
    this.root.querySelector<HTMLElement>("#workbench-column")?.classList.toggle("is-file-preview", type === "file-preview");
    // A narrow conversation has no side pane. Put the requested panel on
    // the research canvas, including when no question has been submitted.
    const narrow = typeof window !== "undefined" && window.matchMedia?.("(max-width: 1000px)")?.matches;
    if (narrow || type === "project") {
      this.showView("research", false);
      // Simple mode shows the column only for a planning panel; a project opened from the chat's
      // banner or a tracked plan is one, and without this the reveal did nothing visible there.
      if (!narrow && this.experienceMode === "simple") this.root.querySelector<HTMLElement>("#workbench-column")?.classList.add("is-planning-visible");
    } else if (planning) {
      this.showView("messenger", false);
      this.root.querySelector<HTMLElement>("#workbench-column")?.classList.add("is-planning-visible");
    } else if (this.experienceMode === "simple" || this.workspaceLayout?.splitResearch) {
      this.showView("research", false);
    }
    // Maximised, not merely focused: a project is not a link to "whatever else this dock has open" —
    // evidence, a store, a map somebody left docked from unrelated work. Left to `dock.revealType`'s own
    // doc comment for why that distinction is the whole point of the flag.
    this.researchRecordLoader?.showWorkspace();
    this.workbench?.reveal(type, params, { maximise: planning });
  },

  showWorkbench(visible: boolean, remember = true): void {
    const column = this.root.querySelector<HTMLElement>("#workbench-column");
    const divider = this.root.querySelector<HTMLElement>("#workbench-divider");
    const toggle = this.root.querySelector<HTMLButtonElement>("#workbench-toggle");
    if (!column || !divider || !toggle) return;
    column.classList.toggle("is-hidden", !visible);
    // Simple mode's own reason to show this column at all — see `revealPanel` — stops applying once the
    // reader has asked to hide it; otherwise a higher-specificity CSS rule kept it on screen regardless.
    if (!visible) column.classList.remove("is-planning-visible", "is-file-preview");
    divider.hidden = !visible;
    toggle.textContent = visible ? t("app.hide") : t("app.show");
    toggle.setAttribute("aria-expanded", String(visible));
    if (remember) writeProjectStore("imbra.app:workbench-open", visible ? "yes" : "no");
    if (visible) {
      column.style.flexBasis = `${this.workbenchWidth()}%`;
      void this.loadResearchRun();
    }
  },

  /**
   * The divider between the conversation and the workbench.
   *
   * A drag and a pair of arrow keys, because a split somebody cannot move is a split somebody has to
   * live with — and which of the two halves matters more changes with what they are doing. Pointer
   * capture rather than window listeners: a drag that leaves the element still belongs to it, and
   * releasing outside the window must not leave the page in a dragging state for ever.
   */
  wireWorkbenchColumn(): void {
    const column = this.root.querySelector<HTMLElement>("#workbench-column");
    const divider = this.root.querySelector<HTMLElement>("#workbench-divider");
    const toggle = this.root.querySelector<HTMLButtonElement>("#workbench-toggle");
    const shell = this.root.querySelector<HTMLElement>("#panel-messenger");
    if (!column || !divider || !toggle || !shell) return;

    toggle.addEventListener("click", () => {
      const showing = toggle.getAttribute("aria-expanded") === "true";
      this.showWorkbench(!showing);
      this.announce(showing ? "Workbench hidden." : "Workbench shown.");
    });

    const setWidth = (percent: number): void => {
      // Clamped so neither half can be dragged away entirely: a conversation with no composer and a
      // workbench with no panels are both states nobody can get out of by dragging.
      const clamped = Math.max(22, Math.min(78, percent));
      column.style.flexBasis = `${clamped}%`;
      writeProjectStore("imbra.app:workbench-width", String(Math.round(clamped)));
    };

    /*
     * A flag of our own, and capture as a courtesy on top of it.
     *
     * Keying the move handler off `hasPointerCapture` alone makes the drag depend on capture having
     * been granted, and `setPointerCapture` throws outright for a pointer id the browser does not
     * recognise — so one exception in `pointerdown` left a divider that looked draggable and was not.
     * The flag is what decides; capture is what keeps the pointer's events coming when it leaves the
     * six-pixel strip, which is most of a drag.
     */
    let dragging = false;
    divider.addEventListener("pointerdown", (event) => {
      dragging = true;
      try {
        divider.setPointerCapture(event.pointerId);
      } catch {
        /* Without capture the drag still works while the pointer stays over the divider. */
      }
      divider.classList.add("is-dragging");
      event.preventDefault();
    });
    divider.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      const box = shell.getBoundingClientRect();
      if (box.width <= 0) return;
      setWidth(((box.right - event.clientX) / box.width) * 100);
    });
    const release = (event: PointerEvent): void => {
      dragging = false;
      try {
        if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
      } catch {
        /* Nothing to release. */
      }
      divider.classList.remove("is-dragging");
    };
    divider.addEventListener("pointerup", release);
    divider.addEventListener("pointercancel", release);
    // A pointer that left the window without a `pointerup` must not leave the page dragging for ever.
    divider.addEventListener("lostpointercapture", () => {
      dragging = false;
      divider.classList.remove("is-dragging");
    });

    divider.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const now = Number.parseFloat(column.style.flexBasis) || this.workbenchWidth();
      setWidth(now + (event.key === "ArrowLeft" ? 4 : -4));
    });

    // Opens by default. Somebody who has hidden it keeps it hidden; somebody arriving for the first
    // time should not have to discover that the panels exist.
    this.showWorkbench(this.experienceMode === "expert" && readProjectStore("imbra.app:workbench-open") !== "no", false);
  },
});
