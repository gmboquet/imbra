
import { t } from "./i18n.js";

// Chat handles approvals and Research shows execution details.
const UNAVAILABLE: ReadonlyMap<string, string> = new Map([
  ["activity", t("app.activityIsnTAvailableYet")],
]);

/** Whether a view may be opened. */
export function viewAvailable(view: string): boolean {
  return !UNAVAILABLE.has(view);
}

/** What to say about a view that may not be opened, or null when it may. */
export function unavailableBecause(view: string): string | null {
  return UNAVAILABLE.get(view) ?? null;
}
