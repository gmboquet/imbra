import { catalogPurpose, catalogRows, type ModelCatalog, type CatalogModel, type CatalogAction } from "./model-catalog.js";
import { t } from "./i18n.js";
import { iconButton } from "./icons.js";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; n.className = cls; return n; };
const button = (label: string, action: () => void) => { const b = el("button", label, "secondary"); b.type = "button"; b.addEventListener("click", action); return b; };
const originName = (origin: CatalogModel["origin"]): string => ({ managed_connection: t("connections.savedConnection"), configured_provider: t("connections.existingConfiguration"), local_runtime: t("connections.localRuntime"), model_roster: t("connections.installedRole"), registered_artifact: t("connections.registeredSpecialist") })[origin];
type Purpose = ReturnType<typeof catalogPurpose>;
const PURPOSES: readonly Purpose[] = ["chat", "images", "research", "embeddings", "other"];
const purposeName = (purpose: Purpose): string => ({ chat: t("connections.purposeChat"), images: t("connections.purposeImages"), research: t("connections.purposeResearch"), embeddings: t("connections.purposeEmbeddings"), other: t("connections.purposeOther") })[purpose];
/* The daemon's own words for where a capability claim came from, said in the reader's; never the raw value. */
const basisName = (basis: CatalogModel["capabilities"]["basis"]): string => ({ declared: t("connections.basisDeclared"), runtime_reported: t("connections.basisRuntimeReported"), role: t("connections.basisRole"), unknown: t("connections.basisUnknown") })[basis];
/** Convert ISO timestamps in the runtime's summary to the reader's local time. */
export const readableTimes = (text: string): string =>
  text.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})\b/g, (iso) => {
    const at = new Date(iso);
    return Number.isNaN(at.getTime()) ? iso : at.toLocaleString();
  });
const sourceStateName = (state: ModelCatalog["sources"][number]["state"]): string => ({ ok: t("connections.sourceStateOk"), missing: t("connections.sourceStateMissing"), unavailable: t("connections.sourceStateUnavailable"), not_yet_observed: t("connections.sourceStateNotYetObserved"), partial: t("connections.sourceStatePartial") })[state];

/*
 * Which groups are open, kept between visits.
 *
 * Only Text chat starts open: it is what somebody comes here to choose, and with every group open the
 * list ran 3,000 pixels and about forty tab stops before Tool servers. Storage can be missing or refused
 * (a private window, blocked site data); then the choice lasts as long as the page does.
 */
const GROUPS_KEY = "imbra.model_groups";
function readOpenGroups(): Partial<Record<Purpose, boolean>> {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(GROUPS_KEY) ?? "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const open: Partial<Record<Purpose, boolean>> = {};
    for (const purpose of PURPOSES) { const value = (parsed as Record<string, unknown>)[purpose]; if (typeof value === "boolean") open[purpose] = value; }
    return open;
  } catch { return {}; }
}
function writeOpenGroups(open: Partial<Record<Purpose, boolean>>): void {
  try { globalThis.localStorage?.setItem(GROUPS_KEY, JSON.stringify(open)); } catch { /* kept for this page only */ }
}

export function mountModelCatalog(host: HTMLElement, actions: {
  /** Each opens the model editor in the slot given: under the heading for a new model, in the row for one saved. */
  list(): Promise<ModelCatalog>; add(slot: HTMLElement): void; manage(id: string, revision: number, slot: HTMLElement): void;
  use(model: CatalogModel, action: CatalogAction): void; chatAvailable(): boolean;
  changed(catalog: ModelCatalog): void;
  /** Whether a row can be removed, and removing it: its confirmation is drawn in the row's slot. */
  removable?(model: CatalogModel, members: readonly CatalogModel[]): boolean;
  remove?(model: CatalogModel, members: readonly CatalogModel[], slot: HTMLElement): void;
}) {
  let catalog: ModelCatalog | null = null, pending = false;
  const heading = el("div", "", "catalog-heading"), status = el("p", t("connections.loadingModelDirectory"), "muted"); status.setAttribute("role", "status");
  const editor = el("div", "", "model-directory-editor");
  // Additions the daemon is downloading, under the heading that started them; see model-sources-view.ts.
  const downloads = el("div", "", "model-downloads");
  const refreshButton = iconButton("refresh", t("connections.refreshModels"), () => void refresh()); heading.append(el("h3", t("connections.models")), button(t("connections.addModel"), () => actions.add(editor)), refreshButton);
  // A row's editor outlives the row: the list is redrawn on every refresh, and a half-typed edit must not go with it.
  const rowEditors = new Map<string, HTMLElement>();
  const rowEditor = (id: string) => { let slot = rowEditors.get(id); if (!slot) { slot = el("div", "", "model-directory-editor"); rowEditors.set(id, slot); } return slot; };
  // So are the details somebody opened, and the groups they opened or closed.
  const expanded = new Set<string>();
  const openGroups = readOpenGroups();
  const search = el("input"); search.type = "search"; search.placeholder = t("connections.findAModelOrRole"); search.setAttribute("aria-label", t("connections.findAModelOrRole"));
  const filter = el("select"); filter.setAttribute("aria-label", t("connections.modelPurpose"));
  const allOption = el("option", t("connections.allModels")); allOption.value = "all"; filter.append(allOption);
  for (const purpose of PURPOSES) { const option = el("option", purposeName(purpose)); option.value = purpose; filter.append(option); } filter.value = "all";
  const filters = el("div", "", "model-directory-filters"); filters.append(search, filter);
  const list = el("div", "", "model-directory-list"), sources = el("details", "", "model-directory-sources");
  host.append(heading, downloads, editor, status, filters, list, sources);

  /*
   * One line per model: its name, whether it answers, where it runs, and what can be done with it.
   *
   * Each row was about 100 pixels: a second line naming which sources listed it, a row of buttons, and a
   * "Model details" disclosure of its own. The name now opens the details, which hold everything else
   * the directory knows, so a closed row is one line and one tab stop besides its actions.
   */
  function renderRow(model: CatalogModel, members: readonly CatalogModel[]): HTMLElement {
    const row = el("article", "", "model-directory-row"); row.dataset["catalogId"] = model.catalog_id;
    const line = el("div", "", "model-directory-line");
    const name = el("button", model.label, "model-directory-name"); name.type = "button"; name.title = t("connections.modelDetails");
    const state = el("span", model.readiness.state === "available" ? t("connections.available") : model.readiness.state === "unavailable" ? t("connections.unavailable") : t("connections.statusUnknown"), `model-directory-state ${model.readiness.state}`);
    // What the state rests on is the state's tooltip and the first line of the details.
    if (model.readiness.summary) state.title = readableTimes(model.readiness.summary);
    const where = el("span", model.local === true ? t("connections.thisComputer") : model.local === false ? t("connections.remote") : t("connections.locationNotReported"), "model-directory-where");
    const controls = el("div", "", "model-directory-actions");
    for (const action of model.available_actions) {
      const b = button(action.operation === "chat" ? t("connections.useInChat") : action.operation === "image_generation" ? t("connections.generateImage") : t("connections.vectorStores"), () => actions.use(model, action));
      b.disabled = action.operation !== "embedding" && !actions.chatAvailable();
      if (b.disabled) b.title = t("connections.thisModelRunsInLocal");
      controls.append(b);
    }
    const slot = rowEditor(model.catalog_id);
    if (model.editable_connection) { const saved = model.editable_connection; controls.append(button(t("connections.manage"), () => actions.manage(saved.connection_id, saved.revision, slot))); }
    if (actions.removable?.(model, members)) controls.append(button(t("connections.remove"), () => actions.remove?.(model, members, slot)));
    /*
     * A model set in a configuration the app does not change is not removed here, and says so where Remove
     * would be: four remote models had no Remove and no reason, and their rows stood out of line (2026-09-30).
     */
    else if (actions.removable && [model, ...members].some((member) => member.origin === "configured_provider")) {
      const fixed = el("span", t("connections.setOutsideTheApp"), "muted model-directory-fixed");
      fixed.title = t("connections.setOutsideTheAppWhy");
      controls.append(fixed);
    }
    line.append(name, state, where, controls);

    const details = el("div", "", "model-directory-details");
    const open = expanded.has(model.catalog_id);
    details.hidden = !open; name.setAttribute("aria-expanded", String(open));
    name.addEventListener("click", () => {
      const opening = details.hidden;
      details.hidden = !opening; name.setAttribute("aria-expanded", String(opening));
      if (opening) expanded.add(model.catalog_id); else expanded.delete(model.catalog_id);
    });
    if (model.readiness.summary) details.append(el("p", readableTimes(model.readiness.summary), "muted"));
    const listedBy = [...new Set([model, ...members].map(member => originName(member.origin)))].join(", ");
    details.append(el("p", t("connections.listedBy", { sources: listedBy }), "muted"));
    details.append(el("p", model.roles.length ? t("connections.roles", { join: model.roles.map(r => r.replaceAll("_", " ")).join(", ") }) : t("connections.roleNotReported"), "muted"));
    details.append(el("p", t("connections.capabilityBasis", { basis: basisName(model.capabilities.basis) }), "muted"));
    details.append(el("p", t("connections.inputsOutputs", { value: model.capabilities.input_modalities.join(", ") || t("connections.unknown"), value2: model.capabilities.output_modalities.join(", ") || t("connections.unknown") }), "muted"));
    if (model.model) details.append(el("p", t("connections.model2", { model: model.model }), "muted"));
    if (model.source.path) details.append(el("p", model.source.path, "muted"));
    if (model.source.revision !== null) details.append(el("p", t("connections.sourceRevision", { revision: model.source.revision }), "muted"));
    row.append(line, slot, details);
    return row;
  }

  function render() {
    list.replaceChildren(); sources.replaceChildren(el("summary", t("connections.directorySources"))); if (!catalog) return;
    const query = search.value.trim().toLowerCase();
    const matches = catalog.models.filter(m => (filter.value === "all" || catalogPurpose(m) === filter.value) && [m.label, m.model ?? "", ...m.roles, originName(m.origin)].join(" ").toLowerCase().includes(query));
    // Searching or choosing a purpose opens every group it found something in, without remembering that.
    const narrowed = query !== "" || filter.value !== "all";
    // One row per model, however many sources reported it; see `catalogRows`.
    const merged = catalogRows(matches);
    for (const purpose of PURPOSES) {
      const all = merged.filter(r => catalogPurpose(r.model) === purpose); if (!all.length) continue;
      /*
       * What a provider lists and does not serve, folded under the rest.
       *
       * A LAN server listed nineteen models and answered for four; the directory showed all nineteen in
       * one list, and the working ones had to be found among the rest. One that failed its check and is
       * offered nowhere is kept, with what it said, a click away.
       */
      const silent = (row: (typeof all)[number]): boolean =>
        row.model.readiness.state === "unavailable" && row.model.readiness.basis === "check" && row.model.available_actions.length === 0;
      const rows = all.filter(row => !silent(row));
      const quiet = all.filter(silent);
      const group = el("details", "", "model-directory-group"); group.dataset["purpose"] = purpose;
      const summary = el("summary"); summary.append(el("h4", t("connections.purposeCount", { purpose: purposeName(purpose), count: rows.length })));
      group.append(summary);
      group.open = narrowed || (openGroups[purpose] ?? purpose === "chat");
      group.addEventListener("toggle", () => {
        if (narrowed || openGroups[purpose] === group.open) return;
        openGroups[purpose] = group.open; writeOpenGroups(openGroups);
      });
      for (const { model, members } of rows) group.append(renderRow(model, members));
      if (quiet.length) {
        const folded = el("details", "", "model-directory-silent");
        folded.append(el("summary", t("connections.listedNotAnswering", { count: quiet.length })));
        for (const { model, members } of quiet) folded.append(renderRow(model, members));
        group.append(folded);
      }
      list.append(group);
    }
    if (!matches.length) list.append(el("p", query || filter.value !== "all" ? t("connections.noMatchingModelsTryAnother") : t("connections.noModelRecordsWereReturned"), "muted"));
    for (const source of catalog.sources) sources.append(el("p", `${originName(source.kind)} · ${source.count} · ${sourceStateName(source.state)}: ${source.summary}`, "muted"));
  }
  /*
   * Found on 2026-09-29: a daemon that has just started has not yet asked the local runtime what it
   * holds, and a directory read then listed none of its models -- beside a download line saying one had
   * just been added -- with nothing to read it again. While the runtime is unobserved it is read again,
   * a few times, and not for ever: an empty runtime reads the same.
   */
  let unobserved = 0;
  async function refresh() {
    if (pending) return; pending = true; refreshButton.disabled = true;
    try { catalog = await actions.list(); actions.changed(catalog); status.textContent = t("connections.modelRecordsFromYourSaved", { length: catalog.models.length }); render();
      if (catalog.sources.some(source => source.kind === "local_runtime" && source.state === "not_yet_observed") && unobserved < 10) {
        unobserved += 1; const again = setTimeout(() => void refresh(), 3_000); (again as { unref?: () => void }).unref?.();
      } else unobserved = 0; }
    catch (error) { status.textContent = `${error instanceof Error ? error.message : t("connections.modelDirectoryUnavailable")} ${catalog ? t("connections.showingTheLastLoadedDirectory") : t("connections.existingRuntimeListingsRemainBelow")}`; }
    finally { pending = false; refreshButton.disabled = false; }
  }
  search.addEventListener("input", render); filter.addEventListener("change", render); void refresh();
  return { refresh, refreshContext: render, downloads };
}
