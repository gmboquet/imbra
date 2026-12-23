import { exchangeTransport, supportsDatasetExchange } from "./project-dataset-exchange.js";
import { mountProjectDatasetExchange } from "./project-dataset-exchange-view.js";
import type { ArtifactRef, LibrarySummary } from "@imbra/client-contracts";
import { ProjectDatasets, datasetDownstreamTasks, type DatasetContext, type DatasetContribution, type DatasetContributionInput, type DatasetRequirement, type DatasetSpec, type ProjectDatasetTransport } from "./project-datasets.js";
import { t } from "./i18n.js";

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] => {
  const value = document.createElement(tag); value.textContent = text; value.className = cls; return value;
};
function button(text: string, action: () => void, disabled = false) { const value = node("button", text); value.type = "button"; value.disabled = disabled; value.addEventListener("click", action); return value; }
function field(label: string, control: HTMLElement) { const value = node("label", label); value.append(control); return value; }
function input(value: string, change: (value: string) => void, required = false, multiline = false) {
  const control = multiline ? node("textarea") : node("input"); control.value = value; control.required = required; control.maxLength = multiline ? 4000 : 1000;
  if (control instanceof HTMLTextAreaElement) control.rows = 3;
  control.addEventListener("input", () => change(control.value)); return control;
}
function select<T extends string>(value: T, options: Array<[T, string]>, change: (value: T) => void) {
  const control = node("select"); for (const [key, title] of options) { const option = node("option", title); option.value = key; control.append(option); }
  control.value = value; control.addEventListener("change", () => change(control.value as T)); return control;
}
const caption = (text: string) => node("p", text, "dataset-caption");
function disclosure(title: string, ...children: HTMLElement[]) { const detail = node("details"); detail.append(node("summary", title), ...children); return detail; }
const labels = { "needs-work": "Needs work", include: "Included for curation", exclude: "Excluded" };
const fidelityName = (value: string) => ({ native: t("projectData.originalNativeData"), lossless: t("projectData.losslessTransformation"), lossy: t("projectData.lossDeclared"), unknown: t("projectData.notSpecified"), "declared-loss": t("projectData.declaredTransformationsAllowed"), unspecified: t("projectData.notSpecified") })[value] ?? value;
const sessions = new Map<string, { controller: ProjectDatasets; root: HTMLElement; render: () => void }>();

/** Mounted within Projects; requests/results use the same project, plan and task identities. */
export function mountProjectDatasets(root: HTMLElement, transport: ProjectDatasetTransport, context: DatasetContext): ProjectDatasets {
  const key = JSON.stringify([context.endpoint, context.policy.account.account, context.policy.principal, context.project, context.plan.revision, context.plan.digest, context.dirty, context.policy.can_manage, context.policy.can_dispatch]);
  const prior = sessions.get(key);
  if (prior && prior.controller.transport === transport) { prior.root = root; prior.render(); return prior.controller; }
  for (const [savedKey, session] of sessions) if (savedKey !== key) { session.controller.dispose(); sessions.delete(savedKey); }
  let active: { controller: ProjectDatasets; root: HTMLElement; render: () => void };
  let creating = false, adding = false, libraryLoading = false, libraryError = "", query = "", libraryNext: number | null = null, libraryGeneration = 0;
  let library: LibrarySummary[] = [], chosen: Pick<LibrarySummary, "work" | "path" | "source"> | null = null;
  let draftSpec: DatasetSpec = { title: "", purpose: "", requirements: [], downstream_tasks: [], sources: [] };
  let task = "";
  const sourceDraft = { kind: "", owner: "", coverage: "", fidelity: "unknown", unitName: "", unit: "", limitations: "", requirements: [] as string[] };
  const supporting: Record<"metadata" | "quality" | "loss" | "calibration" | "sensor" | "simulation", ArtifactRef[]> = { metadata: [], quality: [], loss: [], calibration: [], sensor: [], simulation: [] };
  const reviewDrafts = new Map<string, { disposition: "include" | "exclude" | "needs-work"; reason: string; requirements: string[] }>();
  let versionName = "";
  const expanded = new Set<string>();
  function keepDisclosure(key: string, title: string, ...children: HTMLElement[]) {
    const value = disclosure(title, ...children); value.open = expanded.has(key);
    value.addEventListener("toggle", () => { if (value.isConnected) { if (value.open) expanded.add(key); else expanded.delete(key); } });
    return value;
  }
  const controller = new ProjectDatasets(transport, context, () => active?.render(), {
    getItem: key => window.localStorage.getItem(key), setItem: (key, value) => window.localStorage.setItem(key, value), removeItem: key => window.localStorage.removeItem(key),
  });
  const pending = controller.pending ?? controller.rejectedDraft;
  if (pending?.action === "create") { creating = true; task = pending.body["task"] as string; draftSpec = structuredClone(pending.body["spec"] as DatasetSpec); }
  if (pending?.action === "contribute") {
    const saved = pending.body["contribution"] as DatasetContributionInput; adding = true;
    chosen = { work: "", path: saved.source_locator, source: saved.native };
    const unit = Object.entries(saved.units)[0];
    Object.assign(sourceDraft, { kind: saved.source_kind, owner: saved.source_owner, coverage: saved.coverage ?? "", fidelity: saved.fidelity, unitName: unit?.[0] ?? "", unit: unit?.[1] ?? "", limitations: saved.limitations.join("\n"), requirements: saved.requirement_ids });
    for (const key of Object.keys(supporting) as Array<keyof typeof supporting>) supporting[key] = structuredClone(saved[key]);
  }
  if (pending?.action === "review") { expanded.add(`review:${pending.collection}:${pending.body["contribution_id"]}`); reviewDrafts.set(`${pending.collection}:${pending.body["contribution_id"]}`, { disposition: pending.body["disposition"] as "include" | "exclude" | "needs-work", reason: pending.body["reason"] as string, requirements: pending.body["requirement_ids"] as string[] }); }
  if (pending?.action === "freeze") versionName = pending.body["version"] as string;
  let draftCollection = pending?.collection ?? null;
  function switchDraftCollection(collection: string) {
    if (draftCollection === collection) return;
    if (draftCollection) controller.drafts.set(`source:${draftCollection}`, structuredClone({ chosen, sourceDraft, supporting, versionName }));
    const saved = controller.drafts.get(`source:${collection}`) as { chosen: typeof chosen; sourceDraft: typeof sourceDraft; supporting: typeof supporting; versionName: string } | undefined;
    chosen = saved?.chosen ?? null; versionName = saved?.versionName ?? ""; adding = false;
    Object.assign(sourceDraft, saved?.sourceDraft ?? { kind: "", owner: "", coverage: "", fidelity: "unknown", unitName: "", unit: "", limitations: "", requirements: [] });
    for (const key of Object.keys(supporting) as Array<keyof typeof supporting>) supporting[key] = saved?.supporting[key] ?? [];
    draftCollection = collection;
  }
  const scope = () => active.root;
  function checks(title: string, options: Array<{ id: string; title: string }>, selected: string[], update: (value: string[]) => void) {
    const group = node("fieldset", "", "dataset-checks"); group.append(node("legend", title)); let values = [...selected];
    for (const item of options) {
      const control = node("input"); control.type = "checkbox"; control.checked = selected.includes(item.id);
      control.addEventListener("change", () => update(values = control.checked ? [...new Set([...values, item.id])] : values.filter(id => id !== item.id)));
      const label = node("label"); label.append(control, node("span", item.title)); group.append(label);
    }
    return group;
  }
  const taskTitle = (id: string) => context.plan.plan?.tasks.find(item => item.id === id)?.title ?? id;
  function createForm(): HTMLElement {
    const form = node("form", "", "dataset-form"), fields = node("fieldset"); fields.disabled = !controller.canWrite || !!controller.pending;
    fields.append(node("legend", t("projectData.gatherADataset")), field(t("projectData.datasetName"), input(draftSpec.title, value => draftSpec.title = value, true)),
      field(t("projectData.whatIsThisDatasetFor"), input(draftSpec.purpose, value => draftSpec.purpose = value, true, true)));
    const tasks = select(task, [["", "Choose a project task"], ...(context.plan.plan?.tasks ?? []).map(item => [item.id, item.title] as [string,string])], value => { task = value; const allowed = datasetDownstreamTasks(context.plan, task); draftSpec.downstream_tasks = draftSpec.downstream_tasks.filter(id => allowed.some(item => item.id === id)); render(); }); tasks.required = true;
    fields.append(field(t("projectData.collectionTask"), tasks));
    const requirements = node("section", "", "dataset-requirements-editor"); requirements.append(node("h5", t("projectData.dataRequirements")), caption(t("projectData.stateTheCoverageUnitsAccuracy")));
    draftSpec.requirements.forEach((requirement, index) => {
      const row = node("div", "", "dataset-requirement-editor"); row.append(field(t("projectData.requirement", { value: index + 1 }), input(requirement.statement, value => requirement.statement = value, true)),
        field(t("projectData.acceptanceForRequirement", { value: index + 1 }), input(requirement.acceptance, value => requirement.acceptance = value, true, true)),
        field(t("projectData.fidelityForRequirement", { value: index + 1 }), select(requirement.expected_fidelity, [["unspecified", "Not specified yet"], ["native", "Original native data required"], ["lossless", "Lossless transformation allowed"], ["declared-loss", "Declared transformations allowed"]], value => requirement.expected_fidelity = value)),
        button(t("projectData.removeRequirement", { value: index + 1 }), () => { draftSpec.requirements = draftSpec.requirements.filter(item => item.id !== requirement.id); render(); })); requirements.append(row);
    });
    requirements.append(button(t("projectData.addDataRequirement"), () => { draftSpec.requirements.push({ id: `requirement-${crypto.randomUUID()}`, statement: "", acceptance: "", expected_fidelity: "unspecified" }); render(); }, draftSpec.requirements.length >= 100)); fields.append(requirements);
    const downstream = datasetDownstreamTasks(context.plan, task).map(item => ({ id: item.id, title: item.title }));
    if (downstream.length) fields.append(keepDisclosure("downstream", t("projectData.workThatWillUseThis"), checks(t("projectData.downstreamTasks"), downstream, draftSpec.downstream_tasks, value => draftSpec.downstream_tasks = value), caption(t("projectData.forExampleASimulationAnalysis"))));
    const submit = node("button", t("projectData.createDatasetCollection")); submit.type = "submit"; fields.append(submit, button(t("projectData.backToDatasets"), () => { creating = false; render(); })); form.append(fields);
    form.addEventListener("submit", event => { event.preventDefault(); if (!form.reportValidity()) return; if (!draftSpec.requirements.length) { controller.error = "Add at least one data requirement."; render(); return; }
      void controller.act("create", { task, spec: structuredClone(draftSpec) }).then(ok => { if (ok) { creating = false; draftSpec = { title: "", purpose: "", requirements: [], downstream_tasks: [], sources: [] }; task = ""; render(); } }); });
    return form;
  }
  async function findSources(after = 0) {
    const generation = ++libraryGeneration; libraryLoading = true; libraryError = ""; render();
    try { const page = await transport.libraryItems(query, after); if (generation !== libraryGeneration) return; library = page.items; libraryNext = page.next; }
    catch (error) { if (generation === libraryGeneration) libraryError = error instanceof Error ? error.message : "Library could not be loaded."; }
    finally { if (generation === libraryGeneration) { libraryLoading = false; render(); } }
  }
  function sourceForm(): HTMLElement {
    const area = node("section", "", "dataset-source-picker"); area.append(node("h5", t("projectData.addALibrarySource")), caption(t("projectData.originalFilesAreKeptExtraction")));
    const search = node("form", "", "dataset-search"); const queryInput = input(query, value => query = value); queryInput.setAttribute("type", "search");
    const find = node("button", libraryLoading ? t("projectData.searching") : t("projectData.searchLibrary")); find.type = "submit"; find.disabled = libraryLoading;
    search.append(field(t("projectData.findSourceFiles"), queryInput), find); search.addEventListener("submit", event => { event.preventDefault(); void findSources(); }); area.append(search);
    if (libraryError) area.append(caption(libraryError));
    const sources = node("div", "", "dataset-source-list");
    for (const source of library) {
      const choice = button("", () => { chosen = source; render(); }, libraryLoading); choice.setAttribute("aria-pressed", String(chosen?.work === source.work));
      choice.append(node("strong", source.path), node("small", t("projectData.bytes3", { value: source.source.media_type ?? t("projectData.file"), value2: source.status === "indexed" ? t("projectData.indexed") : source.status, value3: source.source.size_bytes ?? t("projectData.unknown") }))); sources.append(choice);
    }
    area.append(sources);
    if (libraryNext != null) area.append(button(t("projectData.moreLibraryFiles"), () => void findSources(libraryNext!), libraryLoading));
    if (!chosen) { area.append(caption(library.length ? t("projectData.chooseAFileToRecord") : t("projectData.searchLibraryOrImportFiles")), button(t("projectData.closeSourcePicker"), () => { adding = false; render(); })); return area; }
    const form = node("form", "", "dataset-form"), fields = node("fieldset"); fields.disabled = !controller.canWrite || !controller.current || !controller.detail?.can_contribute || !!controller.pending;
    fields.append(node("legend", chosen.path));
    const origin = select(sourceDraft.kind, [["", "Choose the source type"], ["observed", "Observed / collected"], ["derived", "Derived from other data"], ["simulated", "Simulation output"], ["model-generated", "Model-generated"]], value => sourceDraft.kind = value); origin.required = true;
    fields.append(field(t("projectData.sourceType"), origin), field(t("projectData.sourceOwnerOrPublisher"), input(sourceDraft.owner, value => sourceDraft.owner = value, true)),
      checks(t("projectData.requirementsThisContributionAddresses"), controller.detail!.spec.requirements.map(item => ({ id: item.id, title: item.statement })), sourceDraft.requirements, value => sourceDraft.requirements = value));
    const dataDetails = keepDisclosure("source-details", t("projectData.coverageFidelityAndSupportingRecords"),
      field(t("projectData.locationPopulationAndObservationPeriod"), input(sourceDraft.coverage, value => sourceDraft.coverage = value, false, true)),
      field(t("projectData.declaredFidelity"), select(sourceDraft.fidelity, [["unknown", "Not specified"], ["native", "Original native data"], ["lossless", "Lossless transformation"], ["lossy", "Loss or transformation declared"]], value => sourceDraft.fidelity = value)),
      field(t("projectData.measuredQuantityOrColumn"), input(sourceDraft.unitName, value => sourceDraft.unitName = value)), field(t("projectData.unit"), input(sourceDraft.unit, value => sourceDraft.unit = value)),
      field(t("projectData.limitationsOrMissingInformation"), input(sourceDraft.limitations, value => sourceDraft.limitations = value, false, true)));
    for (const [key, title] of [["metadata", "Native metadata"], ["quality", "Quality report"], ["loss", "Transformation / loss receipt"], ["calibration", "Calibration record"], ["sensor", "Sensor observation record"], ["simulation", "Simulation run record"]] as const) {
      const choose = select("", [["", "Choose a supporting Library file"], ...library.map(item => [item.work, item.path] as [string,string])], work => {
        const file = library.find(item => item.work === work); if (file && !supporting[key].some(ref => ref.content_sha256 === file.source.content_sha256)) { supporting[key].push(file.source); render(); }
      });
      const line = node("div"); line.append(field(title, choose)); for (const reference of supporting[key]) {
        const filename = library.find(item => item.source.content_sha256 === reference.content_sha256)?.path ?? reference.artifact_id;
        const selected = node("div", "", "dataset-supporting-file"); selected.append(caption(filename), button(t("projectData.remove2", { title, filename }), () => { supporting[key] = supporting[key].filter(item => item !== reference); render(); })); line.append(selected);
      } dataDetails.append(line);
    }
    fields.append(dataDetails, caption(t("projectData.supportingRecordsRemainEvidenceTo")));
    const submit = node("button", t("projectData.addContribution")); submit.type = "submit"; fields.append(submit, button(t("projectData.cancelAddingSource"), () => { adding = false; render(); })); form.append(fields); area.append(form);
    form.addEventListener("submit", event => { event.preventDefault(); if (!form.reportValidity() || !chosen) return;
      if (!sourceDraft.requirements.length) { controller.error = "Choose at least one requirement for this contribution."; render(); return; }
      if (!!sourceDraft.unit !== !!sourceDraft.unitName) { controller.error = "Provide both a measured quantity and its unit."; render(); return; }
      const contribution: DatasetContributionInput = { id: `contribution-${crypto.randomUUID()}`, native: chosen.source, source_kind: sourceDraft.kind as DatasetContributionInput["source_kind"], source_owner: sourceDraft.owner,
        source_locator: chosen.path, requirement_ids: [...sourceDraft.requirements], fidelity: sourceDraft.fidelity as DatasetContributionInput["fidelity"], units: sourceDraft.unitName ? { [sourceDraft.unitName]: sourceDraft.unit } : {},
        coverage: sourceDraft.coverage || null, ...structuredClone(supporting), limitations: sourceDraft.limitations.split("\n").map(value => value.trim()).filter(Boolean), correlation: null, native_payload: null };
      void controller.act("contribute", { contribution }).then(ok => { if (ok) { adding = false; chosen = null; Object.assign(sourceDraft, { kind: "", owner: "", coverage: "", fidelity: "unknown", unitName: "", unit: "", limitations: "", requirements: [] }); for (const values of Object.values(supporting)) values.length = 0; render(); } });
    }); return area;
  }
  function reviewForm(contribution: DatasetContribution): HTMLElement {
    const key = `${controller.detail!.collection}:${contribution.id}`;
    let draft = reviewDrafts.get(key);
    if (!draft) { draft = { disposition: "needs-work", reason: "", requirements: [...contribution.requirement_ids] }; reviewDrafts.set(key, draft); }
    const saved = draft, form = node("form", "", "dataset-form"), fields = node("fieldset"); fields.disabled = !controller.canWrite || !controller.current || !controller.detail?.can_review || !!controller.pending;
    fields.append(node("legend", t("projectData.reviewThisContribution")),
      field(t("projectData.curationDecision"), select(saved.disposition, [["needs-work", "Needs more work"], ["include", "Include in the collection"], ["exclude", "Exclude from the collection"]], value => saved.disposition = value)),
      field(t("projectData.reviewNote"), input(saved.reason, value => saved.reason = value, true, true)),
      checks(t("projectData.requirementsReviewed"), controller.detail!.spec.requirements.filter(item => contribution.requirement_ids.includes(item.id)).map(item => ({ id: item.id, title: item.statement })), saved.requirements, value => saved.requirements = value),
      caption(t("projectData.recordWhyTheContributionBelongs")));
    const submit = node("button", t("projectData.saveReview")); submit.type = "submit"; fields.append(submit); form.append(fields);
    form.addEventListener("submit", event => { event.preventDefault(); if (!form.reportValidity()) return;
      if (!saved.requirements.length) { controller.error = "Choose at least one requirement to review."; render(); return; }
      void controller.act("review", { contribution_id: contribution.id, contribution_digest: contribution.digest, requirement_ids: saved.requirements, disposition: saved.disposition, reason: saved.reason, evidence: [] }).then(ok => { if (ok) { reviewDrafts.delete(key); render(); } });
    }); return form;
  }
  function render() {
    const host = scope(); host.replaceChildren(); host.classList.add("project-datasets");
    const heading = node("div", "", "dataset-heading"); heading.append(node("h4", t("projectData.projectDatasets")), button(t("projectData.refreshDatasets"), () => void (controller.detail ? controller.open(controller.detail.collection) : controller.list()), controller.busy || controller.loading)); host.append(heading);
    if (context.dirty) host.append(caption(t("projectData.saveTheProjectPlanBefore2")));
    const status = node("p", controller.error || (controller.loading ? t("projectData.loadingDatasetRecords") : controller.busy ? t("projectData.savingDatasetAction") : ""), "dataset-status"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite"); host.append(status);
    if (controller.pending) { const recovery = node("section", "", "dataset-recovery"); recovery.append(node("strong", t("projectData.aSavedActionNeedsRecovery")), caption(t("projectData.checkTheOriginalRequestBefore")), button(t("projectData.recoverSavedDatasetAction"), () => void controller.recover(), !controller.canRecover)); host.append(recovery); }
    if (!controller.detail) {
      if (creating) { host.append(createForm()); return; }
      host.append(caption(t("projectData.gatherEvidenceAgainstProjectRequirements")));
      if (!context.plan.plan?.tasks.length) host.append(caption(t("projectData.addAndSaveACollection")));
      host.append(button(t("projectData.gatherADataset"), () => { creating = true; render(); }, !controller.canWrite || !context.plan.plan?.tasks.length || !!controller.pending));
      const list = node("div", "", "dataset-list"); for (const collection of controller.collections) {
        const row = button("", () => { creating = false; adding = false; void controller.open(collection.collection); }, controller.busy);
        row.append(node("strong", collection.spec.title), node("span", taskTitle(collection.task)), node("small", t("projectData.planRevisionRequirements", { plan_revision: collection.plan_revision, length: collection.spec.requirements.length }))); list.append(row);
      }
      host.append(list); if (!controller.loading && !controller.collections.length) host.append(caption(t("projectData.noDatasetCollectionsOnThis")));
      if (controller.collectionsAfter > 0) host.append(button(t("projectData.firstDatasetPage"), () => void controller.list(0), controller.loading));
      if (controller.collectionsNext != null) host.append(button(t("projectData.moreDatasets"), () => void controller.list(controller.collectionsNext!), controller.loading)); return;
    }
    const detail = controller.detail; switchDraftCollection(detail.collection);
    host.append(button(t("projectData.allDatasets"), () => { controller.close(); adding = false; render(); }, controller.busy), node("h5", detail.spec.title), node("p", detail.spec.purpose));
    host.append(caption(t("projectData.projectTaskPlanRevision", { taskTitle: taskTitle(detail.task), plan_revision: detail.plan_revision })));
    if (!controller.current) host.append(node("p", detail.stale_reason || t("projectData.thisCollectionIsBoundTo"), "dataset-attention"));
    if (detail.spec.downstream_tasks.length) host.append(caption(t("projectData.usedByPlannedWork", { join: detail.spec.downstream_tasks.map(taskTitle).join(", ") })));
    const requirements = node("section", "", "dataset-requirements"); requirements.append(node("h5", t("projectData.requirementsAndExpectedFidelity")));
    for (const requirement of detail.spec.requirements) { const row = node("article"); row.append(node("strong", requirement.statement), node("p", requirement.acceptance), caption(t("projectData.expectedFidelity", { fidelityName: fidelityName(requirement.expected_fidelity) }))); requirements.append(row); }
    host.append(requirements);
    const contributions = node("section", "", "dataset-contributions"); contributions.append(node("div", "", "dataset-heading"));
    contributions.firstElementChild!.append(node("h5", t("projectData.contributions")), button(t("projectData.addALibrarySource"), () => { adding = true; void findSources(); }, !controller.canWrite || !controller.current || !detail.can_contribute || !!controller.pending));
    if (adding) contributions.append(sourceForm());
    if (!controller.contributions.length && !controller.loading) contributions.append(caption(t("projectData.noContributionsOnThisPage")));
    for (const contribution of controller.contributions) {
      const row = node("article", "", "dataset-contribution"); row.append(node("h6", contribution.source_locator || contribution.native.artifact_id), caption(t("projectData.submittedBy", { source_kind: contribution.source_kind, source_owner: contribution.source_owner, contributor: contribution.contributor })));
      const latest = contribution.latest_reviews ?? [];
      const reviewed = new Map(latest.flatMap(review => review.requirement_ids.map(id => [id, review] as const)));
      const status = contribution.requirement_ids.map(id => `${detail.spec.requirements.find(item => item.id === id)?.statement ?? id}: ${reviewed.has(id) ? labels[reviewed.get(id)!.disposition] : "Awaiting review"}`).join(" · ");
      row.append(node("p", status, "dataset-review-state"), caption(t("projectData.declaredFidelityQualityRecords", { fidelityName: fidelityName(contribution.fidelity), length: contribution.quality.length })));
      if (contribution.coverage) row.append(node("p", contribution.coverage));
      if (Object.keys(contribution.units).length) row.append(caption(Object.entries(contribution.units).map(([quantity, unit]) => `${quantity}: ${unit}`).join(" · ")));
      if (contribution.correlation) row.append(caption(t("projectData.receivedThrough", { integration: contribution.correlation.integration, remote_principal: contribution.correlation.remote_principal })));
      const evidence = node("div"); evidence.append(caption(t("projectData.sourceDigest", { content_sha256: contribution.native.content_sha256 })));
      for (const [kind, title] of [["metadata", "Native metadata"], ["quality", "Quality"], ["loss", "Transformation / loss"], ["calibration", "Calibration"], ["sensor", "Sensors"], ["simulation", "Simulation runs"]] as const) if (contribution[kind].length) evidence.append(node("strong", title), ...contribution[kind].map(ref => caption(ref.artifact_id)));
      for (const limitation of contribution.limitations) evidence.append(caption(limitation)); row.append(keepDisclosure(`evidence:${detail.collection}:${contribution.id}`, t("projectData.sourceDetailsAndLimitations"), evidence));
      if (!detail.can_review) row.append(caption(t("projectData.thisConnectionCanViewContributions")));
      if (contribution.latest_review) row.append(caption(`${contribution.latest_review.reviewer}: ${contribution.latest_review.reason}`));
      row.append(keepDisclosure(`review:${detail.collection}:${contribution.id}`, t("projectData.reviewContribution"), reviewForm(contribution))); contributions.append(row);
    }
    if ((controller.after.contributions ?? 0) > 0) contributions.append(button(t("projectData.firstContributions"), () => void controller.page("contributions", 0), controller.loading));
    if (controller.next.contributions != null) contributions.append(button(t("projectData.nextContributions"), () => void controller.page("contributions"), controller.loading)); host.append(contributions);
    const versions = node("section", "", "dataset-versions"); versions.append(node("h5", t("projectData.datasetVersions")), caption(t("projectData.aVersionFreezesTheReviewed")));
    const freeze = node("form", "", "dataset-freeze"), version = input(versionName, value => versionName = value, true); version.setAttribute("placeholder", t("projectData.forExample100"));
    const freezeButton = node("button", t("projectData.saveDatasetVersion")); freezeButton.type = "submit"; freezeButton.disabled = !controller.canWrite || !controller.current || !detail.can_review || !!controller.pending;
    freeze.append(field(t("projectData.version"), version), freezeButton); freeze.addEventListener("submit", event => { event.preventDefault(); if (freeze.reportValidity()) void controller.act("freeze", { version: versionName }).then(ok => { if (ok) { versionName = ""; render(); } }); }); versions.append(freeze);
    for (const item of controller.versions) { const row = node("article"); row.append(node("strong", item.id), caption((item.sources.length === 1 ? t("projectData.originalFile", { length: item.sources.length, toLocaleString: new Date(item.created_at).toLocaleString() }) : t("projectData.originalFiles", { length: item.sources.length, toLocaleString: new Date(item.created_at).toLocaleString() }))));
      const sourceList = node("ol");
      for (const ref of item.sources.slice(0, 50)) {
        const source = controller.contributions.find(value => value.native.content_sha256 === ref.content_sha256 && value.native.artifact_id === ref.artifact_id);
        const entry = node("li"); entry.append(node("strong", source?.source_locator ?? ref.artifact_id), caption(t("projectData.bytes2", { media_type: ref.media_type, size_bytes: String(ref.size_bytes) })), caption(ref.content_sha256)); sourceList.append(entry);
      }
      if (item.sources.length > 50) sourceList.append(node("li", t("projectData.showingTheFirst50Of", { length: item.sources.length })));
      const exportRecord = node("a", t("projectData.exportVersionRecord"));
      exportRecord.href = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(item, null, 2))}`; exportRecord.download = `dataset-version-${item.id.replace(/[^A-Za-z0-9_.-]/g, "_")}.json`;
      row.append(keepDisclosure(`version:${detail.collection}:${item.id}`, t("projectData.inspectFrozenSources"), sourceList, exportRecord)); if (item.uncovered_requirements.length) row.append(caption(t("projectData.noIncludedSourceFor", { join: item.uncovered_requirements.map(id => detail.spec.requirements.find(req => req.id === id)?.statement ?? id).join(", ") }))); if (item.unresolved_requirements.length) row.append(caption(t("projectData.requirementsRetainUnresolvedAcceptanceChecks", { length: item.unresolved_requirements.length }))); for (const limit of item.limitations) row.append(caption(limit === "This snapshot is not an admitted DatasetManifest or a training-readiness receipt." ? t("projectData.trainingReadinessHasNotBeen") : limit)); versions.append(row); }
    if ((controller.after.versions ?? 0) > 0) versions.append(button(t("projectData.firstDatasetVersions"), () => void controller.page("versions", 0), controller.loading));
    if (controller.next.versions != null) versions.append(button(t("projectData.nextDatasetVersions"), () => void controller.page("versions"), controller.loading)); host.append(versions);
    const collaboration = node("section"); collaboration.append(node("h5", t("projectData.collaboratorRequests")));
    const exchange = exchangeTransport(transport);
    let exchangeController: ReturnType<typeof mountProjectDatasetExchange> | null = null;
    if (exchange && supportsDatasetExchange(context)) {
      const exchangeRoot = node("div"); collaboration.append(exchangeRoot);
      exchangeController = mountProjectDatasetExchange(exchangeRoot, exchange, context, detail, () => scope().isConnected && controller.detail?.collection === detail.collection ? controller.open(detail.collection) : undefined);
    }
    if (!controller.deliveries.length) collaboration.append(caption(t("projectData.noMessagingOrExternalAgent")));
    const operations = new Map(controller.deliveries.map(delivery => [delivery.operation, delivery]));
    for (const delivery of operations.values()) {
      const row = node("article", "", "dataset-contribution"); row.append(node("p", `${delivery.integration} · ${delivery.remote_principal} · ${delivery.state}`), caption([delivery.conversation, delivery.message, delivery.remote_task].filter(Boolean).join(" · ")));
      if (exchangeController && typeof delivery["id"] === "string") row.append(button(t("projectData.inspectCollaboratorRequest"), () => {
        void exchangeController!.open(delivery["id"] as string).then(() => {
          if (!collaboration.isConnected || controller.detail?.collection !== detail.collection) return;
          const heading = collaboration.querySelector("h5");
          if (heading) { heading.tabIndex = -1; heading.focus(); heading.scrollIntoView({ block: "start" }); }
        });
      }));
      collaboration.append(row);
    }
    if ((controller.after.deliveries ?? 0) > 0) collaboration.append(button(t("projectData.firstCollaboratorRequests"), () => void controller.page("deliveries", 0), controller.loading));
    if (controller.next.deliveries != null) collaboration.append(button(t("projectData.nextCollaboratorRequests"), () => void controller.page("deliveries"), controller.loading)); host.append(collaboration);
    const history = node("section", "", "dataset-history"); history.append(node("h5", t("projectData.taskAndEvidenceHistory")));
    const entries = node("ol"); for (const event of controller.history) { const entry = node("li"); entry.append(node("strong", ({ create: t("projectData.collectionCreated"), contribute: t("projectData.contributionReceived"), review: t("projectData.reviewRecorded"), freeze: t("projectData.datasetVersionSaved"), delivery: t("projectData.collaboratorDeliveryUpdated"), "exchange-reconcile": t("projectData.collaboratorResponseChecked") })[event.action]), caption(`${event.actor} · ${event.created_at}`), caption(event.record_id)); entries.append(entry); } history.append(entries);
    if ((controller.after.events ?? 0) > 0) history.append(button(t("projectData.firstActivity"), () => void controller.page("events", 0), controller.loading));
    if (controller.next.events != null) history.append(button(t("projectData.nextActivity"), () => void controller.page("events"), controller.loading)); host.append(history);
  }
  active = { controller, root, render }; sessions.set(key, active); render(); void controller.list().then(() => { if (pending && pending.action !== "create") void controller.open(pending.collection); else if (!pending && controller.lastCollection) void controller.open(controller.lastCollection); }); return controller;
}
