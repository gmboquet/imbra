import { t } from "./i18n.js";

/**
 * A Retire control for a stored fact, wherever one is offered: a Facts row, the correction editor,
 * the graph's card.
 *
 * Two presses, not a `confirm()`: a Tauri webview does not implement `window.confirm`, so a dialog
 * never appeared and the button did nothing. The first press arms the control and the second retires
 * the fact. The armed fact is held by the application (`armedRetire`), keyed by the fact rather than
 * the button, so a list that shifts under the pointer can only ever arm a different fact, never
 * retire one nobody looked at; and every control for that fact shows it armed, wherever it is.
 *
 * `data-retire-claim` rather than Settings' old `data-delete`, because those were bound after every
 * render to whatever the page held; these are handled by delegation, once.
 */
export function retireControl(id: string, names: string, armed: boolean, warning: string | null): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary claim-retire";
  button.dataset["retireClaim"] = id;
  // What it retires, kept on the control so its name can be rebuilt as it arms and disarms.
  button.dataset["retires"] = names;
  // On the control itself, where somebody is about to act: other facts rest on this one.
  if (warning) button.dataset["warning"] = warning;
  dressRetire(button, armed);
  return button;
}

/** Say on a Retire control whether the next press is the one that retires. */
export function dressRetire(button: HTMLElement, armed: boolean): void {
  const warning = button.dataset["warning"] ?? null;
  const names = button.dataset["retires"] ?? button.dataset["retireClaim"] ?? "";
  button.textContent = armed
    ? (warning ? t("app.retireAnywayClickAgain") : t("app.confirmRetireClickAgain"))
    : t("app.retire2");
  // The accessible name follows the visible one: armed, the next press is the destructive one, and
  // somebody moving by keyboard is the person who most needs to be told.
  button.setAttribute("aria-label", armed ? `${button.textContent} — ${names}` : t("app.retire", { retires: names }));
  button.title = armed ? warning ?? t("app.itStopsInformingAnswersThe") : "";
  if (armed) button.dataset["armed"] = "true";
  else delete button.dataset["armed"];
}
