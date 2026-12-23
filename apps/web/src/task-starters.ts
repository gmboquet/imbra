/** Editable starting points. Choosing one never sends a message or starts work. */
import type { Addressable } from "./addressing.js";
import { icon, type IconName } from "./icons.js";
import { t } from "./i18n.js";

// Resolve copy when a card is drawn or chosen. The language may change after this module loads.
const starterIds = ["write", "build", "question", "data", "plan", "review"] as const;
export const TASK_STARTERS: readonly TaskStarter[] = starterIds.map(id => ({
  id,
  get title() { return t(`chat.starter.${id}.title`); },
  get description() { return t(`chat.starter.${id}.description`); },
  get subject() { return t(`chat.starter.${id}.subject`); },
  get prompt() { return t(`chat.starter.${id}.prompt`, { subject: this.subject }); },
}));

export interface TaskStarter {
  id: string;
  title: string;
  description: string;
  subject: string;
  prompt: string;
}

/** Offer a local team only when its configured lead can call tools and another text model is installed. */
export function localResearchStarter(extensions: Readonly<Record<string, unknown>>, addresses: readonly Addressable[]): TaskStarter | undefined {
  const models = extensions["imbra.app:local_models"];
  const providers = extensions["imbra.app:credentials"];
  if (!Array.isArray(models) || !Array.isArray(providers)) return;
  const textModels = models.filter(row => typeof row?.name === "string" && Array.isArray(row.capabilities) && row.capabilities.includes("completion"));
  for (const provider of providers) {
    if (provider?.local !== true) continue;
    const lead = textModels.find(row => row.name === provider.default_model && row.capabilities.includes("tools"));
    if (!lead || !textModels.some(row => row.name !== lead.name)) continue;
    if (!addresses.some(row => row.source === "local" && row.kind === "model" && row.id === lead.name)) continue;
    const subject = t("chat.starter.question.subject");
    return {
      id: "local-research", title: t("chat.starter.team.title"),
      description: t("chat.starter.team.description", { model: lead.name }), subject,
      prompt: `@local:${lead.name} ${t("chat.starter.team.prompt", { subject })}`,
    };
  }
}

export function applyTaskStarter(input: HTMLTextAreaElement, starter: TaskStarter): boolean {
  input.focus();
  if (input.value.trim()) return false;
  input.value = starter.prompt;
  const start = starter.prompt.indexOf(starter.subject);
  input.setSelectionRange(start, start + starter.subject.length);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

export function renderTaskStarters(choose: (starter: TaskStarter) => void, localTeam?: TaskStarter): HTMLElement {
  const section = document.createElement("section"); section.className = "task-starters";
  const heading = document.createElement("h3"); heading.textContent = t("chat.whatWouldYouLikeTo");
  const copy = document.createElement("p"); copy.textContent = t("chat.describeATaskInYour");
  const grid = document.createElement("div"); grid.className = "task-starter-grid";
  const symbols: Record<string, IconName> = { write: "pencil", build: "terminal", question: "search", data: "chart", plan: "calendar", review: "check" };
  for (const starter of localTeam ? [...TASK_STARTERS, localTeam] : TASK_STARTERS) {
    const button = document.createElement("button"); button.type = "button";
    const title = document.createElement("strong"); title.textContent = starter.title;
    const description = document.createElement("span"); description.textContent = starter.description;
    button.append(icon(symbols[starter.id] ?? "flask"), title, description); button.addEventListener("click", () => choose(starter)); grid.append(button);
  }
  const research = document.createElement("button");
  research.type = "button";
  research.className = "start-research";
  research.append(icon("flask"), document.createTextNode(t("shell.offlineResearch")), icon("chevronRight"));
  research.addEventListener("click", () => section.closest("#imbra-app")?.querySelector<HTMLButtonElement>("#tab-research")?.click());
  section.append(heading, copy, grid, research);
  return section;
}
