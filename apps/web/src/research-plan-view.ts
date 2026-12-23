import type { HumanTaskPage, PlannedTask, ProjectPlanDocument, ProjectProgramResult, ProjectTask } from "@imbra/client-contracts";
import { t } from "./i18n.js";

type Observation = { work: readonly ProjectTask[]; bindings: ProjectProgramResult | null; humans: HumanTaskPage | null; dirty: boolean; revision: number };
export type TaskState = { label: string; tone: "neutral" | "active" | "attention" | "done" };

/** A missing page or an unsaved edit is never evidence that work completed. */
export function observedTaskState(task: PlannedTask, observation: Observation): TaskState {
  if (observation.dirty) return { label: "Unsaved plan", tone: "neutral" };
  if (task.kind === "human") {
    const human = observation.humans?.plan_revision === observation.revision ? observation.humans.items.find(row => row.task === task.id) : undefined;
    return human?.completion ? { label: "Completed", tone: "done" }
      : human?.can_complete ? { label: "Ready for you", tone: "attention" }
      : human?.waiting_for.length ? { label: "Waiting for dependencies", tone: "neutral" }
      : { label: "Status not loaded", tone: "neutral" };
  }
  const binding = observation.bindings?.plan_revision === observation.revision ? observation.bindings.tasks[task.id] : undefined;
  if (!binding) return { label: "Planned", tone: "neutral" };
  const work = observation.work.find(row => row.id === binding);
  if (!work) return { label: "Status on another page", tone: "neutral" };
  const names = { queued: "Queued", dispatching: "Starting", submitted: "Awaiting result", budget_blocked: "Needs resources", completed: "Completed", failed: "Failed", cancelled: "Cancelled", blocked: "Blocked" };
  return { label: names[work.state], tone: work.state === "completed" ? "done" : ["failed", "blocked", "budget_blocked"].includes(work.state) ? "attention" : ["dispatching", "submitted"].includes(work.state) ? "active" : "neutral" };
}

/** Kahn traversal is bounded by the plan's tasks/edges, including a 1,000-task chain. */
export function dependencyStages(tasks: readonly PlannedTask[]): { stages: Map<string, number>; unresolved: string[] } {
  const byID = new Map(tasks.map(task => [task.id, task]));
  const remaining = new Map<string, number>(), children = new Map<string, string[]>(), stages = new Map<string, number>();
  for (const task of tasks) {
    remaining.set(task.id, new Set(task.dependencies).size);
    for (const parent of new Set(task.dependencies)) {
      const links = children.get(parent) ?? []; links.push(task.id); children.set(parent, links);
    }
  }
  const ready = tasks.filter(task => !task.dependencies.length).map(task => task.id);
  for (let cursor = 0; cursor < ready.length; cursor++) {
    const id = ready[cursor]!;
    const task = byID.get(id)!;
    stages.set(id, task.dependencies.reduce((depth, parent) => Math.max(depth, (stages.get(parent) ?? 0) + 1), 0));
    for (const child of children.get(id) ?? []) {
      const left = remaining.get(child)! - 1; remaining.set(child, left);
      if (left === 0) ready.push(child);
    }
  }
  return { stages, unresolved: tasks.filter(task => !stages.has(task.id)).map(task => task.id) };
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = ""): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag); element.textContent = text; element.className = className; return element;
}

/** Readable plan context, without presenting success criteria as verified findings. */
export function renderResearchBrief(plan: ProjectPlanDocument, dirty: boolean): HTMLElement {
  const brief = node("section", "", "research-brief"); brief.setAttribute("aria-label", t("research.researchBrief"));
  brief.append(node("h4", t("research.theQuestionAndApproach")), node("p", plan.objective || t("research.addTheQuestionOrGoal"), "research-objective"));
  if (plan.strategy) brief.append(node("p", plan.strategy, "research-approach"));
  if (dirty) brief.append(node("p", t("research.includesUnsavedPlanChanges"), "workspace-caption"));
  if (plan.criteria.length) {
    const checks = node("details"); checks.append(node("summary", t("research.successChecksToEstablish", { length: plan.criteria.length })));
    const list = node("ul"); for (const check of plan.criteria) list.append(node("li", check)); checks.append(list); brief.append(checks);
  }
  const evidence = node("details"); evidence.append(node("summary", t("research.sourceReferences", { length: plan.sources.length })));
  evidence.append(node("p", plan.sources.length ? t("research.referencesAttachedToThisPlan") : t("research.noSourceReferencesAreAttached"), "workspace-caption"));
  for (const source of plan.sources) evidence.append(node("p", `${source.artifact_id} · ${source.media_type ?? source.schema_id}`, "workspace-caption"));
  brief.append(evidence); return brief;
}

export function mountResearchMap(root: HTMLElement, plan: ProjectPlanDocument, observation: Observation): void {
  const frame = node("section", "", "research-map"); frame.setAttribute("aria-label", t("research.researchWorkMap"));
  frame.append(node("h4", t("research.howTheWorkConnects")), node("p", t("research.stagesFollowTaskDependenciesSelect"), "workspace-caption"));
  const toolbar = node("div", "", "research-map-toolbar");
  const search = node("input"); search.type = "search"; search.placeholder = t("research.findATask"); search.setAttribute("aria-label", t("research.findATaskInThe"));
  const filter = node("select"); filter.setAttribute("aria-label", t("research.filterWorkMap"));
  for (const [value, label] of [["all", "All work"], ["attention", "Needs attention"], ["human", "Human tasks"]]) { const option = node("option", label); option.value = value!; filter.append(option); }
  filter.value = "all"; toolbar.append(search, filter); frame.append(toolbar);
  const caption = node("p", "", "workspace-caption"); caption.setAttribute("role", "status");
  const lanes = node("div", "", "research-map-lanes");
  const inspector = node("section", "", "research-task-inspector"); inspector.hidden = true; inspector.tabIndex = -1; inspector.setAttribute("aria-label", t("research.selectedTaskDetails"));
  const paging = node("div", "", "research-map-paging");
  frame.append(caption, lanes, inspector, paging); root.append(frame);
  const layout = dependencyStages(plan.tasks), states = new Map(plan.tasks.map(task => [task.id, observedTaskState(task, observation)]));
  const byID = new Map(plan.tasks.map(task => [task.id, task]));
  let page = 0, selected: string | null = null;
  function inspect(task: PlannedTask): void {
    selected = task.id; inspector.hidden = false; inspector.replaceChildren(node("h5", task.title));
    inspector.append(node("p", task.instructions || t("research.noAdditionalInstructionsYet")));
    const milestone = plan.milestones.find(item => item.id === task.milestone);
    inspector.append(node("p", [task.kind === "human" ? t("research.humanTask") : "Imbra", task.due ? t("research.due", { due: task.due }) : t("research.noDateSet"), milestone?.title].filter(Boolean).join(" · "), "workspace-caption"));
    const relations = (title: string, ids: string[], empty: string) => {
      inspector.append(node("h6", title));
      if (!ids.length) { inspector.append(node("p", empty, "workspace-caption")); return; }
      const list = node("ul");
      for (const id of ids) {
        const row = node("li"), linked = byID.get(id);
        if (linked) { const open = node("button", linked.title); open.type = "button"; open.addEventListener("click", () => inspect(linked)); row.append(open); }
        else row.append(node("span", t("research.missingTask", { id })));
        list.append(row);
      }
      inspector.append(list);
    };
    relations(t("research.needs"), task.dependencies, t("research.noDependenciesInThePlan"));
    relations(t("research.enables"), plan.tasks.filter(item => item.dependencies.includes(task.id)).map(item => item.id), t("research.noDependentTasksInThe"));
    const close = node("button", t("research.closeTaskDetails")); close.type = "button";
    close.addEventListener("click", () => { inspector.hidden = true; selected = null; paint(); search.focus(); }); inspector.append(close);
    for (const card of lanes.querySelectorAll<HTMLButtonElement>("button")) card.setAttribute("aria-pressed", String(card.dataset["taskId"] === selected));
    inspector.focus();
  }
  function paint(): void {
    const query = search.value.trim().toLocaleLowerCase();
    const shown = plan.tasks.filter(task => (!query || `${task.title} ${task.instructions}`.toLocaleLowerCase().includes(query))
      && (filter.value === "all" || filter.value === "human" && task.kind === "human" || filter.value === "attention" && states.get(task.id)!.tone === "attention"))
      .sort((a,b) => (layout.stages.get(a.id) ?? Infinity) - (layout.stages.get(b.id) ?? Infinity));
    const rows = shown.slice(page * 40, (page + 1) * 40); lanes.replaceChildren(); paging.replaceChildren();
    caption.textContent = shown.length ? t("research.ofTasks", { value: page * 40 + 1, value2: page * 40 + rows.length, length: shown.length, value3: layout.unresolved.length ? t("research.tasksHaveUnresolvedDependencies", { length: layout.unresolved.length }) : "" }) : t("research.noTasksMatchThisView");
    const groups = new Map<number, HTMLElement>();
    for (const task of rows) {
      const depth = layout.stages.get(task.id) ?? -1;
      let lane = groups.get(depth);
      if (!lane) { lane = node("section", "", "research-map-lane"); lane.append(node("h5", depth < 0 ? t("research.checkDependencies") : t("research.stage", { value: depth + 1 }))); groups.set(depth, lane); lanes.append(lane); }
      const state = states.get(task.id)!;
      const card = node("button", "", "research-task-card"); card.type = "button"; card.dataset["taskId"] = task.id; card.dataset["tone"] = state.tone; card.setAttribute("aria-pressed", String(selected === task.id));
      card.append(node("strong", task.title), node("span", state.label), node("small", task.kind === "human" ? t("research.humanTask") : "Imbra"));
      card.addEventListener("click", () => inspect(task)); lane.append(card);
    }
    if (page > 0) { const previous = node("button", t("research.previousTasks")); previous.type = "button"; previous.addEventListener("click", () => { page--; paint(); }); paging.append(previous); }
    if ((page + 1) * 40 < shown.length) { const next = node("button", t("research.moreTasks")); next.type = "button"; next.addEventListener("click", () => { page++; paint(); }); paging.append(next); }
  }
  search.addEventListener("input", () => { page = 0; paint(); }); filter.addEventListener("change", () => { page = 0; paint(); }); paint();
}
