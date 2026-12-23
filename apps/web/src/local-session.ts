import { t } from "./i18n.js";
import { element } from "./panel-frame.js";

const key = "imbra.gateway.port";
const defaultPort = "8732";

export function validPort(value: string | null): string {
  return value && /^[1-9][0-9]{3,4}$/.test(value) && Number(value) >= 1024 && Number(value) <= 65535
    ? value : defaultPort;
}

export function localPort(): string {
  try { return validPort(sessionStorage.getItem(key)); } catch { return defaultPort; }
}

/** Local text gateways accept only the models and excerpt capability they advertise. */
export function prepareLocalText(root: HTMLElement, model: string): void {
  root.dataset["localText"] = model;
  for (const tab of root.querySelectorAll<HTMLButtonElement>("[data-view-target]")) {
    if (["messenger", "research", "admin"].includes(tab.dataset["viewTarget"] ?? "")) continue;
    tab.hidden = true;
    tab.setAttribute("aria-disabled", "true");
  }
  for (const group of root.querySelectorAll<HTMLElement>("#panel-admin > details")) {
    if (group.id !== "security-settings" && !group.querySelector("#language-pick")) group.hidden = true;
  }
  const toolbar = root.querySelector(".composer-toolbar");
  if (toolbar) {
    const link = element("button", "local-model-link");
    link.type = "button";
    link.title = t(root.dataset["operations"] ? "settings.workHelp" : "shell.localText");
    link.append(element("span", "", t("shell.localHint")), element("strong", "", model));
    if (localModels(root).length) {
      link.setAttribute("aria-haspopup", "dialog");
      link.title = t("settings.modelChoice");
    } else link.addEventListener("click", () => root.querySelector<HTMLButtonElement>("#open-connection-details")?.click());
    toolbar.prepend(link);
  }
  root.addEventListener("dragover", event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); });
  const unsupported = (event: Event) => {
    event.preventDefault();
    const status = root.querySelector<HTMLElement>("#application-status");
    if (status) {
      if (status.classList.contains("error") && !status.dataset["noticeKind"]) return;
      status.classList.remove("error");
      root.querySelector("#application-diagnostics")?.remove();
      delete status.dataset["noticeKind"];
      status.textContent = t("shell.localTextDraft");
      window.setTimeout(() => { if (status.textContent === t("shell.localTextDraft")) status.textContent = ""; }, 4500);
    }
  };
  root.addEventListener("drop", event => { if (event.dataTransfer?.files.length) unsupported(event); });
  root.addEventListener("paste", event => {
    if (event.clipboardData?.files.length && !event.clipboardData.types.includes("text/plain")) unsupported(event);
  }, true);
}

export function appendGatewaySettings(root: HTMLElement, section: HTMLElement, busy: () => boolean): void {
  const model = root.dataset["localText"];
  if (model) {
    section.append(element("strong", "", localModels(root).map(m => m.label).join(" · ") || model), element("p", "", t(root.dataset["operations"] ? "settings.workHelp" : "shell.localText")));
    return;
  }
  const port = root.dataset["gatewayPort"];
  if (!port) return;
  const form = element("form", "gateway-port");
  const label = element("label", "", t("shell.gatewayPort"));
  const field = element("input");
  field.type = "number";
  field.inputMode = "numeric";
  field.min = "1024";
  field.max = "65535";
  field.required = true;
  field.value = port;
  label.append(field);
  const change = element("button", "secondary", t("shell.gatewayConnect"));
  change.type = "submit";
  const reset = element("button", "secondary", t("shell.gatewayReset"));
  reset.type = "button";
  reset.addEventListener("click", () => { field.value = defaultPort; field.focus(); });
  const status = element("p", "muted", t("shell.gatewayHelp"));
  status.setAttribute("role", "status");
  form.append(label, change, reset, status);
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (busy()) { status.textContent = t("shell.gatewayBusy"); return; }
    if (validPort(field.value) !== field.value) { field.focus(); return; }
    try {
      sessionStorage.setItem(key, field.value);
      history.replaceState(history.state, "", "#connections");
      window.location.reload();
    } catch { status.textContent = t("shell.gatewayFailed"); }
  });
  section.append(form);
}

type LocalModel = { id: string; label: string };
const installed = new WeakMap<HTMLElement, LocalModel[]>();
export function addLocalModel(root:HTMLElement, id:string) {
  const entries=installed.get(root);
  if (entries && !entries.some(entry=>entry.id===id) && /^[a-z0-9._:-]{1,128}$/.test(id))
    entries.push({id,label:id});
}

export function localModels(root: HTMLElement): readonly LocalModel[] {
  return installed.get(root) ?? [];
}

/** A private launcher and the native client may speak to the same limited gateway. */
export async function discoverLocal(root: HTMLElement, base: string, hint?: string): Promise<boolean> {
  if (base === "http://127.0.0.1:8732/" && (hint || location.protocol === "tauri:")) {
    try {
      const response = await fetch(new URL("health", base), {
        credentials: "omit", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(1500),
      });
      const data = response.ok && await response.json();
      if (data?.service === "imbra-local-chat" && data.ready === true) {
        const models = (Array.isArray(data.models) ? data.models : []).filter((m: LocalModel) =>
          typeof m?.id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9.:/_-]{0,127}$/.test(m.id) &&
          typeof m.label === "string" && m.label.trim() && m.label.length <= 100).slice(0, 16);
        installed.set(root, models);
        if (data.settings === true) root.dataset["localSuggestions"] = "true";
        if (data.operations === true) root.dataset["operations"] = "true";
        if (data.folder === true) root.dataset["localFolder"] = "true";
        hint = models[0]?.label ?? hint ?? data.model;
      }
    } catch { /* An older launcher is still a text-only session. */ }
  }
  if (typeof hint !== "string" || !hint) return false;
  prepareLocalText(root, hint);
  return true;
}

export async function suggestApproval(request: string, signal: AbortSignal): Promise<"manual" | "auto" | ""> {
  const response = await fetch("http://127.0.0.1:8732/v1/settings/suggest", {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    headers: { "Content-Type": "application/json", "X-Imbra-Client": "settings" },
    body: JSON.stringify({text: request}), signal,
  });
  if (!response.ok) throw new Error();
  const value = await response.json();
  return value?.approval === "auto" || value?.approval === "manual" ? value.approval : "";
}
