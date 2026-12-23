import { datasetConnectionTransport, supportsDatasetConnections } from "./project-dataset-connections.js";
import { mountDatasetConnections } from "./project-dataset-connections-view.js";
import type { ArtifactRef } from "@imbra/client-contracts";
import type { DatasetContext, DatasetDetail } from "./project-datasets.js";
import { ProjectDatasetExchange, exchangeScope, supportsDatasetExchange, type ProjectDatasetExchangeTransport } from "./project-dataset-exchange.js";
import { t } from "./i18n.js";

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] => {
  const value = document.createElement(tag); value.textContent = text; value.className = cls; return value;
};
const caption = (text: string) => node("p", text, "dataset-caption");
function button(text: string, action: () => void, disabled = false) {
  const value = node("button", text); value.type = "button"; value.disabled = disabled; value.addEventListener("click", action); return value;
}
function field(text: string, control: HTMLElement) { const label = node("label"); label.append(node("span", text), control); return label; }
function check(text: string, checked: boolean, change: (value: boolean) => void) {
  const control = node("input"); control.type = "checkbox"; control.checked = checked;
  control.style.cssText = "width:16px;min-width:16px;max-width:16px;flex:0 0 16px";
  control.addEventListener("change", () => change(control.checked));
  const label = node("label"); label.style.cssText = "display:flex;flex-direction:row;gap:8px;align-items:flex-start";
  const textNode = node("span", text); textNode.style.cssText = "min-width:0;overflow-wrap:anywhere";
  label.append(control, textNode); return label;
}
function source(reference: ArtifactRef) {
  const item = node("li"); item.style.overflowWrap = "anywhere";
  item.append(node("strong", reference.artifact_id), caption(t("projectData.bytes", { value: reference.media_type ?? reference.schema_id, value2: reference.size_bytes ?? t("projectData.unknown") })), caption(t("projectData.sha256", { content_sha256: reference.content_sha256 }))); return item;
}
const referenceKey = (value: ArtifactRef) => JSON.stringify([value.artifact_id, value.schema_id, value.schema_version, value.content_sha256, value.revision, value.size_bytes, value.media_type]);
type Session = { controller: ProjectDatasetExchange; root: HTMLElement; render: () => void };
const sessions = new Map<string, Session>();

/** Reuse one scoped controller across parent rerenders; leaving a scope fences its callbacks. */
export function mountProjectDatasetExchange(root: HTMLElement, transport: ProjectDatasetExchangeTransport, context: DatasetContext,
  detail: DatasetDetail, onChanged: () => void | Promise<void>): ProjectDatasetExchange {
  const key = exchangeScope(context, detail.collection), prior = sessions.get(key);
  if (prior?.controller.active && prior.controller.transport === transport) {
    prior.root = root; prior.controller.update(context, detail, onChanged); prior.render(); return prior.controller;
  }
  for (const session of sessions.values()) session.controller.dispose();
  sessions.clear();
  let active: Session;
  let composing = false;
  const controller = new ProjectDatasetExchange(transport, context, detail, () => active?.render(), onChanged, {
    getItem: key => window.localStorage.getItem(key), setItem: (key, value) => window.localStorage.setItem(key, value), removeItem: key => window.localStorage.removeItem(key),
  });
  composing = !controller.selectedDelivery;
  function render() {
    const host = active.root;
    const focused = host.contains(document.activeElement) ? document.activeElement as HTMLInputElement | HTMLTextAreaElement : null;
    const focusKey = focused?.getAttribute("data-exchange-focus"), start = focused?.selectionStart, end = focused?.selectionEnd;
    host.replaceChildren(); host.classList.add("project-dataset-exchange"); host.style.minWidth = "0";
    const heading = node("div", "", "dataset-heading");
    heading.append(node("h5", t("projectData.requestEvidenceFromACollaborator")), button(t("projectData.refreshCollaboratorRequests"), () => void controller.load(), !controller.idle)); host.append(heading);
    if (!supportsDatasetExchange(controller.context)) { host.append(caption(t("projectData.collaboratorExchangeIsNotAvailable"))); return; }
    const status = node("p", controller.error || controller.notice || (controller.busy ? t("projectData.savingCollaboratorRequest") : controller.loading ? t("projectData.loadingCollaboratorRequest") : ""), "dataset-status");
    status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite"); host.append(status);
    if (controller.pending) {
      const recovery = node("section", "", "dataset-recovery");
      recovery.append(node("strong", t("projectData.aCollaboratorRequestNeedsRecovery")), caption(t("projectData.recoverTheOriginalRequestBefore")), button(t("projectData.recoverSavedCollaboratorRequest"), () => void controller.recover(), !controller.canRecover)); host.append(recovery);
    }
    if (!controller.current) host.append(caption(controller.context.dirty ? t("projectData.saveTheProjectPlanBefore") : controller.detail.stale_reason || t("projectData.thisCollectionBelongsToAn")));
    if (!controller.destinations.length && !controller.loading) host.append(caption(t("projectData.noDestinationsAreConfiguredFor")));
    const managed = datasetConnectionTransport(controller.transport);
    if (managed && supportsDatasetConnections(controller.context)) {
      const connections = node("div"); host.append(connections);
      mountDatasetConnections(connections, managed, controller.context, () => controller.load());
    }
    if (composing) {
      const form = node("form", "", "dataset-form"), fields = node("fieldset"); fields.disabled = !controller.canPrepare;
      fields.append(node("legend", t("projectData.prepareACollaboratorRequest")));
      const destination = node("select"); destination.required = true; destination.setAttribute("data-exchange-focus", "destination");
      const empty = node("option", t("projectData.chooseAConfiguredDestination")); empty.value = ""; destination.append(empty);
      for (const item of controller.destinations) {
        const option = node("option", `${item.label}${item.mode === "synthetic" ? t("projectData.synthetic") : ""}`); option.value = item.id; option.disabled = !item.can_send; destination.append(option);
      }
      if (controller.draft.destination && !controller.destinations.some(item => item.id === controller.draft.destination)) {
        const unavailable = node("option", t("projectData.unavailableDestination", { destination: controller.draft.destination })); unavailable.value = controller.draft.destination; unavailable.disabled = true; destination.append(unavailable);
      }
      destination.value = controller.draft.destination;
      destination.addEventListener("change", () => { controller.draft.destination = destination.value; controller.saveDraft(); render(); });
      fields.append(field(t("projectData.collaborator"), destination));
      const chosen = controller.destinations.find(item => item.id === controller.draft.destination);
      if (chosen) fields.append(caption(`${chosen.integration} · ${chosen.remote_principal}`), caption(chosen.limitation));
      const requirements = node("fieldset", "", "dataset-checks"); requirements.append(node("legend", t("projectData.requirementsToRequest")));
      for (const item of controller.detail.spec.requirements) requirements.append(check(`${item.statement} · ${item.expected_fidelity}`, controller.draft.requirement_ids.includes(item.id), checked => {
        controller.draft.requirement_ids = checked ? [...new Set([...controller.draft.requirement_ids, item.id])] : controller.draft.requirement_ids.filter(id => id !== item.id); controller.saveDraft();
      }));
      fields.append(requirements);
      const instruction = node("textarea"); instruction.rows = 4; instruction.maxLength = 4000; instruction.required = true; instruction.value = controller.draft.instruction; instruction.setAttribute("data-exchange-focus", "instruction");
      instruction.addEventListener("input", () => { controller.draft.instruction = instruction.value; controller.saveDraft(); });
      fields.append(field(t("projectData.whatShouldTheCollaboratorProvide"), instruction));
      const refs = node("fieldset", "", "dataset-checks"); refs.append(node("legend", t("projectData.sourceReferencesToShare")));
      for (const ref of controller.detail.spec.sources) refs.append(check(ref.artifact_id, controller.draft.native_refs.some(item => referenceKey(item) === referenceKey(ref)), checked => {
        controller.draft.native_refs = controller.draft.native_refs.filter(item => referenceKey(item) !== referenceKey(ref));
        if (checked) controller.draft.native_refs.push(ref); controller.saveDraft();
      }));
      if (!controller.detail.spec.sources.length) refs.append(caption(t("projectData.thisCollectionHasNoSaved")));
      fields.append(refs, caption(t("projectData.prepareSavesAnImmutableRequest")));
      const prepare = node("button", t("projectData.prepareRequest")); prepare.type = "submit"; fields.append(prepare);
      if (controller.selectedDelivery) fields.append(button(t("projectData.backToPreparedRequest"), () => { composing = false; render(); }));
      form.append(fields); form.addEventListener("submit", event => { event.preventDefault(); if (form.reportValidity()) void controller.prepare().then(ok => { if (ok) composing = false; render(); }); }); host.append(form);
    }
    if (controller.selected) {
      const selected = controller.selected, document = selected.request_document;
      const request = node("section", "", "dataset-contribution"); request.style.overflowWrap = "anywhere";
      request.append(node("h6", t("projectData.preparedRequest")), node("strong", selected.destination.label), caption(`${selected.destination.integration} · ${selected.destination.remote_principal}`));
      if (selected.destination.mode === "synthetic") request.append(caption(t("projectData.syntheticDestinationThisRequestIs")));
      request.append(caption(selected.destination.limitation), node("p", document.instruction, "dataset-request-instruction"));
      const requirements = node("ul");
      for (const id of document.requirement_ids) {
        const item = controller.detail.spec.requirements.find(item => item.id === id);
        requirements.append(node("li", item ? `${item.statement}${item.acceptance ? ` — ${item.acceptance}` : ""}` : id));
      }
      request.append(node("strong", t("projectData.requestedEvidence")), requirements, caption(t("projectData.savedPlanTaskCollectionRevision", { plan_revision: document.binding.plan_revision, task: document.binding.task, content_revision: document.binding.content_revision })));
      request.append(node("strong", t("projectData.sourceReferencesIncluded")));
      const sources = node("ul"); for (const ref of document.native_refs) sources.append(source(ref)); request.append(sources);
      if (!document.native_refs.length) request.append(caption(t("projectData.noSourceReferencesAreIncluded")));
      const identity = node("details"); identity.append(node("summary", t("projectData.requestIdentityAndReceipt")), caption(t("projectData.operation", { operation: document.operation })), caption(t("projectData.requestArtifact", { artifact_id: selected.delivery.artifact.artifact_id })), caption(t("projectData.sha256", { content_sha256: selected.delivery.artifact.content_sha256 }))); request.append(identity);
      request.append(caption(t("projectData.delivery", { state: selected.delivery.state })));
      if (selected.delivery.error) request.append(caption(selected.delivery.error));
      if (["sending", "uncertain"].includes(selected.delivery.state)) request.append(caption(t("projectData.theSendMayHaveReached")));
      if (selected.delivery.state === "prepared") request.append(button(t("projectData.sendTo", { label: selected.destination.label }), () => void controller.send(), !controller.canSend));
      if (["sending", "sent", "uncertain"].includes(selected.delivery.state)) request.append(button(t("projectData.checkResponse"), () => void controller.reconcile(), !controller.canReconcile));
      if (controller.observation) {
        const observation = controller.observation;
        request.append(caption(t("projectData.responseNewContributionsReceived", { value: observation.remote_state === "TASK_STATE_COMPLETED" ? t("projectData.agentTaskCompleted") : observation.remote_state ?? observation.outcome, contributions_admitted: observation.contributions_admitted })));
        if (observation.error) request.append(caption(observation.error));
        request.append(caption(t("projectData.receivedContributionsStillRequireReview")));
      }
      host.append(request);
    } else if (controller.selectedDelivery && !controller.loading) host.append(caption(t("projectData.loadTheSavedRequestTo")));
    if (!composing) host.append(button(t("projectData.prepareAnotherRequest"), () => { composing = true; render(); }, !controller.canPrepare || ["sending", "uncertain"].includes(controller.selected?.delivery.state ?? "")));
    if (focusKey) {
      const target = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-exchange-focus="${focusKey}"]`);
      target?.focus({preventScroll:true});
      if (target && ["INPUT", "TEXTAREA"].includes(target.tagName) && start != null && end != null) try { target.setSelectionRange(start, end); } catch { /* Selects and some input types have no selection range. */ }
    }
  }
  active = { controller, root, render }; sessions.set(key, active); render(); void controller.load(); return controller;
}
