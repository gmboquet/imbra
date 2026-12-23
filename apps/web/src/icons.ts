/**
 * The workbench's icons, by name, and the one way to make an icon button.
 *
 * Every path is drawn on the same 24-unit grid with the same stroke, so a toolbar built from these
 * reads as one set. A button made here always carries its words as its accessible name and its
 * tooltip: an icon with no name is a control nobody using a screen reader can find, and one with no
 * tooltip is a guess for everybody else.
 */
export const ICONS = {
  books: "M4 4h4v16H4zM8 4h4v16H8zM14 5l4-1 3 15-4 1z",
  flask: "M9 3h6M10 3v6L4 19q-1 2 1 2h14q2 0 1-2L14 9V3M8 14h8",
  chart: "M4 4v16h16M8 15v-4M13 15V6M18 15V9",
  terminal: "M3 5h18v14H3zM7 9l3 3-3 3M13 15h4",
  check: "M5 3h14v18H5zM8.5 12l2.5 2.5 5-5",
  pencil: "M4 20l4-1 12-12-3-3L5 16zM14 7l3 3",
  calendar: "M4 5h16v15H4zM4 10h16M8 3v4M16 3v4",
  add: "M12 5v14M5 12h14",
  chevronLeft: "M14 6l-6 6 6 6",
  chevronRight: "M10 6l6 6-6 6",
  close: "M6 6l12 12M18 6 6 18",
  history: "M4 6h16M4 12h16M4 18h10",
  maximize: "M5 5h14v14H5z",
  more: "M6 12h.01M12 12h.01M18 12h.01",
  panelLeft: "M4 5h16v14H4zM9 5v14",
  panelRight: "M4 5h16v14H4zM15 5v14",
  refresh: "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5",
  restore: "M8 8h11v11H8zM5 15V5h10",
  search: "M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14ZM20 20l-4-4",
  settings: "M4 7h9m4 0h3M4 17h3m4 0h9M13 4v6M7 14v6",
  splitRight: "M4 5h16v14H4zM12 5v14",
} as const;

export type IconName = keyof typeof ICONS;

const SVG = "http://www.w3.org/2000/svg";

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.classList.add("icon");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

/** Change what an icon button draws, keeping the button (and focus on it). */
export function setIcon(button: HTMLElement, name: IconName): void {
  const path = button.querySelector("path");
  if (path) path.setAttribute("d", ICONS[name]);
  else button.prepend(icon(name));
}

/** Name an icon button, for its tooltip and its accessible name alike. */
export function nameButton(button: HTMLElement, label: string): void {
  button.title = label;
  button.setAttribute("aria-label", label);
}

/** A small square button showing one icon, named by `label`. */
export function iconButton(name: IconName, label: string, run: (event: MouseEvent) => void, className = ""): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `tool-button ${className}`.trim();
  nameButton(button, label);
  button.append(icon(name));
  button.addEventListener("click", run);
  return button;
}
