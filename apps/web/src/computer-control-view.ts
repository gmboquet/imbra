import { t } from "./i18n.js";
import type { ComputerState } from "./computer-control.js";
import { drawIcon, labelIcon, PAUSE_ICON, RESUME_ICON, STOP_ICON } from "./run-control.js";

type Command = (type: "run.stop" | "run.pause" | "run.resume", runId: string) => Promise<void>;
const mounted = new WeakMap<HTMLElement, {
  runId: string;
  element: HTMLElement;
  update: (state: ComputerState, connected: boolean) => void;
}>();

export function renderComputerControl(host: HTMLElement, state: ComputerState, connected: boolean, command: Command): void {
  let view = mounted.get(host);
  if (view && view.runId !== state.live?.runId) {
    view.element.remove();
    mounted.delete(host);
    view = undefined;
  }
  if (!state.live) return;
  if (view) { view.update(state, connected); return; }

  const runId = state.live.runId;
  const row = document.createElement("div");
  row.className = "computer-control";
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", t("actions.agentS"));

  const details = document.createElement("details"), summary = document.createElement("summary");
  const status = document.createElement("span"), popup = document.createElement("div");
  status.setAttribute("role", "status");
  summary.append(status);
  const app = document.createElement("p"), task = document.createElement("p"), action = document.createElement("pre");
  const notice = document.createElement("p"), error = document.createElement("span");
  error.className = "computer-control-error";
  error.setAttribute("role", "alert");
  notice.textContent = t("app.computerNotice");
  popup.append(app, task, action, notice);
  details.append(summary, popup);
  details.addEventListener("keydown", event => {
    if (event.key === "Escape" && details.open) {
      event.stopPropagation();
      details.open = false;
      summary.focus();
    }
  });
  details.addEventListener("focusout", event => {
    if (!details.contains(event.relatedTarget as Node | null)) details.open = false;
  });

  const pause = document.createElement("button"), stop = document.createElement("button");
  pause.type = stop.type = "button";
  drawIcon(stop, STOP_ICON);
  labelIcon(stop, t("app.computerStop"));
  row.append(details, pause, stop, error);
  host.append(row);

  let current = state, online = connected;
  let pausePending = false, stopPending = false, latestRequest = 0;
  function update(s: ComputerState, c: boolean): void {
    current = s; online = c;
    const phase = !c ? "disconnected" : s.live?.pause === "paused" ? "paused" : s.live?.pause === "pausing" ? "pausing" : s.status;
    const labels = { idle: "app.computerIdle", observing: "app.computerObserving", approval: "app.computerApproval", executing: "app.computerExecuting", proposed: "app.computerProposed", executed: "app.computerExecuted", failed: "app.computerFailed", reported: "app.computerReported", paused: "app.computerPaused", pausing: "app.computerPausing", disconnected: "app.computerDisconnected" } as const;
    const name = s.application ? ({"com.apple.Safari": t("actions.safari"), "ai.imbra.desktop": "Imbra"}[s.application] ?? s.application) : null;
    const label = `${name ?? t("actions.agentS")} · ${t(labels[phase])}`;
    if (status.textContent !== label) status.textContent = label;
    summary.title = `${label} — ${t("app.computerDetails")}`;
    app.textContent = t("app.computerApp", { app: name ?? t("app.computerUnknown") });
    task.textContent = s.instruction;
    action.textContent = s.action || t("app.computerNoAction");
    const running = s.live?.pause === "running";
    const icon = running ? PAUSE_ICON : RESUME_ICON;
    if (pause.dataset["icon"] !== icon) drawIcon(pause, icon);
    labelIcon(pause, t(running ? "app.computerPause" : "app.computerResume"));
    stop.disabled = stopPending || !c;
    pause.disabled = stop.disabled || pausePending || !s.live?.canPause;
  }
  async function send(stopNow: boolean): Promise<void> {
    if (mounted.get(host)?.element !== row || (stopNow ? stop.disabled : pause.disabled)) return;
    const request = ++latestRequest;
    if (stopNow) stopPending = true;
    else pausePending = true;
    error.textContent = "";
    update(current, online);
    try {
      await command(stopNow ? "run.stop" : current.live?.pause === "running" ? "run.pause" : "run.resume", runId);
    } catch {
      if (request === latestRequest) error.textContent = t("app.computerCommandFailed");
    } finally {
      if (stopNow) stopPending = false;
      else pausePending = false;
      update(current, online);
    }
  }
  pause.addEventListener("click", () => void send(false));
  stop.addEventListener("click", () => void send(true));
  mounted.set(host, { runId, element: row, update });
  update(state, connected);
}
