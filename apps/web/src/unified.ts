/** Production shell for the loopback harness. All three panes stay mounted across tab changes. */
import { mountLocalTasks, taskRequest, type LocalTaskHost } from "./app/local-tasks.js";
import { t } from "./i18n.js";
import { element } from "./panel-frame.js";
import { mountResearchRecordLoader } from "./research-record-view.js";
import { jobEndpoint } from "./rsi.js";

interface LocalSession {
  session: string;
  model: string;
  models: { id: string; label: string; enabled: boolean; vision: boolean }[];
  version: string;
  writer: string;
  study: string;
}

declare global {
  interface Window {
    imbraTask?: (input: HTMLTextAreaElement) => boolean;
    imbraModel?: (name: string) => void;
  }
}

async function localSession(change?: { session: string; model: string }): Promise<LocalSession> {
  const headers = new Headers({"X-Imbra-Client": "local"});
  const init: RequestInit = {cache: "no-store", credentials: "omit", redirect: "error", headers};
  if (change) {
    headers.set("Content-Type", "application/json");
    headers.set("X-Imbra-Session", change.session);
    init.method = "POST";
    init.body = JSON.stringify({model: change.model});
  }
  const response = await fetch("/__imbra/local", init);
  const value = await response.json();
  if (!response.ok) throw Error(value.message || t("settings.workError"));
  return value;
}

/** Only route explicit requests for new work. Evidence questions and reproductions belong to chat. */
export function localIntent(text: string): "chat" | "research" | "task" {
  const line = text.trim().replace(/^\/workspace\s+/i, "").trim();
  if (/^\/rsi(?:\s|$)/i.test(line)) return "research";
  if (!line.startsWith("/")) {
    const request = line.replace(/^(?:(?:please|can you|could you|would you|i want (?:you )?to)\s+)+/i, "");
    if (/^(?:verify|prove|check|repeat|re-?run|reproduce|audit)\b/i.test(request)
        || /\b(?:proof|verification|certificate)\b/i.test(request)) return "chat";
    if (/^(?:run|start|launch|perform|resume|collect|train|fine[- ]?tune|sft|evaluate|do (?:the |an? |our |my )?(?:rsi|sft|training))\b/i.test(request)
        && /\brsi\b/i.test(request) && !/^run (?:the |my )?(?:tool|agent|check)\b/i.test(request)) return "research";
  }
  return taskRequest(text) ? "task" : "chat";
}

export async function mountUnified(root: HTMLElement) {
  const endpoint = jobEndpoint(location);
  if (!endpoint || location.protocol !== "http:") throw Error(t("settings.workError"));
  root.dataset.harness = "local";
  const layout = root.querySelector<HTMLElement>(".app-layout")!;
  const sidebar = layout.querySelector<HTMLElement>(".sidebar")!;
  const main = layout.querySelector<HTMLElement>("#main-content")!;
  const chat = main.querySelector<HTMLElement>("#panel-messenger")!;
  const research = main.querySelector<HTMLElement>("#panel-research")!;
  const admin = main.querySelector<HTMLElement>("#panel-admin")!;
  const views = ["messenger", "research", "admin"] as const;
  type View = typeof views[number];
  const tabs = views.map(view => sidebar.querySelector<HTMLButtonElement>("#tab-" + view)!);
  const nav = sidebar.querySelector("nav")!;
  root.replaceChildren(layout);
  sidebar.replaceChildren(nav);
  nav.replaceChildren(...tabs);
  main.replaceChildren(chat, research, admin);
  const frame = element("iframe");
  frame.id = "verified-chat";
  frame.title = t("shell.chat");
  chat.replaceChildren(frame);
  const status = element("div");
  status.id = "local-status";
  status.setAttribute("role", "status");
  main.append(status);
  const panel = element("section", "local-settings panel");
  const label = element("label", "", t("settings.modelChoice"));
  const selector = element("select");
  selector.id = "local-model";
  selector.disabled = true;
  label.append(selector);
  const note = element("p", "muted");
  note.id = "local-model-note";
  note.setAttribute("role", "status");
  const study = element("p");
  study.id = "local-study";
  const version = element("p", "muted");
  version.id = "local-version";
  panel.append(label, note, study, version, element("p", "muted", t("settings.workScope")));
  admin.replaceChildren(admin.querySelector("h2")!, panel);
  const researchNote = element("p", "muted");
  researchNote.id = "research-note";
  researchNote.setAttribute("role", "status");
  research.querySelector("h2")!.after(researchNote);

  function show(view: View) {
    root.dataset.activeView = view;
    status.textContent = "";
    tabs.forEach((tab, i) => {
      const visible = views[i] === view;
      tab.setAttribute("aria-selected", String(visible));
      tab.tabIndex = visible ? 0 : -1;
      root.querySelector<HTMLElement>("#panel-" + views[i])!.hidden = !visible;
    });
    if (location.hash !== "#" + view) history.replaceState(history.state, "", "#" + view);
  }
  tabs.forEach((tab, i) => {
    tab.onclick = () => show(views[i]!);
    tab.onkeydown = event => {
      const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
        : ["ArrowDown", "ArrowRight"].includes(event.key) ? (i + 1) % tabs.length
        : ["ArrowUp", "ArrowLeft"].includes(event.key) ? (i + tabs.length - 1) % tabs.length : -1;
      if (next < 0) return;
      event.preventDefault();
      show(views[next]!);
      tabs[next]!.focus();
    };
  });
  const navigate = () => show(views.find(view => location.hash === "#" + view) ?? "messenger");
  window.addEventListener("hashchange", navigate);
  navigate();

  let local = await localSession();
  function renderModels() {
    const models = local.models.filter(model => model.enabled);
    const options = models.map(model => new Option(model.label, model.id));
    if (!models.some(model => model.id === local.model)) {
      const current = new Option(local.model, local.model);
      current.disabled = true;
      options.unshift(current);
    }
    selector.replaceChildren(...options);
    selector.value = local.model;
    selector.disabled = !models.length;
    note.textContent = t("settings.modelLocal");
    study.textContent = local.study;
    version.textContent = t("research.harnessVersion") + " · " + local.version;
    frame.contentWindow?.imbraModel?.(local.model);
  }
  async function updateModels(model?: string) {
    selector.disabled = true;
    note.textContent = t("settings.workBusy");
    try {
      local = await localSession(model ? {model, session: local.session} : undefined);
      renderModels();
    } catch (error) {
      selector.value = local.model;
      selector.disabled = !selector.options.length;
      note.textContent = error instanceof Error ? error.message : t("settings.workError");
    }
  }
  selector.onchange = () => void updateModels(selector.value);
  renderModels();

  const records = mountResearchRecordLoader(research, location.origin, text => {
    show("messenger");
    const input = frame.contentDocument?.querySelector<HTMLTextAreaElement>("#message");
    if (!input || input.disabled || input.value.trim() || text.length > input.maxLength) {
      status.textContent = t("chat.draftKeptNothingInserted");
      return;
    }
    input.value = text;
    input.dispatchEvent(new Event("input", {bubbles:true}));
    input.focus();
  }, message => { researchNote.textContent = message; });
  records.setRun(false);
  function openJobs() {
    show("research");
    researchNote.textContent = local.study || t("shell.jobsHint");
    research.querySelector<HTMLButtonElement>('[data-research-action="jobs"]')?.click();
  }
  const tasks: LocalTaskHost = {
    root, sidebar, settings: panel, activeConversation: null,
    openResearch(text) {
      if (localIntent(text) !== "research") return false;
      openJobs();
      return true;
    },
    localChoice: () => local.models.find(model => model.enabled && model.id === local.model),
    refreshChatDefaults: () => void updateModels(),
  };
  mountLocalTasks(tasks, endpoint);
  window.imbraTask = input => {
    const intent = localIntent(input.value);
    if (intent === "chat") return false;
    if (intent === "research") {
      openJobs();
      input.value = "";
      input.dispatchEvent(new Event("input", {bubbles:true}));
    } else {
      tasks.openTasks!(input);
    }
    return true;
  };
  frame.src = "/verified/";
}
