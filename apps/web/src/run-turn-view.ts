import { t } from "./i18n.js";
import { renderInline } from "./messenger-view.js";
import type { RunTurn } from "./run-turn.js";

/*
 * A chat's turn, shown read-only, for a fact remembered from a chat this window keeps no copy of.
 * The turn itself, and how it is read off the daemon's answer, is in `run-turn.ts`.
 */

const when = (at: string): string => {
  const parsed = Date.parse(at);
  return Number.isNaN(parsed) ? at : new Date(parsed).toLocaleString();
};

/**
 * Show a turn over whatever is on screen, read-only, until it is closed.
 *
 * One at a time: a second turn replaces the first rather than stacking. Escape and the close button
 * both put focus back where it was.
 */
export function showRunTurn(root: HTMLElement, turn: RunTurn): HTMLElement {
  const before = (globalThis.document?.activeElement ?? null) as HTMLElement | null;
  const existing = root.querySelector<HTMLElement>(".run-turn");
  const panel = existing ?? document.createElement("aside");
  panel.className = "run-turn";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "false");
  panel.setAttribute("aria-label", t("info.turnLabel"));
  panel.hidden = false;

  const heading = document.createElement("div");
  heading.className = "run-turn-heading";
  const title = document.createElement("h3");
  title.textContent = t("info.chatLabel", { run: turn.runId.replace(/^run-/, "").slice(0, 8) });
  const close = document.createElement("button");
  close.type = "button";
  close.className = "info-card-close";
  close.textContent = "×";
  close.setAttribute("aria-label", t("info.close"));
  heading.append(title, close);

  const note = document.createElement("p");
  note.className = "muted run-turn-note";
  note.textContent = t("info.turnReadOnly");

  const asked = document.createElement("h4");
  asked.textContent = t("info.turnAsked");
  const question = document.createElement("p");
  question.className = "run-turn-asked";
  question.textContent = turn.objective ?? t("info.turnNoObjective");

  const answered = document.createElement("h4");
  const incomplete = turn.outcome && turn.outcome !== "done";
  answered.textContent = incomplete
    ? t(turn.reply ? "journey.partialWork" : "journey.noAnswer")
    : t(turn.outcome !== "done" || !turn.reply ? "journey.recordedWork" : "info.turnAnswered");
  const meta = document.createElement("p");
  meta.className = "muted run-turn-meta";
  meta.textContent = [turn.model ? t("info.turnModel", { model: turn.model }) : null, turn.at ? when(turn.at) : null]
    .filter((part): part is string => part !== null).join(" · ");
  // The reply as the chat draws a model's prose: text nodes and emphasis, never markup.
  const reply = document.createElement("div");
  reply.className = "run-turn-reply";
  if (turn.reply) renderInline(reply, turn.reply);
  else reply.textContent = t("info.turnNoReply");

  panel.replaceChildren(heading, note, asked, question, answered, ...(meta.textContent ? [meta] : []), reply);
  const dismiss = (): void => {
    panel.hidden = true;
    before?.focus?.();
  };
  close.addEventListener("click", dismiss);
  if (!existing) {
    panel.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Escape") panel.querySelector<HTMLButtonElement>(".info-card-close")?.click();
    });
    root.append(panel);
  }
  close.focus();
  return panel;
}
