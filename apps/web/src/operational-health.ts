/** Read-only service facts. A readable workbench is not evidence that durable writes work. */
import { t } from "./i18n.js";
export interface OperationalHealth {
  history: "ready" | "degraded" | "unchecked";
  submission: "ready" | "blocked" | "unchecked";
  message: string;
  code: string | null;
  action: "none" | "retry" | "repair_history" | "replay_events";
  checkedAt: string | null;
  cursorEpoch: string | null;
}
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;

export function readOperationalHealth(raw: unknown): OperationalHealth {
  const root = object(raw), history = object(root["history"]), submission = object(root["submission"]);
  const supported = root["schema_version"] === "1.0.0";
  const state = supported && ["ready", "degraded", "unchecked"].includes(typeof history["state"] === "string" ? history["state"] : "")
    ? history["state"] as OperationalHealth["history"] : "unchecked";
  const readiness = supported && ["ready", "blocked"].includes(typeof submission["state"] === "string" ? submission["state"] : "")
    ? submission["state"] as "ready" | "blocked" : "unchecked";
  const action = history["recovery_action"];
  return {
    history: state,
    submission: state === "degraded" ? "blocked" : readiness,
    message: supported ? text(history["message"]) ?? text(submission["because"]) ?? "History health was not reported." : "History health was not reported by this connection.",
    code: text(history["code"]),
    action: supported && ["none", "retry", "repair_history", "replay_events"].includes(typeof action === "string" ? action : "") ? action as OperationalHealth["action"] : "none",
    checkedAt: supported ? text(root["checked_at"]) : null,
    cursorEpoch: supported ? text(history["cursor_epoch"]) : null,
  };
}

export function connectionSummary(reachable: boolean, where: string, health: OperationalHealth, timeout = false): string {
  where = where.trim() || "this workspace (address not reported)";
  if (!reachable) return timeout
    ? t("settings.theWorkbenchAtDidNot", { where })
    // What would end it, not only where to look: opening the app before starting the daemon is the
    // ordinary way to arrive here, and the Connection details below say nothing about starting one.
    : t("settings.notConnectedStartTheDaemon", { where });
  if (health.history === "degraded" || health.submission === "blocked") return t("settings.connectedToChatSubmissionIs", { where });
  if (health.history === "ready" && health.submission === "ready") return t("settings.connectedToChatHistoryAnd", { where });
  return t("settings.connectedToDurableChatHealth", { where });
}

export function publicError(message: string): string {
  if (/event.?history|event log|events\.jsonl|out of sequence/i.test(message)) return t("settings.chatHistoryNeedsAttentionYour");
  // Keep internal paths available in expanded diagnostics, rather than in the main user action.
  if (/(?:\/Users\/|\/private\/|\/home\/|[A-Za-z]:\\)/.test(message)) return t("settings.thisOperationCouldNotFinish");
  return message;
}

export function submissionNotice(raw: unknown): string | null {
  const value = object(raw);
  if (value["state"] !== "failed") return null;
  const message = publicError(text(value["message"]) ?? t("settings.theLastSubmissionFailed"));
  return value["run_id"] == null
    ? t("settings.lastSubmissionWasNotAccepted", { message })
    : t("settings.theSubmittedRunFailed", { message });
}

export function recoveryAdvice(health: OperationalHealth): string {
  if (health.action === "repair_history") return t("settings.theRuntimeNeedsToRepair");
  if (health.action === "replay_events") return t("settings.theRuntimeChangedItsEvent");
  if (health.action === "retry") return t("settings.recheckTheConnectionReviewThis");
  return health.history === "unchecked" ? t("settings.thisConnectionHasNotPublished") : t("settings.readinessAndTeamWorkspace");
}
