import type { InteractionEntry } from "./interaction-model.js";
import { t } from "./i18n.js";

export interface InteractionViewOptions {
  maxEntries: number;
  focusEventID?: string | null;
}

const defaultOptions: InteractionViewOptions = {
  maxEntries: 1_000,
};

export class InteractionViewError extends Error {}

/** Present an immutable event projection without reconstructing a provider transcript. */
export function renderInteractionView(
  container: HTMLElement,
  entries: readonly InteractionEntry[],
  options: Partial<InteractionViewOptions> = {},
): void {
  const policy = { ...defaultOptions, ...options };
  if (!Number.isSafeInteger(policy.maxEntries) || policy.maxEntries <= 0) {
    throw new InteractionViewError("interaction maxEntries must be a positive safe integer");
  }
  const list = document.createElement("ol");
  list.className = "interaction-timeline";
  list.setAttribute("aria-label", t("chat.immutableActivity"));
  const selected = entries.slice(-policy.maxEntries);
  for (const entry of selected) {
    const row = document.createElement("li");
    row.id = `interaction-${CSS.escape(entry.eventID)}`;
    row.dataset.eventId = entry.eventID;
    row.dataset.revision = String(entry.revision);
    row.tabIndex = entry.eventID === policy.focusEventID ? 0 : -1;

    const heading = document.createElement("strong");
    heading.textContent = entry.kind;
    const summary = document.createElement("p");
    summary.textContent = entry.summary;
    const metadata = document.createElement("span");
    metadata.className = "muted";
    metadata.textContent =
      t("chat.sequenceRevision", { sequence: entry.sequence, revision: entry.revision, occurredAt: entry.occurredAt });
    row.append(heading, summary, metadata);
    list.append(row);
  }
  if (entries.length > selected.length) {
    const omitted = document.createElement("p");
    omitted.className = "muted";
    omitted.textContent = t("chat.earlierEventsOmitted", { value: entries.length - selected.length });
    container.replaceChildren(omitted, list);
  } else {
    container.replaceChildren(list);
  }
  if (policy.focusEventID) {
    list.querySelector<HTMLElement>(
      `[data-event-id="${CSS.escape(policy.focusEventID)}"]`,
    )?.focus({ preventScroll: true });
  }
}
