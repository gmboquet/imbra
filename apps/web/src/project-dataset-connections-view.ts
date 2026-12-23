import { ProjectDatasetConnections, datasetConnectionScope, supportsDatasetConnections, type DatasetConnection, type DatasetConnectionTransport } from "./project-dataset-connections.js";
import type { DatasetContext } from "./project-datasets.js";
import { t } from "./i18n.js";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") => { const node = document.createElement(tag); node.textContent = text; node.className = className; return node; };
const button = (label: string, action: () => void, disabled = false) => { const node = el("button", label); node.type = "button"; node.disabled = disabled; node.addEventListener("click", action); return node; };
const sessions = new Map<string, { controller: ProjectDatasetConnections; host: HTMLElement; expanded: boolean; render(): void }>();
/** Project-scoped editor persists across parent redraws; private entry never reaches browser storage. */
export function mountDatasetConnections(host: HTMLElement, transport: DatasetConnectionTransport, context: DatasetContext, onChanged: () => void | Promise<void>): ProjectDatasetConnections {
  const key = datasetConnectionScope(context), previous = sessions.get(key);
  if (previous?.controller.active && previous.controller.transport === transport) { previous.host = host; previous.controller.update(context, onChanged); previous.render(); return previous.controller; }
  for (const prior of sessions.values()) prior.controller.dispose(); sessions.clear();
  let session: { controller: ProjectDatasetConnections; host: HTMLElement; expanded: boolean; render(): void };
  const controller = new ProjectDatasetConnections(transport, context, () => session?.render(), onChanged, {
    getItem: key => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value), removeItem: key => localStorage.removeItem(key),
  });
  let focusEditor = false, focusRemoval = false;
  function openEditor(row?: DatasetConnection) { if (!controller.canEdit) return; focusEditor = true; controller.edit(row); }
  function render() {
    const root = session.host, focused = root.contains(document.activeElement) ? document.activeElement as HTMLInputElement | HTMLTextAreaElement : null;
    const focusKey = focused?.getAttribute("data-connection-focus"), start = focused?.selectionStart, end = focused?.selectionEnd;
    root.replaceChildren(); root.classList.add("dataset-connections");
    const manager = el("details"); manager.open = session.expanded || !!controller.draft || !!controller.pending;
    manager.append(el("summary", t("projectData.manageCollaborators", { length: controller.rows.length })));
    manager.addEventListener("toggle", () => { session.expanded = manager.open; });
    const content = el("div"); manager.append(content); root.append(manager);
    const heading = el("div", "", "dataset-heading"); heading.append(el("h5", t("projectData.collaboratorConnections")), button(t("projectData.addCollaborator"), () => openEditor(), !controller.canEdit), button(t("projectData.refreshConnections"), () => void controller.load(), controller.busy || controller.loading)); content.append(heading);
    if (!supportsDatasetConnections(controller.context)) { content.append(el("p", t("projectData.addingCollaboratorsRequiresTheUpdated"), "dataset-caption")); return; }
    const status = el("p", controller.error || controller.notice || (controller.busy ? t("projectData.working") : controller.loading ? t("projectData.loadingConnections") : t("projectData.connectASlackDatasetBridge")), "dataset-status"); status.setAttribute("role", "status"); content.append(status);
    if (controller.pending) {
      const recovery = el("section", "", "dataset-recovery"); recovery.append(el("strong", t("projectData.connectionSaveNeedsRecovery")), el("p", t("projectData.theOutcomeIsNotConfirmed"), "dataset-caption"), button(t("projectData.checkSavedOutcome"), () => void controller.recover(), controller.busy), button(t("projectData.retryOriginalRequest"), () => void controller.submitPending(), !controller.canRetry));
      if (controller.needsReentry) {
        const form = el("form"), fields = el("fieldset", "", "entity-fields"); fields.disabled = controller.busy || !controller.context.policy.can_manage;
        for (const [key, label] of [["recoveryToken", "Original connection token"], ...(controller.pending.body.config?.protocol === "slack" ? [["recoverySigningSecret", "Original Slack signing secret"]] : [])] as Array<["recoveryToken" | "recoverySigningSecret", string]>) {
          const wrapper = el("label", label), input = el("input"); input.type = "password"; input.autocomplete = "new-password"; input.maxLength = 4096; input.value = controller[key]; input.setAttribute("aria-label", label); input.setAttribute("data-connection-focus", key); input.setAttribute("data-exchange-focus", `connection:${key}`); input.addEventListener("input", () => controller[key] = input.value); wrapper.append(input); fields.append(wrapper);
        }
        const retry = el("button", t("projectData.retryWithOriginalCredentials")); retry.type = "submit"; fields.append(retry); form.append(fields); form.addEventListener("submit", event => { event.preventDefault(); void controller.retryWithCredentials(); }); recovery.append(form);
      }
      content.append(recovery);
    }
    let keepToFocus: HTMLButtonElement | null = null;
    for (const row of controller.rows) {
      const card = el("article", "", "connection-card"); card.dataset["connectionId"] = row.id;
      const test = row.last_test?.revision === row.revision ? row.last_test : null;
      card.append(el("strong", row.config.label), el("p", (row.config.protocol === "slack" ? (row.mode === "synthetic" ? t("projectData.slackDatasetBridgeRevisionSynthetic", { revision: row.revision }) : t("projectData.slackDatasetBridgeRevision", { revision: row.revision })) : (row.mode === "synthetic" ? t("projectData.a2aResearchAgentRevisionSynthetic", { revision: row.revision }) : t("projectData.a2aResearchAgentRevision", { revision: row.revision }))), "dataset-caption"), el("p", !row.config.enabled ? t("projectData.disabled") : test ? test.status === "passed" ? t("projectData.testPassedForThisRevision") : t("projectData.testFailedForThisRevision") : t("projectData.testThisRevisionBeforePreparing"), "dataset-caption"));
      if (test) card.append(el("p", test.summary, "dataset-caption"));
      card.append(button(t("projectData.editCollaborator"), () => openEditor(row), !controller.canEdit), button(t("projectData.testCollaborator"), () => void controller.test(row), !controller.canTest || !row.config.enabled || row.credential_status !== "stored"));
      if (!controller.context.policy.can_dispatch) card.append(el("p", t("projectData.testingRequiresProjectDispatchAccess"), "dataset-caption"));
      if (controller.removeId === row.id) {
        const keep = button(t("projectData.keepCollaborator"), () => { controller.removeId = null; render(); }, !controller.canEdit);
        card.append(el("p", t("projectData.removePreviousRequestHistoryRemains", { label: row.config.label })), button(t("projectData.removeCollaborator"), () => void controller.remove(row), !controller.canEdit || !!controller.draft), keep);
        if(focusRemoval)keepToFocus=keep;
      } else card.append(button(t("projectData.remove"), () => { controller.removeId = row.id; focusRemoval = true; render(); }, !controller.canEdit || !!controller.draft));
      content.append(card);
    }
    const draft = controller.draft;
    if (draft) {
      const form = el("form", "", "connection-form"), fields = el("fieldset", "", "entity-fields"); fields.disabled = !controller.canEdit;
      fields.append(el("legend", draft.revision ? t("projectData.editCollaborator") : t("projectData.addCollaborator")));
      function input(key: string, label: string, value: string, changed: (value: string) => void, multiline = false, password = false, parent: HTMLElement = fields) {
        const wrapper = el("label", label), control = multiline ? el("textarea") : el("input"); control.value = value; control.setAttribute("aria-label", label); control.setAttribute("data-connection-focus", key); control.setAttribute("data-exchange-focus", `connection:${key}`);
        if (control instanceof HTMLInputElement) { control.type = password ? "password" : "text"; control.autocomplete = password ? "new-password" : "off"; control.maxLength = password ? 4096 : 2048; }
        else { control.rows = key === "agent_card" ? 6 : 2; control.maxLength = key === "agent_card" ? 128_000 : 4096; }
        control.addEventListener("input", () => changed(control.value)); wrapper.append(control); parent.append(wrapper); return control;
      }
      input("label", t("projectData.connectionName"), draft.label, value => draft.label = value);
      const protocolLabel = el("label", t("projectData.collaboratorType")), protocol = el("select"); protocol.setAttribute("aria-label", t("projectData.collaboratorType")); protocol.setAttribute("data-connection-focus", "protocol"); protocol.setAttribute("data-exchange-focus", "connection:protocol");
      for (const [id, label] of [["slack", "Slack dataset bridge"], ["a2a", "A2A research agent"]] as const) { const option = el("option", label); option.value = id; protocol.append(option); }
      protocol.value = draft.protocol; protocolLabel.append(protocol); fields.append(protocolLabel);
      protocol.addEventListener("change", () => { draft.protocol = protocol.value as "slack" | "a2a"; draft.options = {}; draft.replaceCredentials = true; draft.token = ""; draft.signingSecret = ""; render(); });
      const option = (key: string, label: string, multiline = false, parent: HTMLElement = fields) => input(key, label, draft.options[key] ?? "", value => draft.options[key] = value, multiline, false, parent);
      if (draft.protocol === "slack") {
        fields.append(el("p", t("projectData.useTheExactIdsFrom"), "dataset-caption"));
        option("team", t("projectData.slackTeamId")); option("app", t("projectData.slackAppId")); option("channel", t("projectData.slackChannelId")); option("bot", t("projectData.slackBotId")); option("users", t("projectData.allowedSlackUserIdsOne"), true);
      } else {
        option("endpoint", t("projectData.agentEndpointHttps")); option("card_url", t("projectData.publicAgentCardUrlHttps")); option("remote_principal", t("projectData.collaboratorAttributionId")); option("agent_card", t("projectData.reviewedAgentCardJson"), true);
        const advanced = el("details"); advanced.append(el("summary", t("projectData.agentOptions"))); fields.append(advanced); option("tenant", t("projectData.tenantOptional"), false, advanced); option("security_scheme", t("projectData.bearerSecurityScheme"), false, advanced);
        fields.append(el("p", t("projectData.theAgentCardMustDeclare"), "dataset-caption"));
      }
      const enabled = el("input"); enabled.type = "checkbox"; enabled.checked = draft.enabled; enabled.setAttribute("aria-label", t("projectData.connectionEnabled")); enabled.addEventListener("change", () => draft.enabled = enabled.checked); const enabledLabel = el("label", t("projectData.enabled")); enabledLabel.append(enabled); fields.append(enabledLabel);
      if (draft.revision) {
        const mode = el("select"); mode.setAttribute("aria-label", t("projectData.connectionCredentials"));
        for (const [id, label] of [["keep", "Keep saved credentials"], ["replace", "Enter credentials again"]]) { const item = el("option", label); item.value = id!; mode.append(item); }
        mode.value = draft.replaceCredentials ? "replace" : "keep"; mode.addEventListener("change", () => { draft.replaceCredentials = mode.value === "replace"; draft.token = ""; draft.signingSecret = ""; render(); }); fields.append(mode);
      }
      if (draft.replaceCredentials) { input("token", draft.protocol === "slack" ? t("projectData.slackBotToken") : t("projectData.agentBearerToken"), draft.token, value => draft.token = value, false, true); if (draft.protocol === "slack") input("signing_secret", t("projectData.slackSigningSecret"), draft.signingSecret, value => draft.signingSecret = value, false, true); }
      fields.append(el("p", t("projectData.credentialsAreSavedPrivatelyBy"), "dataset-caption"));
      const current = controller.rows.find(row => row.id === draft.id);
      if (current && current.revision !== draft.revision) { const compare = el("details"); compare.append(el("summary", t("projectData.savedVersionIsNowRevision", { revision: current.revision })), el("pre", JSON.stringify(current.config, null, 2)), button(t("projectData.keepDraftAndUseCurrent"), () => controller.useCurrentRevision())); fields.append(compare); }
      const save = el("button", t("projectData.saveCollaborator")); save.type = "submit"; const actions = el("div", "", "entity-actions"); actions.append(save, button(t("projectData.cancelEdit"), () => controller.cancel())); fields.append(actions); form.append(fields); form.addEventListener("submit", event => { event.preventDefault(); void controller.save(); }); content.append(form);
    }
    if(keepToFocus){focusRemoval=false;keepToFocus.focus({preventScroll:true});}
    else if (focusEditor && draft) { focusEditor = false; root.querySelector<HTMLElement>(".connection-form")?.scrollIntoView({block:"nearest"}); root.querySelector<HTMLInputElement>('[data-connection-focus="label"]')?.focus({preventScroll:true}); }
    else if (focusKey) { const target = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-connection-focus="${focusKey}"]`); target?.focus({preventScroll:true}); if (target && start != null && end != null && ["INPUT", "TEXTAREA"].includes(target.tagName)) try { target.setSelectionRange(start, end); } catch { /* Some input types have no selection range. */ } }
  }
  session = { controller, host, expanded: false, render }; sessions.set(key, session); render(); void controller.load(); return controller;
}
