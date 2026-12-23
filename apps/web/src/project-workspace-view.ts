// Shared chat uses the optional team workspace connection established here.
import { navigationKey, readNavigation, writeNavigation } from "./workspace-navigation.js";
import type { HumanTaskPage, HumanTaskRequest, ProjectCreate, ProjectDetail, ProjectList, ProjectProgramResult, ProjectPlanSnapshot, ProjectTask, ProjectTaskPage, ProjectChangePage, WorkspacePolicy } from "@imbra/client-contracts";
import { WorkspaceGateway, WorkspaceGatewayError } from "./workspace-gateway.js";
import { localWorkspaceSessionURL, LOCAL_WORKSPACE_SESSION } from "./local-workspace-session.js";
import { mountPlanEditor, planDraft, type PlanDraft } from "./plan-editor.js";
import { localPlanChoices, loadLocalPlan } from "./plan-migration.js";
import { mountProjectResult } from "./project-result-view.js";
import { mountResearchMap, renderResearchBrief } from "./research-plan-view.js";
import { DATASET_CAPABILITY, datasetTransport } from "./project-datasets.js";
import { mountProjectDatasets } from "./project-datasets-view.js";
import { t } from "./i18n.js";
import { iconButton } from "./icons.js";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); node.textContent = text; node.className = className; return node;
}
function button(text: string, action: () => void): HTMLButtonElement {
  const node = element("button", text); node.type = "button"; node.addEventListener("click", action); return node;
}
function field(name: string, input: HTMLInputElement): HTMLLabelElement {
  const label = element("label", name); label.append(input); return label;
}
const input = (type = "text", value = ""): HTMLInputElement => {
  const node = element("input"); node.type = type; node.value = value; return node;
};
const words = (value: string): string => value.replaceAll("_", " ").replace(/\b\w/g, char => char.toUpperCase());
const message = (error: unknown): string => error instanceof Error ? error.message : t("project.theWorkspaceRequestFailed");
const resourceName = (key: string): string => ({ tokens: t("project.tokens2"), cost: t("project.cost"), cpu_seconds: t("project.cpuTime"), wall_seconds: t("project.elapsedTime"), accelerator_seconds: t("project.acceleratorTime"), memory_bytes: t("project.memory"), storage_bytes: t("project.storage"), network_bytes: t("project.network") })[key] ?? words(key);
const unitName = (unit: string): string => ({ token: t("project.tokens"), byte: t("project.bytes2"), millisecond: "ms", microcurrency: t("project.costUnits"), slot: t("project.slots") })[unit] ?? unit;
const factor = (unit: string): number => unit === "microcurrency" ? 1_000_000 : 1;
const amount = (value: number, unit: string): string => {
  if (unit === "byte" && value >= 1024) {
    const order = Math.min(5, Math.floor(Math.log(value) / Math.log(1024)));
    return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value / 1024 ** order)} ${[t("project.bytes2"), "KiB", "MiB", "GiB", "TiB", t("project.pib")][order]}`;
  }
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 }).format(value / factor(unit))} ${unitName(unit)}`;
};
function stored(key: string): string | null { try { return sessionStorage.getItem(key); } catch { return null; } }
function save(key: string, value: string): void { try { sessionStorage.setItem(key, value); } catch { /* Memory-only connections still work. */ } }

/** Durable project surface. Local draft editing is mounted separately and retains its existing data. */
export function mountProjectWorkspace(root: HTMLElement, defaultURL = "http://127.0.0.1:8733/", localWorkspace = "",
  onConnection?: (gateway: WorkspaceGateway | null, policy: WorkspacePolicy | null) => void): { refresh(): void; openConnection(): void } {
  const status = element("p", t("project.connectAWorkspaceToShare"), "workspace-status");
  status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  const connection = element("details", "", "workspace-connection");
  connection.append(element("summary", t("project.workspaceConnection")));
  const connectionForm = element("form", "", "workspace-connect-form");
  const localSession = localWorkspaceSessionURL(document.querySelector<HTMLMetaElement>('meta[name="imbra-workspace-session"]')?.content, window.location.href);
  const url = input("url", stored(`imbra.workspace-url:${defaultURL}`) || localSession || defaultURL); url.required = true;
  const token = input("password"); token.autocomplete = "off";
  token.placeholder = t("project.workspaceAccessToken");
  const connect = element("button", t("project.connect")); connect.type = "submit";
  connectionForm.append(field(t("project.workspaceAddress"), url), field(t("project.accessToken"), token), connect);
  connection.append(connectionForm, element("p", t("project.theConnectionIsKeptFor")));
  const disconnect = button(t("project.disconnectWorkspace"), () => {
    if (gateway) { try { sessionStorage.removeItem(`imbra.workspace-token:${gateway.baseURL.toString()}`); } catch { /* Memory-only connection. */ } }
    generation++; gateway = null; policy = null; selected = null; listing = null; detail = null; tasks = null; history = null; pendingCreate = null;
    onConnection?.(null, null);
    token.value = ""; disconnect.hidden = true; connection.open = false;
    save(`imbra.workspace-disconnected:${defaultURL}`, "true");
    notice(t("project.workspaceDisconnected"));
    content.replaceChildren(button(t("project.connectProjectWorkspace"), () => { connection.open = true; token.focus(); }));
  });
  disconnect.hidden = true; connection.append(disconnect);
  const toolbar = element("div", "", "workspace-toolbar"); toolbar.append(status, connection);
  const content = element("div", "", "workspace-content");
  root.replaceChildren(toolbar, content);

  let gateway: WorkspaceGateway | null = null, policy: WorkspacePolicy | null = null;
  let listing: ProjectList | null = null, selected: string | null = null;
  let detail: ProjectDetail | null = null, tasks: ProjectTaskPage | null = null, history: ProjectChangePage | null = null;
  let planHistory: ProjectChangePage | null = null, planHistoryCursor = 0;
  let humanPage: HumanTaskPage | null = null, humanCursor = 0, bindings: ProjectProgramResult | null = null;
  const humanDrafts = new Map<string, { note: string; request?: HumanTaskRequest }>();
  let tab: "overview" | "plan" | "tasks" | "timeline" | "resources" | "history" | "datasets" = "overview";
  const planDrafts = new Map<string, PlanDraft>();
  const datasetPlans = new Map<string, ProjectPlanSnapshot>();
  const navigationScope = () => gateway && policy ? navigationKey("project", [gateway.baseURL.toString(), policy.account.account, policy.principal]) : null;
  const rememberNavigation = () => { const key=navigationScope(); if(key)writeNavigation(window.localStorage,key,selected?{project:selected,tab}:{}); };
  const planKey = (id: string): string => JSON.stringify([gateway?.baseURL.toString(), policy?.principal, policy?.account.account, id]);
  let generation = 0, mutation = false, pendingCreate: { fingerprint: string; body: ProjectCreate } | null = null;
  let taskCursor = 0, historyCursor = 0, pulseCursor = 0;
  const supportsPlans = (): boolean => {
    const features = policy?.extensions["imbra.workspace:capabilities"];
    return Array.isArray(features) && features.includes("project-plans");
  };
  const supports = (feature: string): boolean => {
    const features = policy?.extensions["imbra.workspace:capabilities"];
    return Array.isArray(features) && features.includes(feature);
  };

  function notice(text: string, failed = false): void { status.textContent = text; status.dataset["error"] = String(failed); }
  async function perform(action: () => Promise<void>): Promise<void> {
    if (mutation) return;
    mutation = true; root.setAttribute("aria-busy", "true");
    try { await action(); } catch (error) { notice(message(error), true); }
    finally { mutation = false; root.setAttribute("aria-busy", "false"); }
  }
  async function loadList(after: string | null = null): Promise<void> {
    if (!gateway) return;
    const current = ++generation;
    const [nextPolicy, nextList] = await Promise.all([gateway.policy(), gateway.projects(after)]);
    if (current !== generation) return;
    policy = nextPolicy; listing = nextList; selected = null; detail = null;
    rememberNavigation(); renderList(); notice(t("project.connected", { principal: policy.principal }));
  }
  async function loadProject(id: string, reconcile = false): Promise<void> {
    if (!gateway) return;
    const current = ++generation;
    if (reconcile && policy?.can_manage) {
      const pulse = await gateway.pulse(id, pulseCursor);
      if (current !== generation) return;
      pulseCursor = pulse.after === pulseCursor ? 0 : pulse.after;
    }
    const [nextDetail, nextTasks, nextHistory, nextPlan, nextPlanHistory] = await Promise.all([
      gateway.project(id), gateway.tasks(id, taskCursor), gateway.changes(id, historyCursor), supportsPlans() ? gateway.plan(id) : Promise.resolve(null),
      supportsPlans() ? gateway.planHistory(id, planHistoryCursor) : Promise.resolve(null),
    ]);
    if (current !== generation) return;
    if (selected !== id || humanPage?.plan_revision !== nextPlan?.revision) humanCursor = 0;
    const [nextHumans, nextBindings] = await Promise.all([
      nextPlan?.revision && supports("project-human-tasks") ? gateway.humanTasks(id, nextPlan.revision, humanCursor) : Promise.resolve(null),
      nextPlan?.revision && supports("project-programs") ? gateway.programBindings(id, nextPlan.revision) : Promise.resolve(null),
    ]);
    if (current !== generation) return;
    if (nextPlan) datasetPlans.set(planKey(id), nextPlan);
    const cached = planDrafts.get(planKey(id));
    if (nextPlan && (!cached || (!cached.dirty && !cached.saving))) {
      const draft = planDraft(nextPlan);
      if (!nextPlan.plan) draft.plan.objective = nextDetail.project.title;
      planDrafts.set(planKey(id), draft);
    }
    selected = id; detail = nextDetail; tasks = nextTasks; history = nextHistory;
    planHistory = nextPlanHistory;
    humanPage = nextHumans; bindings = nextBindings;
    renderDetail(); notice(t("project.savedInWorkspaceUpdated", { toLocaleTimeString: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }));
  }
  function resourceInputs(limits: WorkspacePolicy["account"]["resources"]): Map<string, HTMLInputElement> {
    const result = new Map<string, HTMLInputElement>();
    for (const [name, line] of Object.entries(limits)) {
      const control = input("number", String(line.available / factor(line.unit)));
      control.min = "0"; control.max = String(line.ceiling / factor(line.unit)); control.step = String(1 / factor(line.unit));
      control.required = true; result.set(name, control);
    }
    return result;
  }
  function renderList(): void {
    if (!policy || !listing) return;
    content.replaceChildren();
    const head = element("div", "", "workspace-section-heading");
    head.append(element("h3", t("project.yourProjects")), iconButton("refresh", t("project.refreshProjects"), () => void perform(() => loadList())));
    content.append(head);
    if (policy.can_manage) {
      const form = element("form", "", "workspace-create");
      const title = input(); title.required = true; title.maxLength = 1000; title.placeholder = t("project.whatDoYouWantTo");
      const advanced = element("details"); advanced.append(element("summary", t("project.projectLimits")));
      const fields = resourceInputs(policy.account.resources);
      for (const [name, control] of fields) advanced.append(field(`${resourceName(name)} (${unitName(policy.account.resources[name]!.unit)})`, control));
      advanced.append(element("p", t("project.projectsDrawFromTheSame")));
      const submit = element("button", t("project.createProject")); submit.type = "submit";
      form.append(field(t("project.newProject"), title), submit, advanced); content.append(form);
      form.addEventListener("submit", event => {
        event.preventDefault(); if (!gateway || !policy || !form.reportValidity()) return;
        const limits: ProjectCreate["limits"] = {};
        for (const [name, control] of fields) {
          const parent = policy.account.resources[name]!;
          const quantity = Number(control.value) * factor(parent.unit);
          const rounded = Math.round(quantity);
          if (!Number.isSafeInteger(rounded) || Math.abs(quantity - rounded) > 1e-6) { notice(t("project.useWholeResourceUnitsWithin"), true); return; }
          limits[name] = { unit: parent.unit, ceiling: rounded, renewable: parent.renewable };
        }
        const values = { title: title.value.trim(), limits, max_active: Math.min(policy.max_active, 64), max_outstanding: policy.max_outstanding };
        const fingerprint = JSON.stringify(values);
        if (pendingCreate?.fingerprint !== fingerprint) pendingCreate = { fingerprint, body: { schema_version: "1.0.0", id: `project-${crypto.randomUUID()}`, ...values, extensions: {} } };
        const body = pendingCreate.body;
        void perform(async () => {
          submit.disabled = true;
          try {
            await gateway!.create(body); pendingCreate = null; taskCursor = historyCursor = planHistoryCursor = pulseCursor = 0; tab = supportsPlans() ? "plan" : "overview";
            await loadProject(body.id);
          } finally { submit.disabled = false; }
        });
      });
    }
    if (!listing.items.length) content.append(element("p", t("project.createAProjectToKeep"), "workspace-empty"));
    const cards = element("div", "", "workspace-project-grid");
    for (const project of listing.items) {
      const card = button("", () => {
        taskCursor = historyCursor = planHistoryCursor = pulseCursor = 0; tab = "overview";
        void perform(() => loadProject(project.id));
      });
      card.className = "workspace-project-card";
      card.append(element("strong", project.title), element("span", project.state === "active" ? t("project.openProject") : words(project.state)), element("small", t("project.revision2", { revision: project.revision })));
      cards.append(card);
    }
    content.append(cards);
    if (listing.next_cursor) content.append(button(t("project.nextProjects"), () => void perform(() => loadList(listing!.next_cursor))));
    if (listing.items.length && listing.items[0]!.id !== "") content.append(element("p", t("project.showingUpTo50Projects"), "workspace-caption"));
  }
  function renderDetail(): void {
    if (!detail || !selected || !tasks || !history) return;
    rememberNavigation();
    content.replaceChildren();
    const id = selected, project = detail.project;
    const heading = element("div", "", "workspace-section-heading");
    heading.append(button(t("project.allProjects"), () => void perform(() => loadList())), element("h3", project.title), iconButton("refresh", t("project.refreshStatus"), () => void perform(() => loadProject(id, true))));
    content.append(heading);
    const nav = element("div", "", "workspace-tabs"); nav.setAttribute("role", "tablist"); nav.setAttribute("aria-label", t("project.projectViews"));
    if (tab === "datasets" && !supports(DATASET_CAPABILITY)) tab = "overview";
    const views = supports(DATASET_CAPABILITY) ? ["overview", "plan", "datasets", "tasks", "timeline", "resources", "history"] as const : ["overview", "plan", "tasks", "timeline", "resources", "history"] as const;
    for (const name of views) {
      const control = button(words(name), () => { tab = name; renderDetail(); content.querySelector<HTMLElement>(`[data-project-tab="${name}"]`)?.focus(); });
      control.setAttribute("role", "tab"); control.setAttribute("aria-selected", String(tab === name)); control.dataset["projectTab"] = name;
      control.addEventListener("keydown", event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault(); const buttons = Array.from(nav.querySelectorAll("button")); const index = buttons.indexOf(control);
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.click();
      });
      control.tabIndex = tab === name ? 0 : -1; nav.append(control);
    }
    content.append(nav);
    const panel = element("section", "", "workspace-project-panel"); panel.setAttribute("role", "tabpanel"); panel.setAttribute("aria-label", words(tab)); content.append(panel);
    function executionDetails(row: HTMLElement, task: ProjectTask): void {
      if (task.assignee) row.append(element("small", t("project.assignedTo", { assignee: task.assignee }), "workspace-expert"));
      if (task.error) row.append(element("p", task.error, "workspace-error"));
      if (task.result) {
        if (gateway && supports("project-results")) mountProjectResult(row, gateway, id, task.id);
        else row.append(element("p", t("project.aResultIsRecordedThis"), "workspace-caption"));
        const receipt = element("details", "", "workspace-expert"); receipt.append(element("summary", t("project.executionRecord")), element("pre", task.result)); row.append(receipt);
      }
    }
    if (tab === "overview") {
      const metrics = element("div", "", "workspace-metrics");
      const total = Object.values(detail.counts).reduce((a, b) => a + b, 0);
      for (const [name, value] of [["Work items", total], ["Results", detail.counts["completed"] ?? 0], ["Awaiting results", detail.counts["submitted"] ?? 0], ["Need attention", (detail.counts["budget_blocked"] ?? 0) + (detail.counts["failed"] ?? 0) + (detail.counts["blocked"] ?? 0)]] as const) {
        const metric = element("div"); metric.append(element("strong", value.toLocaleString()), element("span", name)); metrics.append(metric);
      }
      panel.append(metrics, element("p", project.state === "active" ? t("project.openReadyWhenYouAre") : words(project.state)));
      const plan = planDrafts.get(planKey(id))?.plan;
      if (plan) {
        const draft = planDrafts.get(planKey(id))!;
        panel.append(renderResearchBrief(plan, draft.dirty));
        const humans = plan.tasks.filter(task => task.kind === "human").length;
        panel.append(element("p", (plan.tasks.length === 1 ? (humans === 1 ? t("project.plannedTaskHumanTask", { length: plan.tasks.length, humans }) : t("project.plannedTaskHumanTasks", { length: plan.tasks.length, humans })) : (humans === 1 ? t("project.plannedTasksHumanTask", { length: plan.tasks.length, humans }) : t("project.plannedTasksHumanTasks", { length: plan.tasks.length, humans }))), "workspace-caption"));
      }
      const ready = humanPage?.items.filter(task => task.can_complete) ?? [];
      if (ready.length) {
        const attention = element("section", "", "workspace-next-steps"); attention.append(element("h4", t("project.readyForYou")));
        for (const task of ready.slice(0, 3)) attention.append(element("p", plan?.tasks.find(item => item.id === task.task)?.title ?? task.task));
        attention.append(button(t("project.openYourTasks"), () => { tab = "tasks"; renderDetail(); content.querySelector<HTMLElement>('[data-project-tab="tasks"]')?.focus(); })); panel.append(attention);
      }
      if (!total) panel.append(element("p", t("project.noWorkHasStartedYet"), "workspace-empty"));
      if (policy?.can_dispatch && project.state === "active" && ((detail.counts["queued"] ?? 0) + (detail.counts["budget_blocked"] ?? 0) > 0)) {
        panel.append(button(t("project.startReadyWork"), () => void perform(async () => { await gateway!.dispatch(id); await loadProject(id, true); })));
      }
      if (plan?.tasks.length) {
        const draft = planDrafts.get(planKey(id))!;
        mountResearchMap(panel, plan, { work: tasks.items, bindings, humans: humanPage, dirty: draft.dirty, revision: draft.baseRevision });
      }
      if (policy?.can_manage && project.state === "active") {
        const cancellation = element("details"); cancellation.append(element("summary", t("project.stopThisProject")));
        const form = element("form", "", "workspace-cancel"); const reason = input(); reason.required = true; reason.maxLength = 2000;
        const submit = element("button", t("project.cancelProject")); submit.type = "submit";
        form.append(element("p", t("project.pendingTasksWillStopRunning")), field(t("project.reason"), reason), submit);
        form.addEventListener("submit", event => { event.preventDefault(); if (form.reportValidity()) void perform(async () => { await gateway!.cancel(id, project.revision, reason.value); await loadProject(id, true); }); });
        cancellation.append(form); panel.append(cancellation);
      }
    } else if (tab === "datasets") {
      const transport = datasetTransport(gateway), snapshot = datasetPlans.get(planKey(id));
      if (!transport || !snapshot || !policy) panel.append(element("p", t("project.datasetGatheringNeedsAWorkspace")));
      else mountProjectDatasets(panel, transport, { endpoint: gateway!.baseURL.toString(), project: id, policy, plan: snapshot, dirty: planDrafts.get(planKey(id))?.dirty ?? false });
    } else if (tab === "plan") {
      const key = planKey(id), connected = gateway;
      const draft = planDrafts.get(key);
      if (!supportsPlans() || !draft) {
        panel.append(element("p", t("project.thisWorkspaceDoesNotYet")));
      } else {
        mountPlanEditor(panel, draft, {
          principal: policy!.principal, editable: policy!.can_manage,
          localPlans: localPlanChoices(localWorkspace), importLocal: id => loadLocalPlan(localWorkspace, id),
          save: (request, revision, plan) => connected!.savePlan(id, revision, request, plan),
          saved: async () => {
            if (gateway === connected && selected === id) {
              draft.saving = false;
              await loadProject(id);
            }
          },
          reload: async () => {
            const snapshot = await connected!.plan(id);
            planDrafts.set(key, planDraft(snapshot));
            if (gateway === connected && selected === id && tab === "plan") renderDetail();
          },
          settled: () => { if (gateway === connected && selected === id && tab === "plan") renderDetail(); },
        });
      }
    } else if (tab === "resources") {
      panel.append(element("p", t("project.reservedIncludesWorkWhoseFinal")));
      for (const [key, line] of Object.entries(detail.balance.resources)) {
        const row = element("div", "", "workspace-resource");
        row.append(element("h4", resourceName(key)), element("p", t("project.usedReserved", { amount: amount(line.spent, line.unit), amount2: amount(line.reserved, line.unit) })));
        const bar = element("progress"); bar.max = line.ceiling || 1; bar.value = line.spent + line.reserved; bar.setAttribute("aria-label", t("project.committed", { resourceName: resourceName(key) })); row.append(bar);
        row.append(element("p", t("project.availableOf", { amount: amount(line.available, line.unit), amount2: amount(line.ceiling, line.unit) })));
        const parent = detail.parent_balance.resources[key]; if (parent) row.append(element("small", t("project.sharedAccountAvailable", { amount: amount(parent.available, parent.unit) })));
        if (policy?.can_manage && parent) {
          const edit = element("details"); edit.append(element("summary", t("project.adjustLimit")));
          const form = element("form"); const value = input("number", String(line.ceiling / factor(line.unit)));
          value.min = String((line.spent + line.reserved) / factor(line.unit)); value.max = String(parent.ceiling / factor(line.unit)); value.step = String(1 / factor(line.unit)); value.required = true;
          const submit = element("button", t("project.saveLimit")); submit.type = "submit"; form.append(field(t("project.newLimit", { toLowerCase: resourceName(key).toLowerCase() }), value), submit);
          form.addEventListener("submit", event => { event.preventDefault(); if (!form.reportValidity()) return; const ceiling = Math.round(Number(value.value) * factor(line.unit));
            void perform(async () => { await gateway!.reviseLimit(id, detail!.balance.revision, key, ceiling); await loadProject(id); }); });
          edit.append(form); row.append(edit);
        }
        panel.append(row);
      }
    } else if (tab === "tasks" || tab === "timeline") {
      const draft = planDrafts.get(planKey(id));
      if (draft && (draft.plan.tasks.length || draft.plan.milestones.length)) {
        panel.append(element("h4", tab === "timeline" ? t("project.planTimeline") : t("project.plannedWork")));
        if (draft.dirty) panel.append(element("p", t("project.thisViewIncludesYourUnsaved"), "workspace-caption"));
        const entries = tab === "timeline" ? [
          ...draft.plan.milestones.map(item => ({ id: item.id, title: item.title, due: item.due, kind: "Milestone" })),
          ...draft.plan.tasks.map(item => ({ id: item.id, title: item.title, due: item.due, kind: item.kind === "human" ? item.assignee === policy?.principal ? "You" : "Human task" : "Imbra" })),
        ].sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999")) : draft.plan.tasks.map(item => ({ id: item.id, title: item.title, due: item.due, kind: item.kind === "human" ? item.assignee === policy?.principal ? "You" : "Human task" : "Imbra" }));
        const planned = element("ol", "", "workspace-tasks");
        for (const entry of entries) {
          const row = element("li");
          const work = entry.kind === "Milestone" ? undefined : tasks.items.find(task => task.id === bindings?.tasks[entry.id]);
          const human = entry.kind === "Milestone" ? undefined : humanPage?.items.find(task => task.task === entry.id);
          const state = human?.completion ? t("project.done") : work ? words(work.state) : human?.can_complete ? t("project.readyForYou") : entry.kind;
          row.append(element("strong", entry.title || t("project.untitled")), element("span", state, "workspace-state"), element("small", entry.due ? t("project.due", { due: entry.due }) : t("project.noDateSet")));
          if (work) executionDetails(row, work);
          if (human?.completion) {
            const completion = element("details"); completion.append(element("summary", t("project.completedBy", { actor: human.completion.actor })), element("p", human.completion.note), element("small", new Date(human.completion.completed_at).toLocaleString()));
            if (human.completion.plan_revision !== humanPage?.plan_revision) completion.append(element("small", t("project.recordedInPlanRevisionRetained", { plan_revision: human.completion.plan_revision })));
            row.append(completion);
          } else if (human) {
            if (human.waiting_for.length) row.append(element("p", t("project.waitingFor", { join: human.waiting_for.map(id => draft.plan.tasks.find(task => task.id === id)?.title ?? id).join(", ") }), "workspace-caption"));
            if (draft.dirty) row.append(element("p", t("project.saveOrDiscardYourPlan"), "workspace-caption"));
            else if (human.can_complete && gateway && humanPage) {
              const key = `${planKey(id)}:${humanPage.plan_revision}:${entry.id}`;
              const saved = humanDrafts.get(key) ?? { note: "" }; humanDrafts.set(key, saved);
              const disclosure = element("details"); disclosure.append(element("summary", t("project.markDone")));
              const form = element("form", "", "workspace-human-completion"), note = element("textarea"); note.required = true; note.maxLength = 4000; note.rows = 3; note.value = saved.note;
              const label = element("label", t("project.completionNote")); label.append(note);
              const submit = element("button", t("project.recordCompletion")); submit.type = "submit";
              form.append(label, element("p", t("project.recordWhatYouCompletedOr"), "workspace-caption"), submit); disclosure.append(form); row.append(disclosure);
              note.addEventListener("input", () => { saved.note = note.value; delete saved.request; });
              form.addEventListener("submit", event => {
                event.preventDefault(); if (!form.reportValidity()) return;
                saved.request ??= { schema_version: "1.0.0", plan_revision: humanPage!.plan_revision, task: entry.id, request: `human-${crypto.randomUUID()}`, note: saved.note.trim(), evidence: [], extensions: {} };
                const request = saved.request;
                void perform(async () => { submit.disabled = true; try { await gateway!.completeHumanTask(id, request); humanDrafts.delete(key); await loadProject(id, true); } finally { submit.disabled = false; } });
              });
            }
          }
          planned.append(row);
        }
        panel.append(planned);
        if (humanCursor) panel.append(button(t("project.firstHumanTasks"), () => { humanCursor = 0; void perform(() => loadProject(id)); }));
        if (humanPage?.next_cursor) panel.append(button(t("project.nextHumanTasks"), () => { humanCursor = humanPage!.next_cursor!; void perform(() => loadProject(id)); }));
      }
      const included = new Set(bindings && draft ? draft.plan.tasks.map(task => bindings!.tasks[task.id]) : []);
      const additional = tasks.items.filter(task => !included.has(task.id));
      if (additional.length) panel.append(element("h4", t("project.additionalExecutionTasks")));
      if (!tasks.items.length && !draft?.plan.tasks.length) panel.append(element("p", t("project.noWorkHasBeenAdded"), "workspace-empty"));
      const rows = tab === "timeline" ? [...additional].sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999")) : additional;
      const list = element("ol", "", "workspace-tasks");
      for (const task of rows) {
        const row = element("li"); row.append(element("strong", task.title), element("span", words(task.state), "workspace-state"));
        row.append(element("small", [task.milestone, task.due ? t("project.due", { due: task.due }) : ""].filter(Boolean).join(" · ")));
        executionDetails(row, task);
        list.append(row);
      }
      panel.append(list);
      if (taskCursor || tasks.next_cursor) panel.append(element("p", t("project.executionDetailsCoverUpTo"), "workspace-caption"));
      if (taskCursor) panel.append(button(t("project.firstTasks"), () => { taskCursor = 0; void perform(() => loadProject(id)); }));
      if (tasks.next_cursor) panel.append(button(t("project.nextTasks"), () => { taskCursor = tasks!.next_cursor!; void perform(() => loadProject(id)); }));
    } else {
      if (planHistory) {
        panel.append(element("h4", t("project.planRevisions")));
        const revisions = element("ol", "", "workspace-tasks");
        for (const change of planHistory.items) {
          const row = element("li"); row.append(element("strong", t("project.planRevision", { revision: change.revision })), element("small", t("project.savedBy", { String: String(change.detail["author"] ?? "Unknown") }))); revisions.append(row);
        }
        panel.append(revisions);
        if (!planHistory.items.length) panel.append(element("p", t("project.noSavedPlanRevisionsOn"), "workspace-empty"));
        if (planHistoryCursor) panel.append(button(t("project.firstPlanRevisions"), () => { planHistoryCursor = 0; void perform(() => loadProject(id)); }));
        if (planHistory.next_cursor) panel.append(button(t("project.nextPlanRevisions"), () => { planHistoryCursor = planHistory!.next_cursor!; void perform(() => loadProject(id)); }));
      }
      panel.append(element("h4", t("project.executionChanges")));
      if (!history.items.length) panel.append(element("p", t("project.noExecutionChangesOnThis"), "workspace-empty"));
      const list = element("ol", "", "workspace-tasks");
      for (const change of history.items) {
        const row = element("li"); row.append(element("strong", t("project.revision", { revision: change.revision, words: words(String(change.detail["action"] ?? "Updated")) })));
        const record = element("details"); record.append(element("summary", t("project.details")), element("pre", JSON.stringify(change.detail, null, 2))); row.append(record); list.append(row);
      }
      panel.append(list);
      if (historyCursor) panel.append(button(t("project.firstRevisions"), () => { historyCursor = 0; void perform(() => loadProject(id)); }));
      if (history.next_cursor) panel.append(button(t("project.nextRevisions"), () => { historyCursor = history!.next_cursor!; void perform(() => loadProject(id)); }));
    }
  }
  async function connectToWorkspace(): Promise<void> {
    const address = new URL(url.value.endsWith("/") ? url.value : `${url.value}/`).toString();
    const secret = address === localSession ? LOCAL_WORKSPACE_SESSION : token.value || stored(`imbra.workspace-token:${address}`) || "";
    const next = new WorkspaceGateway(address, () => secret);
    const nextPolicy = await next.policy(); // Retain an existing connection if the replacement fails.
    gateway = next; policy = nextPolicy; generation++; pendingCreate = null;
    onConnection?.(gateway, policy);
    if (address !== localSession) save(`imbra.workspace-token:${address}`, secret);
    save(`imbra.workspace-url:${defaultURL}`, address); save(`imbra.workspace-disconnected:${defaultURL}`, "false");
    token.value = ""; connection.open = false; disconnect.hidden = false;
    const key = navigationScope(), previous = key ? readNavigation(window.localStorage, key) : {};
    await loadList();
    if (previous.project) {
      tab = (previous.tab ?? "overview") as typeof tab;
      try { await loadProject(previous.project); }
      catch { notice(t("project.thePreviousProjectCouldNot"), true); }
    }
  }
  connectionForm.addEventListener("submit", event => { event.preventDefault(); if (connectionForm.reportValidity()) void perform(connectToWorkspace); });
  /*
   * The probe at start-up, quietly.
   *
   * Outside the desktop shell nothing answers at the local session path, so the first thing under an
   * optional heading was a red "Workspace request failed (404)." — a status code for something nobody
   * had asked for. Nothing connected is the ordinary state, and is said as one.
   */
  async function connectAutomatically(): Promise<void> {
    try { await connectToWorkspace(); }
    catch (error) {
      if (!(url.value === localSession && error instanceof WorkspaceGatewayError && error.status === 404)) throw error;
      notice(t("project.noTeamWorkspaceConnected"));
      content.replaceChildren(button(t("project.connectProjectWorkspace"), () => { connection.open = true; token.focus(); }));
    }
  }
  if (stored(`imbra.workspace-disconnected:${defaultURL}`) !== "true"
      && (url.value === localSession || stored(`imbra.workspace-token:${new URL(url.value).toString()}`))) void perform(connectAutomatically);
  else content.append(button(t("project.connectProjectWorkspace"), () => { connection.open = true; token.focus(); }));
  return { refresh: () => { if (gateway) void perform(() => selected ? loadProject(selected, true) : loadList()); },
    openConnection: () => { connection.open = true; token.focus(); } };
}
