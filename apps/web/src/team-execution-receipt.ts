import { TEAM_ROLES, type TeamExecution, type TeamMode, type RoleBinding, type TeamRole } from "./team-execution.js";
import { t } from "./i18n.js";
export type TeamReceipt = { selection: TeamExecution } | { unavailable: true };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** A historical receipt is read without requiring today's provider or project catalog. */
export function readTeamReceipt(raw: unknown): TeamReceipt | null {
  if (raw === undefined || raw === null) return null;
  if (!object(raw) || raw["protocol"] !== "imbra.team/1" || !["single", "same-model", "heterogeneous"].includes(String(raw["mode"])) ||
      !Number.isSafeInteger(raw["token_budget"]) || Number(raw["token_budget"]) <= 0 ||
      (raw["project_id"] !== undefined && (typeof raw["project_id"] !== "string" || !raw["project_id"]))) return { unavailable: true };
  const selection: TeamExecution = { protocol: "imbra.team/1", mode: raw["mode"] as TeamMode, token_budget: Number(raw["token_budget"]),
    ...(raw["project_id"] === undefined ? {} : { project_id: String(raw["project_id"]) }) };
  if (raw["bindings"] !== undefined) {
    const b = raw["bindings"];
    if (!object(b) || Object.keys(b).some(r => !TEAM_ROLES.includes(r as TeamRole))) return { unavailable: true };
    const bindings: Partial<Record<TeamRole, RoleBinding>> = {};
    for (const role of TEAM_ROLES) {
      if (b[role] === undefined) continue;
      const row = b[role];
      if (!object(row) || typeof row["provider"] !== "string" || !row["provider"] || typeof row["model"] !== "string" || !row["model"]) return { unavailable: true };
      bindings[role] = { provider: row["provider"], model: row["model"] };
    }
    selection.bindings = bindings;
  }
  return { selection };
}
export function teamReceiptsByRun(events: readonly { event_type: string; subject_id: string | null; payload: Record<string, unknown> }[], session?: unknown): Map<string, TeamReceipt> {
  const result = new Map<string, TeamReceipt>();
  if (object(session) && typeof session["run_id"] === "string") { const r = readTeamReceipt(session); if (r) result.set(session["run_id"], r); }
  for (const e of events) if (e.event_type === "problem.submitted" && e.subject_id) {
    const receipt = readTeamReceipt(e.payload["team_execution"]); if (receipt) result.set(e.subject_id, receipt);
  }
  return result;
}
export function renderTeamReceipt(receipt: unknown): HTMLElement {
  const box = document.createElement("details"); box.className = "team-run-receipt";
  const summary = document.createElement("summary"); summary.textContent = t("teamrun.summary"); box.append(summary);
  const line = (text: string): void => { const n = document.createElement("p"); n.textContent = text; box.append(n); };
  const checked = object(receipt) ? readTeamReceipt(receipt["selection"]) : null;
  if (!checked || !("selection" in checked)) { line(t("teamrun.invalidReceipt")); return box; }
  const s = checked.selection;
  line(`${s.mode === "single" ? t("teamrun.single") : s.mode === "same-model" ? t("teamrun.sameModel") : t("teamrun.heterogeneous")} · ${s.token_budget.toLocaleString()} ${t("teamrun.tokens")}`);
  if (s.project_id) line(`${t("teamrun.projects")}: ${s.project_id}`);
  for (const role of TEAM_ROLES) { const b = s.bindings?.[role]; if (b) line(`${role === "coder" ? t("teamrun.coder") : role === "tester" ? t("teamrun.tester") : t("teamrun.reviewer")}: ${b.model} · ${b.provider}`); }
  line(t("teamrun.requestReceiptHelp"));
  return box;
}
