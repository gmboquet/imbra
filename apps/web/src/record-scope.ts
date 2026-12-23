import { t } from "./i18n.js";
export interface RecordScope {
  kind: "run" | "workspace" | "mixed" | "unknown";
  workspaceID: string | null;
  runID: string | null;
  fields: Record<string, "run" | "workspace" | "unknown">;
}
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value : null;
export function readRecordScope(raw: unknown): RecordScope {
  const record = object(raw);
  const kind = ["run", "workspace", "mixed"].includes(typeof record["kind"] === "string" ? record["kind"] : "") ? record["kind"] as RecordScope["kind"] : "unknown";
  return { kind, workspaceID: text(record["workspace_id"]), runID: text(record["run_id"]), fields: Object.fromEntries(
    Object.entries(object(record["field_scopes"])).map(([key, value]) => [key, value === "run" || value === "workspace" ? value : "unknown"])),
  };
}
export function scopeSummary(raw: unknown): string {
  const scope = readRecordScope(raw);
  if (scope.kind === "workspace") return t("library.workspaceEvidenceTheseRecordsAre", { value: scope.workspaceID ? ` · ${scope.workspaceID}` : "" });
  if (scope.kind === "run") return t("library.runEvidence", { value: scope.runID ?? t("library.runIdentityNotReported"), value2: scope.workspaceID ? t("library.workspace", { workspaceID: scope.workspaceID }) : "" });
  if (scope.kind === "mixed") return t("library.runAreaAndEvidenceInventory", { value: scope.runID ?? t("library.noneReported"), value2: scope.workspaceID ?? t("library.identityNotReported") });
  return t("library.scopeNotReportedByThis");
}

/** Keep run and workspace IDs in the detailed tooltip so the case bar can show the scope in plain language. */
export function scopeSentence(raw: unknown): string {
  const scope = readRecordScope(raw);
  if (scope.kind === "workspace") return t("library.theStudyAreaAndEvidence");
  if (scope.kind === "run") return t("library.everythingHereBelongsToThis");
  if (scope.kind === "mixed") return t("library.theQuestionAndItsExecution");
  return t("library.thisConnectionDoesNotSay");
}

export interface CalibrationProvenance {
  scope: unknown;
  target: string | null;
  model: string | null;
  dataset: string | null;
  split: string | null;
  method: string | null;
  generatedAt: string | null;
  receipts: { path: string; sha256: string | null; available: boolean }[];
}
export function readCalibrationProvenance(raw: unknown): CalibrationProvenance {
  const root = object(raw);
  const receipts = Array.isArray(root["source_receipts"]) ? root["source_receipts"] : [];
  return {
    scope: root["scope"], target: text(root["target"]), model: text(root["model_id"]), dataset: text(root["dataset_id"]), split: text(root["split"]),
    method: text(root["method"]), generatedAt: text(root["generated_at"]),
    receipts: receipts.flatMap(value => { const row = object(value), path = text(row["path"]); return path ? [{ path, sha256: text(row["sha256"]), available: row["available"] === true }] : []; }),
  };
}
