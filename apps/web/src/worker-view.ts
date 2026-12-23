import { t } from "./i18n.js";
export interface Worker {
  id: string; persona: string; model: string; task: string;
  state: "running" | "paused" | "done" | "failed" | "stopped";
  activity: string; target_model?: string;
}
const object = (raw: unknown): raw is Record<string, unknown> => !!raw && typeof raw === "object" && !Array.isArray(raw);
export function readWorkers(raw: unknown, run: string): Worker[] {
  if (!object(raw) || raw["run_id"] !== run || !Array.isArray(raw["workers"])) return [];
  return raw["workers"].flatMap((row): Worker[] => {
    if (!object(row) || !["id", "persona", "model", "task", "activity"].every(key => typeof row[key] === "string") ||
        !["running", "paused", "done", "failed", "stopped"].includes(String(row["state"]))) return [];
    return [row as unknown as Worker];
  });
}
export function renderWorkers(workers: readonly Worker[], run: string, live: boolean): HTMLElement {
  const row = document.createElement("li");
  row.className = "worker-roster";
  row.dataset.activityRun = run;
  const details = document.createElement("details");
  details.dataset.disclosureKey = "workers";
  details.open = live;
  const summary = document.createElement("summary");
  const running = workers.filter(worker => worker.state === "running").length;
  const paused = workers.filter(worker => worker.state === "paused").length;
  const models = new Set(workers.map(worker => worker.model)).size;
  const counts = [running && t("actions.numRunning", { count: running }), paused && t("actions.numPaused", { count: paused })].filter(Boolean);
  summary.textContent = [t("actions.numWorkers", { count: workers.length }), t("actions.numModels", { count: models }),
    counts.join(" · ") || t("actions.workRecorded")].join(" · ");
  details.append(summary);
  const list = document.createElement("ul");
  list.className = "worker-list";
  // Active workers first; a completed result never claims to be verified evidence.
  for (const worker of [...workers].sort((a, b) => Number(["running", "paused"].includes(b.state)) - Number(["running", "paused"].includes(a.state)))) {
    const item = document.createElement("li");
    item.dataset.state = worker.state;
    const identity = document.createElement("strong"); identity.textContent = `${worker.persona} · ${worker.model}`;
    const status = document.createElement("span"); status.className = "worker-state";
    status.textContent = ({ running: t("actions.running"), paused: t("actions.paused"), done: t("actions.finished"), failed: t("actions.failed"), stopped: t("actions.stopped") })[worker.state];
    const task = document.createElement("p"); task.textContent = worker.task;
    const activity = document.createElement("small");
    activity.textContent = typeof worker.target_model === "string" && worker.target_model
      ? t("actions.response", { model: worker.target_model, activity: worker.activity }) : worker.activity;
    item.append(identity, status, task, activity); list.append(item);
  }
  details.append(list); row.append(details); return row;
}
