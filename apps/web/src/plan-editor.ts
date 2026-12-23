import type { ProjectPlanDocument, ProjectPlanSnapshot } from "@imbra/client-contracts";
import { RESEARCH_TEMPLATES, researchTemplate } from "./research-templates.js";
import { t } from "./i18n.js";

export interface PlanDraft {
  plan: ProjectPlanDocument;
  baseRevision: number;
  dirty: boolean;
  saving: boolean;
  error?: string;
  attempt?: { fingerprint: string; request: string };
}
export function planDraft(snapshot: ProjectPlanSnapshot): PlanDraft {
  return { plan: structuredClone(snapshot.plan ?? { schema_version: "1.0.0", objective: "", strategy: "", criteria: [], milestones: [], tasks: [], sources: [], extensions: {} }), baseRevision: snapshot.revision, dirty: false, saving: false };
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); node.textContent = text; return node;
}
function action(text: string, click: () => void): HTMLButtonElement {
  const node = el("button", text); node.type = "button"; node.addEventListener("click", click); return node;
}
function label(text: string, control: HTMLElement): HTMLLabelElement { const node = el("label", text); node.append(control); return node; }

const presentation = new WeakMap<PlanDraft, { expanded: Set<string>; query: string }>();

/** Edits intent. Execution and human completion receipts are separate server-owned values. */
export function mountPlanEditor(root: HTMLElement, draft: PlanDraft, options: {
  principal: string;
  editable: boolean;
  save(request: string, revision: number, plan: ProjectPlanDocument): Promise<ProjectPlanSnapshot>;
  saved(): Promise<void>;
  reload(): Promise<void>;
  settled(): void;
  localPlans?: Array<{ id: string; title: string }>;
  importLocal?(id: string): ProjectPlanDocument;
}): void {
  const held = presentation.get(draft) ?? { expanded: new Set<string>(), query: "" };
  presentation.set(draft, held);
  const changed = (): void => { draft.dirty = true; delete draft.error; };
  const render = (): void => {
    root.replaceChildren();
    if (!options.editable) {
      root.append(el("h4", t("projectData.goal")), el("p", draft.plan.objective || t("projectData.noPlanHasBeenSaved")), el("p", draft.plan.strategy));
      const list = el("ol");
      for (const task of draft.plan.tasks) list.append(el("li", task.title));
      root.append(list); return;
    }
    const form = el("form"); form.className = "project-plan-editor";
    const fields = el("fieldset"); fields.disabled = draft.saving; fields.className = "plan-fields";
    const status = el("p", draft.error || (draft.dirty ? t("projectData.unsavedChanges") : draft.baseRevision ? t("projectData.planSavedRevision", { baseRevision: draft.baseRevision }) : t("projectData.startWithAGoalYou")));
    status.setAttribute("role", "status"); status.className = "workspace-status";
    if (draft.error) status.dataset["error"] = "true";
    if (!draft.plan.tasks.length && !draft.plan.milestones.length) {
      const starters = el("section"); starters.className = "plan-template-picker";
      starters.append(el("h4", t("projectData.startWithAWorkPlan")), el("p", t("projectData.chooseAStartingStructureThen")));
      const choices = el("div"); choices.className = "plan-template-options";
      for (const template of RESEARCH_TEMPLATES) {
        const choice = action("", () => {
          draft.plan = researchTemplate(draft.plan, template.id, options.principal); changed(); render();
          root.querySelector<HTMLTextAreaElement>("textarea")?.focus();
        });
        choice.append(el("strong", template.title), el("span", template.description)); choices.append(choice);
      }
      starters.append(choices); fields.append(starters);
    }
    if (options.localPlans?.length && options.importLocal) {
      const importing = el("details"); importing.append(el("summary", t("projectData.copyALocalDraft")));
      const choices = el("select");
      for (const plan of options.localPlans) { const option = el("option", plan.title); option.value = plan.id; choices.append(option); }
      importing.append(label(t("projectData.localDraft"), choices), el("p", t("projectData.copyThePlanThenReview")), action(t("projectData.useThisLocalDraft"), () => {
        try { draft.plan = options.importLocal!(choices.value); changed(); render(); }
        catch (error) { status.textContent = error instanceof Error ? error.message : t("projectData.couldNotCopyThisDraft"); status.dataset["error"] = "true"; }
      }));
      fields.append(importing);
    }
    function textInput(value: string, update: (value: string) => void, maximum: number, required = false): HTMLInputElement {
      const input = el("input"); input.value = value; input.maxLength = maximum; input.required = required;
      input.addEventListener("input", () => { update(input.value); changed(); status.textContent = t("projectData.unsavedChanges"); }); return input;
    }
    function textArea(value: string, update: (value: string) => void, maximum: number, required = false): HTMLTextAreaElement {
      const input = el("textarea"); input.value = value; input.maxLength = maximum; input.required = required; input.rows = 3;
      input.addEventListener("input", () => { update(input.value); changed(); status.textContent = t("projectData.unsavedChanges"); }); return input;
    }
    function dateInput(value: string | null, update: (value: string | null) => void): HTMLInputElement {
      const input = textInput(value ?? "", value => update(value || null), 10); input.type = "date"; return input;
    }
    fields.append(label(t("projectData.goal"), textArea(draft.plan.objective, value => { draft.plan.objective = value; }, 20000, true)),
      label(t("projectData.approach"), textArea(draft.plan.strategy, value => { draft.plan.strategy = value; }, 20000)),
      label(t("projectData.whatDoesSuccessLookLike"), textArea(draft.plan.criteria.join("\n"), value => { draft.plan.criteria = value.split("\n").map(line => line.trim()).filter(Boolean); }, 200000)));
    const milestones = el("section"); milestones.className = "plan-milestones"; milestones.append(el("h4", t("projectData.milestones")));
    draft.plan.milestones.forEach((milestone, index) => {
      const row = el("div"); row.className = "plan-milestone";
      row.append(label(t("projectData.milestone", { value: index + 1 }), textInput(milestone.title, value => { milestone.title = value; }, 1000, true)),
        label(t("projectData.milestoneDueDate", { value: index + 1 }), dateInput(milestone.due, value => { milestone.due = value; })),
        action(t("projectData.removeMilestone"), () => {
          draft.plan.milestones = draft.plan.milestones.filter(item => item.id !== milestone.id);
          draft.plan.tasks.forEach(task => { if (task.milestone === milestone.id) task.milestone = null; }); changed(); render();
        }));
      milestones.append(row);
    });
    if (draft.plan.milestones.length < 1000) milestones.append(action(t("projectData.addMilestone"), () => {
      draft.plan.milestones.push({ id: `milestone-${crypto.randomUUID()}`, title: "", due: null }); changed(); render();
      root.querySelector<HTMLInputElement>(`.plan-milestone:last-of-type input`)?.focus();
    }));
    fields.append(milestones);
    const work = el("section"); work.className = "plan-work"; work.append(el("h4", t("projectData.workPlan")));
    const filterBar = el("div"); filterBar.className = "plan-filter-bar";
    const search = el("input"); search.type = "search"; search.placeholder = t("project.filterTasks"); search.setAttribute("aria-label", search.placeholder); search.value = held.query;
    const count = el("span"); count.setAttribute("role", "status");
    const applyFilter = () => {
      held.query = search.value; let visible = 0;
      for (const row of work.querySelectorAll<HTMLElement>(".plan-task")) {
        const task = draft.plan.tasks.find(task => task.id === row.dataset["taskId"]);
        row.hidden = !task || !`${task.title} ${task.instructions}`.toLocaleLowerCase().includes(held.query.trim().toLocaleLowerCase());
        if (!row.hidden) visible++;
      }
      count.textContent = t("project.visibleTasks", { visible, total: draft.plan.tasks.length });
    };
    search.addEventListener("input", applyFilter); filterBar.append(search, count); work.append(filterBar);
    draft.plan.tasks.forEach((task, index) => {
      const card = el("details"); card.className = "plan-task"; card.dataset["taskId"] = task.id;
      card.open = held.expanded.has(task.id) || !task.title;
      card.addEventListener("toggle", () => { if (card.open) held.expanded.add(task.id); else held.expanded.delete(task.id); });
      const summary = el("summary"), title = el("strong"), meta = el("span"), dependencies = el("small");
      const summarize = () => {
        title.textContent = `${index + 1}. ${task.title || t("projectData.untitledTask")}`;
        meta.textContent = [task.kind === "human" ? task.assignee === options.principal ? t("project.assignedToYou") : t("project.humanTask") : "Imbra", task.due ?? t("project.noDateSet")].join(" · ");
        dependencies.textContent = task.dependencies.length ? t("project.waitingFor", { join: task.dependencies.map(id => draft.plan.tasks.find(item => item.id === id)?.title ?? id).join(", ") }) : "";
      };
      summarize(); summary.append(title, meta, dependencies); card.append(summary);
      const row = el("div"); row.className = "plan-task-editor";
      row.addEventListener("input", summarize); row.addEventListener("change", summarize);
      row.append(label(t("projectData.task", { value: index + 1 }), textInput(task.title, value => { task.title = value; }, 1000, true)));
      const who = el("select"); who.setAttribute("aria-label", t("projectData.whoHandlesTask", { value: index + 1 }));
      for (const [value, name] of [["ai", "Imbra"], ["human", task.kind === "human" && task.assignee !== options.principal ? "Human task" : "You"]]) {
        const option = el("option", name); option.value = value!; option.selected = task.kind === value; who.append(option);
      }
      who.addEventListener("change", () => { task.kind = who.value === "human" ? "human" : "ai"; task.assignee = task.kind === "human" ? options.principal : null; changed(); status.textContent = t("projectData.unsavedChanges"); });
      const controls = el("div"); controls.className = "plan-task-controls";
      controls.append(label(t("projectData.who"), who), label(t("projectData.taskDueDate", { value: index + 1 }), dateInput(task.due, value => { task.due = value; })));
      row.append(controls);
      const more = el("details"); more.append(el("summary", t("projectData.taskDetails", { value: index + 1 })));
      more.addEventListener("toggle", () => {
      if (!more.open || more.dataset["loaded"]) return;
      more.dataset["loaded"] = "true";
      more.append(label(t("projectData.instructions"), textArea(task.instructions, value => { task.instructions = value; }, 4000)));
      const milestone = el("select"); const noMilestone = el("option", t("projectData.noMilestone")); noMilestone.value = ""; milestone.append(noMilestone);
      for (const item of draft.plan.milestones) { const option = el("option", item.title || t("projectData.untitledMilestone")); option.value = item.id; milestone.append(option); }
      milestone.value = task.milestone ?? "";
      milestone.addEventListener("change", () => { task.milestone = milestone.value || null; changed(); status.textContent = t("projectData.unsavedChanges"); });
      more.append(label(t("projectData.taskMilestone", { value: index + 1 }), milestone));
      if (draft.plan.tasks.length > 1) {
        const dependencies = el("select"); dependencies.multiple = true; dependencies.size = Math.min(4, draft.plan.tasks.length - 1);
        for (const dependency of draft.plan.tasks.filter(item => item.id !== task.id)) {
          const option = el("option", dependency.title || t("projectData.untitledTask")); option.value = dependency.id; option.selected = task.dependencies.includes(dependency.id); dependencies.append(option);
        }
        dependencies.addEventListener("change", () => { task.dependencies = Array.from(dependencies.selectedOptions, option => option.value); changed(); status.textContent = t("projectData.unsavedChanges"); });
        more.append(label(t("projectData.taskWaitsFor", { value: index + 1 }), dependencies));
      }
      more.append(action(t("projectData.removeTask"), () => {
        draft.plan.tasks = draft.plan.tasks.filter(item => item.id !== task.id);
        draft.plan.tasks.forEach(item => { item.dependencies = item.dependencies.filter(id => id !== task.id); }); changed(); render();
      }));
      });
      row.append(more); card.append(row); work.append(card);
    });
    if (draft.plan.tasks.length < 1000) work.append(action(t("projectData.addTask"), () => {
      held.query = "";
      draft.plan.tasks.push({ id: `task-${crypto.randomUUID()}`, title: "", instructions: "", kind: "ai", assignee: null, dependencies: [], milestone: null, due: null, resources: {} }); changed(); render();
      root.querySelector<HTMLInputElement>(".plan-task:last-of-type input")?.focus();
    }));
    fields.append(work); applyFilter();
    if (draft.plan.sources.length) fields.append(el("p", (draft.plan.sources.length === 1 ? t("projectData.sourceReferenceAttachedToThis", { length: draft.plan.sources.length }) : t("projectData.sourceReferencesAttachedToThis", { length: draft.plan.sources.length }))));
    fields.append(el("p", t("projectData.savingUpdatesThePlanStarting")));
    const save = el("button", draft.saving ? t("projectData.saving") : t("projectData.savePlan")); save.type = "submit";
    fields.append(save, action(t("projectData.discardDraftAndReloadSaved"), () => { if (!draft.saving) void options.reload().catch(error => { status.textContent = error instanceof Error ? error.message : t("projectData.couldNotReloadThePlan"); }); }));
    form.append(status, fields); root.append(form);
    form.addEventListener("invalid", event => {
      search.value = ""; applyFilter();
      let parent = (event.target as HTMLElement).parentElement;
      while (parent && parent !== form) { if (parent.tagName.toLowerCase() === "details") (parent as HTMLDetailsElement).open = true; parent = parent.parentElement; }
    }, true);
    form.addEventListener("submit", event => {
      event.preventDefault(); if (draft.saving || !form.reportValidity()) return;
      const copy = structuredClone(draft.plan), fingerprint = JSON.stringify(copy);
      if (draft.attempt?.fingerprint !== fingerprint) draft.attempt = { fingerprint, request: `plan-${crypto.randomUUID()}` };
      const request = draft.attempt.request;
      draft.saving = true; delete draft.error; fields.disabled = true; save.textContent = t("projectData.saving");
      void options.save(request, draft.baseRevision, copy).then(async snapshot => {
        draft.baseRevision = snapshot.revision; draft.dirty = false; await options.saved();
      }).catch(error => {
        draft.error = error instanceof Error ? error.message : "Could not save the plan. Your draft is still here.";
        if (draft.error.includes("plan dependencies contain a cycle")) draft.error = "These tasks wait on each other. Remove a dependency and save again.";
        status.textContent = draft.error; status.dataset["error"] = "true";
      })
        .finally(() => { draft.saving = false; fields.disabled = false; save.textContent = t("projectData.savePlan"); options.settled(); });
    });
  };
  render();
}
