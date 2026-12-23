import { publicConnection, modelBadges, type PublicConnection } from "./connections.js";
import { t } from "./i18n.js";
export interface ModelConnectionReceipt { runId: string; connection: PublicConnection | null; recordedEvent?: { id: string; streamId: string; sequence: number }; }
/** An immutable submitted configuration. Never resolve historical rows from today's catalog. */
export function modelConnectionReceipt(value: unknown, runId: string, recordedEvent?: ModelConnectionReceipt["recordedEvent"]): ModelConnectionReceipt | null {
  if (value === undefined || value === null) return null;
  let connection: PublicConnection | null = null;
  try { connection = publicConnection(value); if (connection.category !== "model") connection = null; } catch { /* An unreadable receipt stays visibly unavailable. */ }
  return { runId, connection, ...(recordedEvent ? { recordedEvent } : {}) };
}
export function renderModelConnectionReceipt(receipt: ModelConnectionReceipt): HTMLElement {
  const box = document.createElement("section"); box.className = "model-connection-receipt";
  const append = (tag: "h4" | "p" | "pre", text: string) => { const node = document.createElement(tag); node.textContent = text; box.append(node); };
  append("h4", t("settings.submittedModelConnection"));
  const row = receipt.connection;
  if (!row) { append("p", t("settings.theRecordedConnectionCouldNot")); return box; }
  append("p", (row.local ? t("settings.revisionThisMachine", { label: row.label, revision: row.revision }) : t("settings.revisionRemote", { label: row.label, revision: row.revision })));
  append("p", t("settings.servingModel", { value: row.model ?? t("settings.notRecorded") }));
  append("p", t("settings.run", { runId: receipt.runId }));
  append("p", t("settings.theseAreTheSettingsSubmitted"));
  const details = document.createElement("details"), summary = document.createElement("summary"); summary.textContent = t("settings.recordedConnectionSettings");
  details.dataset["disclosureKey"] = "model-connection-settings";
  const text = document.createElement("pre"); text.textContent = JSON.stringify({ connection_id: row.connection_id, revision: row.revision, protocol: row.protocol, endpoint: row.endpoint, model: row.model, local: row.local, capabilities: row.capabilities, labels: modelBadges(row), ...(receipt.recordedEvent ? { recorded_event: receipt.recordedEvent } : {}) }, null, 2);
  details.append(summary, text); box.append(details); return box;
}
