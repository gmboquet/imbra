/**
 * A menu that opens on a row.
 *
 * Built rather than borrowed because the shell cannot supply one. A Tauri webview implements no
 * `WKUIDelegate`, so `alert`, `confirm` and `prompt` are silent no-ops there — the call returns falsy
 * and the gesture appears to have been refused. Every prompt-shaped step in here is therefore an
 * input in the menu itself, and every destructive one is a second press on the same control, which is
 * the pattern the retire button already settled on.
 *
 * Three ways in, on purpose. Right-click is what a person tries first and is invisible to everybody
 * who does not know it is there; a visible `⋯` says the menu exists; and the keyboard reaches the
 * same control because the rows already announce themselves as buttons and a menu only they can open
 * would make the list worse for the people it is already hardest for.
 */

import { t } from "./i18n.js";
export class RowMenuError extends Error {}

export interface MenuItem {
  /** What the item says. */
  label: string;
  /** Absent for a plain item. `checkbox` shows and toggles a state without closing the menu. */
  kind?: "checkbox" | "danger";
  checked?: boolean;
  /** Shown under the label. For a `danger` item this is what the second press will do. */
  detail?: string;
  disabled?: boolean;
  /** Why it is disabled, said rather than left for the reader to guess. */
  because?: string;
  /** Return false to keep the menu open — a checkbox that stays open so several can be ticked. */
  run: () => void | boolean;
}

export interface MenuSection {
  /** Absent for the first, unlabelled group. */
  title?: string;
  items: MenuItem[];
  /**
   * An input at the foot of the section: type, press Enter, and the value arrives here.
   *
   * `value` pre-fills it, which is what makes renaming one step. A rename that starts from an empty
   * box asks somebody to retype a title they only wanted to correct a word of.
   */
  entry?: { placeholder: string; label: string; value?: string; run: (value: string) => void };
}

let open: { element: HTMLElement; onClose: () => void } | null = null;

/** Close whatever is open. Safe to call when nothing is. */
export function closeRowMenu(): void {
  if (!open) return;
  const { element, onClose } = open;
  open = null;
  element.remove();
  onClose();
}

const focusables = (menu: HTMLElement): HTMLElement[] =>
  [...menu.querySelectorAll<HTMLElement>("button:not([disabled]), input")];

/**
 * Open a menu at a point, anchored so it stays on screen.
 *
 * `returnFocus` is the control that opened it. Focus goes back there on close, because a menu that
 * drops focus to the document leaves a keyboard reader at the top of the page having just acted on a
 * row halfway down it.
 */
export function openRowMenu(
  sections: readonly MenuSection[],
  at: { x: number; y: number },
  returnFocus: HTMLElement | null,
  label = "Conversation actions",
): void {
  closeRowMenu();

  const menu = document.createElement("div");
  menu.className = "row-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", label);
  menu.tabIndex = -1;

  // Which danger item is armed, keyed by its label rather than by the button — the menu rebuilds
  // nothing, but keying by identity is what stopped the retire button destroying the wrong row.
  let armed: string | null = null;

  for (const [index, section] of sections.entries()) {
    if (index > 0 || section.title) {
      const heading = document.createElement("p");
      heading.className = "row-menu-heading";
      heading.textContent = section.title ?? "";
      if (!section.title) heading.setAttribute("aria-hidden", "true");
      menu.append(heading);
    }
    for (const item of section.items) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "row-menu-item";
      button.setAttribute("role", item.kind === "checkbox" ? "menuitemcheckbox" : "menuitem");
      if (item.kind === "checkbox") button.setAttribute("aria-checked", String(item.checked === true));
      if (item.kind === "danger") button.dataset["danger"] = "true";
      button.disabled = item.disabled === true;

      const text = document.createElement("span");
      text.className = "row-menu-label";
      text.textContent = item.label;
      button.append(text);

      // The reason a thing cannot be done, where the thing is. A greyed item with no explanation is
      // the same as no item at all, except that it also looks like a defect.
      const detail = item.disabled ? item.because : item.detail;
      if (detail) {
        const note = document.createElement("small");
        note.className = "row-menu-detail";
        note.textContent = detail;
        button.append(note);
      }

      button.addEventListener("click", () => {
        if (item.disabled) return;
        if (item.kind === "danger" && armed !== item.label) {
          /*
           * The confirmation is the control. Not a `confirm()`, which this shell never shows, and not
           * a modal, which would be a second thing to dismiss for a menu that closes on its own.
           */
          armed = item.label;
          text.textContent = t("chat.pressAgain", { label: item.label });
          button.dataset["armed"] = "true";
          for (const other of menu.querySelectorAll<HTMLElement>("[data-armed]")) {
            if (other !== button) delete other.dataset["armed"];
          }
          return;
        }
        const keepOpen = item.run() === false;
        if (!keepOpen) closeRowMenu();
      });
      menu.append(button);
    }

    if (section.entry) {
      const field = document.createElement("input");
      field.className = "row-menu-entry";
      field.type = "text";
      field.placeholder = section.entry.placeholder;
      field.setAttribute("aria-label", section.entry.label);
      field.value = section.entry.value ?? "";
      field.maxLength = 120;
      const entry = section.entry;
      field.addEventListener("keydown", (event) => {
        // Stopped here so the menu's own Escape-to-close and arrow keys do not fight the field.
        if (event.key === "Escape") {
          event.stopPropagation();
          closeRowMenu();
          return;
        }
        if (event.key !== "Enter") return;
        event.preventDefault();
        const value = field.value.trim();
        if (!value) return;
        field.value = "";
        entry.run(value);
      });
      menu.append(field);
    }
  }

  // Said on the control that opened it, so a screen reader announces a menu that is showing rather
  // than one that merely exists, and the trigger can stay visible while it is open.
  returnFocus?.setAttribute("aria-expanded", "true");

  document.body.append(menu);

  /*
   * Placed after measuring, because a menu opened near the bottom of a tall list would otherwise open
   * downwards off the screen — which is exactly where the oldest conversations are.
   */
  menu.style.visibility = "hidden";
  menu.style.left = "0px";
  menu.style.top = "0px";
  const size = menu.getBoundingClientRect();
  const margin = 8;
  const x = Math.max(margin, Math.min(at.x, window.innerWidth - size.width - margin));
  const y = Math.max(margin, Math.min(at.y, window.innerHeight - size.height - margin));
  menu.style.left = `${Math.round(x)}px`;
  menu.style.top = `${Math.round(y)}px`;
  menu.style.visibility = "";

  const dismiss = (event: Event): void => {
    if (!menu.contains(event.target as Node)) closeRowMenu();
  };
  /*
   * A wheel over the page closes the menu, because the row it is anchored to is about to move. A wheel
   * over the menu is somebody scrolling it: with twenty topics the menu is taller than it is allowed to
   * be, Archive and Delete sit below the fold, and closing on every wheel put them out of reach of a
   * mouse wheel or a trackpad entirely.
   */
  const onWheel = (event: Event): void => {
    if (!menu.contains(event.target as Node)) closeRowMenu();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeRowMenu();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Tab") return;
    const items = focusables(menu);
    if (items.length === 0) return;
    const here = items.indexOf(document.activeElement as HTMLElement);
    const step = event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey) ? -1 : 1;
    event.preventDefault();
    // Wrapping, so Tab cannot walk out of an open menu into the page behind it.
    items[(here + step + items.length) % items.length]?.focus();
  };
  // Capture, so a click on a control that re-renders the list still closes this first.
  document.addEventListener("pointerdown", dismiss, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", closeRowMenu);
  // Not `blur`: a menu that closed whenever the window lost focus would close on every screenshot,
  // every notification, and every switch to the terminal the person is copying a name out of.
  window.addEventListener("wheel", onWheel, { passive: true });

  open = {
    element: menu,
    onClose: () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", closeRowMenu);
      window.removeEventListener("wheel", onWheel);
      returnFocus?.setAttribute("aria-expanded", "false");
      // Only if it is still on the page. A delete removes the row the trigger lived on, and focusing
      // a detached node drops focus to the document — which is the top of the page, for somebody who
      // was halfway down a list.
      if (returnFocus?.isConnected) returnFocus.focus();
    },
  };

  focusables(menu)[0]?.focus();
}
