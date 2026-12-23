import { supportedAuthentication, canChatWith, connectionStatus, editableConnection, modelBadges, connectionChoice, readConnectionChoice, type ConnectionProbe, type ProbeResult, type ConnectionQuery, type ConnectionCatalog, type ConnectionCategory, type ConnectionFields, type ConnectionOperation, type ConnectionProtocol, type ConnectionResult, type ConnectionSave, type PublicConnection } from "./connections.js";
import { dateIn, t } from "./i18n.js";
import { iconButton } from "./icons.js";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const node = document.createElement(tag); node.textContent = text; node.className = cls; return node; };
const button = (label: string, action: () => void, cls = "secondary") => { const b = el("button", label, cls); b.type = "button"; b.addEventListener("click", action); return b; };
/**
 * What stays after a saved connection is removed, said for its kind. A knowledge store was told its
 * "models, data and cloud machines are kept", which is about something else (2026-10-01).
 */
const removalKeeps = (category: string): string => category === "tool" ? t("connections.toolRemoveKeepsProgram")
  : category === "knowledge" ? t("connections.knowledgeRemoveKeepsStore")
  : category === "vector" ? t("connections.vectorRemoveKeepsStore")
  : t("connections.originalModelsDataAndCloud");
const human = (value: string) => ({ api_key: t("connections.apiKey"), access_key_id: t("connections.accessKeyId"), secret_access_key: t("connections.secretAccessKey"), access_key_secret: t("connections.accessKeySecret"), session_token: t("connections.sessionToken"), security_token: t("connections.securityToken"), access_token: t("connections.accessToken"), subscription_id: t("connections.subscriptionId"), project_id: t("connections.projectId"), vector_name: t("connections.namedVector"), context_window: t("connections.contextWindow2") } as Record<string, string>)[value] ?? value.replaceAll("_", " ").replace(/^./, s => s.toUpperCase());
const names: Record<ConnectionCategory, string> = { model: t("connections.savedModelConnections"), knowledge: t("connections.knowledgeStores"), vector: t("connections.vectorStores"), compute: t("connections.computeConnections"), tool: t("connections.toolServers") };
const singular: Record<ConnectionCategory, string> = { model: t("connections.model"), knowledge: t("connections.knowledgeStore"), vector: t("connections.vectorStore"), compute: t("connections.computeConnection"), tool: t("connections.toolServer") };
const intro: Partial<Record<ConnectionCategory, string>> = { compute: t("connections.connectAndInspectAvailableMachines"), model: t("connections.chooseAConnectionThenUse"), tool: t("connections.toolServersIntro"), knowledge: t("connections.knowledgeStoresIntro") };
/**
 * A configured provider's name, unless the service hid it: an id holding its own key (a local runtime's
 * placeholder key is usually its name) arrives as `configured-<digest>`, which says nothing to a person.
 */
const providerName = (id: string) => /^configured-[0-9a-f]{64}$/.test(id) ? t("connections.existingConfiguration") : id;
/** How a tool server is started, as the person would type it: the command and its arguments. */
const commandLine = (row: Pick<PublicConnection, "endpoint" | "options">) => [row.endpoint, row.options["args"]].filter(Boolean).join(" ");
const cloudEndpoints: Record<string, string> = { "aliyun-ecs": "https://ecs.aliyuncs.com", vast: "https://console.vast.ai/api/v1", "azure-compute": "https://management.azure.com", "gcp-compute": "https://compute.googleapis.com/compute/v1", digitalocean: "https://api.digitalocean.com/v2" };
type ConnectionPreset = Pick<Partial<ConnectionFields>, "model" | "label" | "endpoint" | "protocol" | "auth_type" | "local">;
const authFor = (protocol: string): ConnectionFields["auth_type"] => supportedAuthentication(protocol)[0] ?? "none";
export function mountConnections(root: HTMLElement, actions: {
  list(): Promise<ConnectionCatalog>; save(id: string, value: ConnectionSave): Promise<PublicConnection>;
  remove(id: string, revision: number): Promise<void>;
  /** Take a provider out of the machine's configuration file; see `ConfiguredModel.removable`. */
  removeConfigured?(providerId: string): Promise<void>;
  operate(id: string, operation: ConnectionOperation, input: ConnectionQuery): Promise<ConnectionResult>;
  /** Ask an endpoint what models it serves before it is saved, so the exact name is chosen rather than typed. */
  probe?(value: ConnectionProbe): Promise<ProbeResult>;
  chatAvailable?(): boolean; openChatSettings?(): void;
  useModel(connection: PublicConnection): void; changed(catalog: ConnectionCatalog): void; navigate(view: string): void;
}) {
  let catalog: ConnectionCatalog = { schema_version: "1.0.0", connections: [], protocols: [] }, available = false, pending = false, destroyed = false;
  const hosts = new Map<ConnectionCategory, { host: HTMLElement; list: HTMLElement; form: HTMLElement; status: HTMLElement; add: HTMLButtonElement | null; refresh: HTMLButtonElement }>();
  let editing: { id: string; category: ConnectionCategory; revision: number } | null = null;
  // Where the open editor is drawn: its section's own slot, or a place the caller chose beside the
  // button that was pressed (a model directory row), so the form never opens a screen away from it.
  let editorHost: HTMLElement | null = null;
  let savingEditor = false, editorBaseline = "";
  const editorSignature = (form?: HTMLElement | null) => JSON.stringify([...(form?.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea") ?? [])].map(input => [input.type, input.name, input.value, "checked" in input ? input.checked : null]));
  const queryModels = new Map<string, string>(), numericQueries = new Set<string>();
  const results = new Map<string, ConnectionResult>(), busy = new Set<string>();
  const resultRequests = new Map<string, { operation: ConnectionOperation; input: Omit<ConnectionQuery, "expected_revision" | "limit" | "cursor"> }>();
  const continueAllowed = new Set<string>();
  const resultLimit = 1000;
  const notices = new Map<ConnectionCategory, string>(), queryDrafts = new Map<string, string>(), queryOpen = new Set<string>();
  for (const category of Object.keys(names) as ConnectionCategory[]) {
    const host = root.querySelector<HTMLElement>(`#connection-${category}`); if (!host) continue;
    const header = el("div", "", "catalog-heading"), status = el("p", t("connections.loadingConnections"), "muted"); status.setAttribute("role", "status");
    /*
     * Models are added in one place, the directory's Add, whose "A service (endpoint)" is this form. Found
     * on 2026-09-29: this section had an Add model of its own opening the same form, a second way to do
     * one thing. It lists the saved connections; each is still edited and removed here.
     */
    const add = category === "model" ? null : button(t("connections.add", { value: singular[category] }), () => edit(category), "");
    if (add) add.disabled = true;
    // Named for its section: six icons all called "Refresh" read to a screen reader as one control six times.
    const again = iconButton("refresh", t("connections.refreshSection", { name: names[category] }), () => void refresh());
    header.append(el("h3", names[category]), ...(add ? [add] : []), again);
    const list = el("div", "", "connection-list"), form = el("div", "", "connection-editor-host"); host.replaceChildren(header, status, form, list);
    hosts.set(category, { host, list, form, status, add, refresh: again });
  }
  function render(): void {
    for (const [category, target] of hosts) {
      target.list.replaceChildren(); if (target.add) target.add.disabled = !available || !catalog.protocols.some(p => p.category === category);
      const rows = catalog.connections.filter(row => row.category === category);
      if (available) target.status.textContent = notices.get(category) ?? intro[category] ?? t("connections.connectAStoreToBrowse");
      if (!rows.length && available) target.list.append(el("p", t("connections.noAddedYet", { toLowerCase: names[category].toLowerCase() }), "muted"));
      if (category === "model" && catalog.configured_models?.length) {
        const configured = el("details"); configured.append(el("summary", t("connections.modelsFromExistingConfiguration")));
        for (const row of catalog.configured_models) {
          // Where it comes from is the heading above; each card says only what differs.
          const card = el("article", "", "connection-card"); card.append(el("strong", row.model), el("p", `${providerName(row.source_provider_id)} · ${row.local ? t("connections.thisMachine") : t("connections.remote")}`, "muted"), el("p", row.endpoint, "muted"));
          const controls = el("div", "", "connection-actions");
          controls.append(button(t("connections.saveAsManagedConnection"), () => edit("model", undefined, false, { label: row.model, model: row.model, protocol: row.protocol, endpoint: row.endpoint, local: row.local, auth_type: row.credential_status === "not_required" ? "none" : "api_key" })));
          /*
           * A model added from a chat, or by hand, goes back out the same way it came in: without a
           * text editor. Offered only where the machine's own file declares it; the rest come from
           * the environment and are removed there.
           */
          const removeConfigured = actions.removeConfigured;
          if (row.removable && removeConfigured) controls.append(button(t("connections.remove"), () => {
            const provider = providerName(row.source_provider_id);
            const confirmation = el("div", "", "connection-remove-confirm");
            confirmation.append(el("p", t("connections.removeConfiguredProvider", { provider })), button(t("connections.removeConnection"), () => {
              if (busy.has(row.source_provider_id)) return; busy.add(row.source_provider_id);
              void removeConfigured(row.source_provider_id).then(() => refresh())
                .catch(error => { notices.set(category, safeError(error)); target.status.textContent = safeError(error); }).finally(() => { busy.delete(row.source_provider_id); render(); });
            }), button(t("connections.cancel"), () => confirmation.remove()));
            controls.replaceChildren(confirmation);
          }));
          card.append(controls);
          configured.append(card);
        }
        target.list.append(configured);
      }
      for (const row of rows) {
        const card = el("article", "", "connection-card"); card.dataset["connectionId"] = row.connection_id;
        const heading = el("div", "", "connection-card-heading"); heading.append(el("strong", row.label), el("span", connectionStatus(row), `connection-status ${connectionStatus(row).toLowerCase().replaceAll(" ", "-")}`)); card.append(heading);
        if (category === "tool") card.append(el("p", commandLine(row), "muted connection-command"));
        else card.append(el("p", [row.local ? t("connections.thisMachine") : t("connections.remote"), row.model ?? catalog.protocols.find(p => p.protocol === row.protocol)?.label ?? row.protocol].join(" · "), "muted"));
        if (row.capabilities) {
          const badges = el("div", "", "connection-badges"); badges.setAttribute("aria-label", t("connections.declaredModelCapabilities"));
          badges.append(el("small", t("connections.declaredCapabilities"), "muted"));
          for (const label of modelBadges(row)) badges.append(el("span", label)); card.append(badges);
          const unavailable = [
            ...(row.capabilities.input_modalities.includes("audio") ? ["audio input"] : []),
            ...(row.capabilities.input_modalities.includes("video") ? ["video input"] : []),
            ...(row.capabilities.output_modalities.includes("image") ? ["image generation"] : []),
            ...(row.capabilities.output_modalities.includes("audio") ? ["audio generation"] : []),
            ...(row.capabilities.embeddings && row.protocol !== "openai" ? ["embeddings"] : []),
          ];
          if (unavailable.length) card.append(el("p", t("connections.unavailableThroughThisSavedConnection", { join: unavailable.join(", ") }), "muted"));
        }
        const controls = el("div", "", "connection-actions"), definition = catalog.protocols.find(p => p.protocol === row.protocol);
        controls.append(button(row.read_only ? t("connections.saveAsConnection") : t("connections.edit2"), () => edit(category, row, row.read_only)));
        if (canChatWith(row)) {
          const use = button(t("connections.useInChat"), () => actions.useModel(row)); use.disabled = actions.chatAvailable?.() === false; controls.append(use);
          if (use.disabled) { card.append(el("p", t("connections.managedConnectionsAreAvailableIn"), "muted")); if (actions.openChatSettings) controls.append(button(t("connections.chatConnectionSettings"), actions.openChatSettings)); }
        }
        for (const operation of definition?.operations ?? []) {
          const action = button(operation === "test" ? t("connections.testConnection") : operation === "list" ? (category === "model" ? t("connections.listModels") : category === "tool" ? t("connections.listTools") : t("connections.browse")) : t("connections.query"), () => operation === "query" ? query(row, card, true) : void operate(row, operation));
          action.disabled = busy.has(row.connection_id) || !row.enabled || row.credential_status === "missing"; controls.append(action);
        }
        if (!row.read_only) controls.append(button(t("connections.remove"), () => {
          const confirmation = el("div", "", "connection-remove-confirm");
          confirmation.append(el("p", t("connections.removeFromSavedConnections", { label: row.label })), el("p", removalKeeps(category), "muted"), button(t("connections.removeConnection"), () => {
            if (busy.has(row.connection_id)) return; busy.add(row.connection_id);
            void actions.remove(row.connection_id, row.revision).then(() => { results.delete(row.connection_id); return refresh(); })
              .catch(error => { notices.set(category, safeError(error)); target.status.textContent = safeError(error); }).finally(() => { busy.delete(row.connection_id); render(); });
          }), button(t("connections.cancel"), () => confirmation.remove())); controls.replaceChildren(confirmation);
        }));
        card.append(controls);
        const detail = el("details"); detail.append(el("summary", t("connections.connectionDetails")), el("p", row.endpoint), el("p", t("connections.revision", { revision: row.revision, value: row.credential_status === "configured" ? t("connections.credentialsSaved") : row.credential_status === "missing" ? t("connections.credentialsNeeded") : t("connections.noCredentialRequired") }), "muted"));
        if (row.capabilities) detail.append(el("p", t("connections.capabilitiesAreDeclaredSettings", { value: row.capabilities.context_window ? t("connections.contextWindow", { toLocaleString: row.capabilities.context_window.toLocaleString() }) : t("connections.contextWindowNotSpecified") }), "muted"));
        if (row.last_check?.connection_revision === row.revision) detail.append(el("p", `${dateIn(row.last_check.checked_at)} · ${row.last_check.summary}`, "muted"));
        if (category === "compute") detail.append(el("p", t("connections.checksReadInventoryTheyDo"), "muted"));
        if (category === "tool") detail.append(el("p", t("connections.toolCallsAskFirst"), "muted"));
        if (category === "knowledge" && row.protocol === "local-knowledge") detail.append(el("p", row.options["path"] ? t("connections.localKnowledgeStore", { value: row.options["path"] }) : t("connections.thisConnectionReadsTheCurrent"), "muted"));
        card.append(detail);
        // The question above its answers: drawn after them, a query's box moved under its results each time it ran.
        if (queryOpen.has(row.connection_id)) query(row, card);
        const result = results.get(row.connection_id);
        if (result && result.connection_revision === row.revision) {
          const output = el("section", "", "connection-result"); output.append(el("p", result.summary));
          const request = resultRequests.get(row.connection_id);
          if (request?.input.query) output.append(el("p", t("connections.resultsFor", { query: request.input.query }), "muted"));
          // A search that finished says how much it searched in its summary; one cut short is counted here.
          if (result.coverage && !result.coverage.complete) output.append(el("p", t("connections.ofFilesSearchedPartialSearch", { toLocaleString: result.coverage.next_index.toLocaleString(), toLocaleString2: result.coverage.total_files.toLocaleString() }), "muted"));
          if (result.embedding) output.append(el("p", t("connections.embeddingConnectionRevisionDimensions", { model: result.embedding.model, connection_id: result.embedding.connection_id, revision: result.embedding.revision, dimensions: result.embedding.dimensions }), "muted"));
          if (result.embedding_usage && Number.isSafeInteger(result.embedding_usage.input_tokens) && result.embedding_usage.input_tokens >= 0) output.append(el("p", t("connections.reportedEmbeddingInputTokens", { input_tokens: result.embedding_usage.input_tokens }), "muted"));
          if (result.items) {
            // A test's summary is its answer; "no items" under it read as something missing.
            if (!result.items.length && result.operation !== "test") output.append(el("p", result.coverage && !result.coverage.complete ? t("connections.noMatchesInThePortion") : t("connections.theServiceReturnedNoItems"), "muted"));
            for (const item of result.items) { const line = el("div", "", "connection-result-item"); line.append(el("strong", item.label)); if (item.text) line.append(el("p", item.text));
              if (typeof item.score === "number") line.append(el("small", t("connections.serviceScore", { score: item.score }), "muted"));
              if (item.metadata && Object.keys(item.metadata).length) { const meta = el("details"); meta.append(el("summary", t("connections.details")), el("pre", JSON.stringify(item.metadata, null, 2))); line.append(meta); }
              if (category === "model") line.append(button(t("connections.addThisModel"), () => edit("model", { ...row, label: item.label, model: item.id }, true)));
              output.append(line);
            }
            if (result.truncated && !result.coverage) output.append(el("p", t("connections.partialResultsMoreItemsAre"), "muted"));
            if (result.next_cursor && request) {
              if (result.items.length >= resultLimit) output.append(el("p", t("connections.showingTheFirst1000"), "muted"));
              else {
                const next = button(result.operation === "query" ? t("connections.searchNextPortion") : t("connections.loadNextPortion"), () => {
                  if (!continueAllowed.has(row.connection_id)) return;
                  void operate(row, request.operation, { ...request.input, cursor: result.next_cursor! });
                }, "secondary connection-continue");
                next.disabled = busy.has(row.connection_id) || !continueAllowed.has(row.connection_id); output.append(next);
              }
            }
          }
          card.append(output);
        }
        target.list.append(card);
      }
    }
    const keys = root.querySelector<HTMLElement>("#connection-credentials");
    if (keys) {
      keys.replaceChildren();
      for (const row of catalog.connections) keys.append(button(`${row.label} · ${row.credential_status.replaceAll("_", " ")}`, () => { actions.navigate(row.category === "knowledge" || row.category === "vector" ? "knowledge" : "resources"); edit(row.category, row); }));
      // Say where the button goes: it leaves Settings for the Resources tab, which is where connections
      // are added and removed, and a button named "Manage connections" that changed tabs read as a fault.
      if (available && !catalog.connections.length) keys.append(el("p", t("connections.addAModelStoreOr"), "muted"), el("p", t("connections.managedUnderResources"), "muted"), button(t("connections.openModelsInResources"), () => actions.navigate("resources")));
    }
  }
  function safeError(error: unknown, secrets: string[] = []): string {
    let text = error instanceof Error ? error.message : "The connection request could not finish.";
    if (/^no route for .*\/v1\/connections/.test(text)) text = "Connection editing needs the updated local Imbra service. Start that service, then refresh these connections.";
    for (const secret of secrets) if (secret) text = text.split(secret).join("[redacted]"); return text;
  }
  async function operate(row: PublicConnection, operation: ConnectionOperation, extra: Omit<ConnectionQuery, "expected_revision" | "limit"> = {}): Promise<void> {
    if (busy.has(row.connection_id)) return; busy.add(row.connection_id); render();
    const target = hosts.get(row.category)!; notices.delete(row.category); target.status.textContent = operation === "test" ? t("connections.checkingConnection") : t("connections.readingFromConnection");
    try {
      if (!extra.cursor) continueAllowed.delete(row.connection_id);
      const value = await actions.operate(row.connection_id, operation, { expected_revision: row.revision, limit: 50, ...extra });
      if (value.connection_id !== row.connection_id || value.connection_revision !== row.revision || value.operation !== operation || value.status !== "ok") throw new Error("The service did not confirm this connection operation.");
      const previous = results.get(row.connection_id);
      if (extra.cursor) {
        if (!previous || previous.connection_revision !== row.revision || previous.next_cursor !== extra.cursor || !previous.coverage || !value.coverage || value.coverage.start_index !== previous.coverage.next_index || value.coverage.total_files !== previous.coverage.total_files)
          throw new Error("The store changed between search portions. Run the query again to restart; earlier matches are kept below.");
        const items = new Map([...(previous.items ?? []), ...(value.items ?? [])].map(item => [item.id, item]));
        results.set(row.connection_id, { ...value, items: [...items.values()].slice(0, resultLimit) });
      } else results.set(row.connection_id, value);
      const { cursor: _cursor, ...input } = extra;
      resultRequests.set(row.connection_id, { operation, input });
      if (operation !== "query" || queryDrafts.get(row.connection_id)?.trim() === extra.query) continueAllowed.add(row.connection_id);
      await refresh();
    } catch (error) { await refresh(); notices.set(row.category, safeError(error)); target.status.textContent = safeError(error); }
    finally { busy.delete(row.connection_id); render(); }
  }
  function query(row: PublicConnection, card: HTMLElement, focus = false): void {
    if (card.querySelector(".connection-query")) return;
    queryOpen.add(row.connection_id);
    const form = el("form", "", "connection-query"), input = el("textarea"); input.value = queryDrafts.get(row.connection_id) ?? "";
    input.addEventListener("input", () => {
      queryDrafts.set(row.connection_id, input.value); continueAllowed.delete(row.connection_id);
      for (const next of card.querySelectorAll<HTMLButtonElement>(".connection-continue")) next.disabled = true;
    });
    const mode = el("select"); mode.setAttribute("aria-label", t("connections.queryMode"));
    for (const [value, label] of [["text", "Ask a question"], ["vector", "Enter a numeric vector"]] as const) { const option = el("option", label); option.value = value; mode.append(option); }
    mode.value = numericQueries.has(row.connection_id) ? "vector" : "text";
    const models = catalog.connections.filter(model => model.category === "model" && model.protocol === "openai" && model.enabled && model.credential_status !== "missing" && model.capabilities?.embeddings && model.capabilities.input_modalities.includes("text"));
    const embedding = el("select"); embedding.setAttribute("aria-label", t("connections.embeddingModel")); const choose = el("option", t("connections.chooseAnEmbeddingModel")); choose.value = ""; embedding.append(choose);
    for (const model of models) { const option = el("option", (model.local ? t("connections.thisMachineRevision", { label: model.label, revision: model.revision }) : t("connections.remoteRevision", { label: model.label, revision: model.revision }))); option.value = connectionChoice(model); embedding.append(option); }
    embedding.value = queryModels.get(row.connection_id) ?? "";
    embedding.addEventListener("change", () => queryModels.set(row.connection_id, embedding.value));
    const embeddingHelp = el("p", t("connections.yourQueryIsSentTo"), "muted");
    const addEmbedding = button(t("connections.addEmbeddingModel"), () => { actions.navigate("resources"); edit("model"); });
    const sync = () => {
      const vector = row.category === "vector" && mode.value === "vector";
      input.setAttribute("aria-label", vector ? t("connections.queryVector") : t("connections.knowledgeQuery")); input.placeholder = vector ? "[0.1, 0.2, …]" : t("connections.whatAreYouLookingFor");
      embedding.hidden = embeddingHelp.hidden = addEmbedding.hidden = row.category !== "vector" || vector;
      if (vector) numericQueries.add(row.connection_id); else numericQueries.delete(row.connection_id);
    };
    mode.addEventListener("change", sync); mode.hidden = row.category !== "vector"; sync();
    const status = el("p", "", "muted"), submit = el("button", t("connections.runQuery")); submit.type = "submit"; submit.disabled = busy.has(row.connection_id);
    form.append(mode, input, embedding, embeddingHelp, addEmbedding, submit, button(t("connections.closeQuery"), () => { queryOpen.delete(row.connection_id); form.remove(); }), status); card.append(form); if (focus) input.focus();
    form.addEventListener("submit", event => {
      event.preventDefault(); if (busy.has(row.connection_id)) return; queryDrafts.set(row.connection_id, input.value);
      try {
        if (row.category === "vector" && mode.value === "vector") {
          const value: unknown = JSON.parse(input.value);
          if (!Array.isArray(value) || !value.length || value.length > 65536 || value.some(v => typeof v !== "number" || !Number.isFinite(v))) throw new Error("Enter an array of finite embedding values.");
          void operate(row, "query", { vector: value as number[] }); return;
        }
        const value = input.value.trim(); if (!value || value.length > 8000) throw new Error("Enter a query of up to 8,000 characters.");
        if (row.category !== "vector") { void operate(row, "query", { query: value }); return; }
        const selected = readConnectionChoice(embedding.value), model = models.find(model => model.connection_id === selected?.id && model.revision === selected.revision);
        if (!model) throw new Error("Choose a current embedding model, or add one in Resources.");
        void operate(row, "query", { query: value, embedding_connection_id: model.connection_id, embedding_connection_revision: model.revision });
      } catch (error) { status.textContent = safeError(error); }
    });
  }

  function edit(category: ConnectionCategory, existing?: PublicConnection, copy = false, preset?: ConnectionPreset, place?: HTMLElement): void {
    if (!available || savingEditor) return;
    if (editing) {
      const held=hosts.get(editing.category), current=editorHost?.querySelector<HTMLElement>("form");
      if (current && editorSignature(current)!==editorBaseline) {
        held!.status.textContent=t("connections.yourCurrentChangesAreKept");
        actions.navigate(["knowledge","vector"].includes(editing.category)?"knowledge":"resources");
        current.scrollIntoView({block:"nearest"});current.querySelector<HTMLInputElement>("input")?.focus({preventScroll:true});return;
      }
    }
    for (const target of hosts.values()) target.form.replaceChildren();
    editorHost?.replaceChildren();
    const target = hosts.get(category); if (!target) return;
    const host = place ?? target.form; editorHost = host;
    const opener = typeof document !== "undefined" ? document.activeElement as HTMLElement | null : null;
    const id = existing && !copy ? existing.connection_id : `connection-${crypto.randomUUID().slice(0, 12)}`;
    editing = { id, category, revision: existing && !copy ? existing.revision : 0 };
    let draft: ConnectionFields = existing ? editableConnection(existing) : {
      label: preset?.label ?? "", category, protocol: catalog.protocols.find(p => p.category === category)?.protocol ?? "", endpoint: "", local: false, enabled: true, auth_type: "none", model: preset?.model ?? "",
      capabilities: category === "model" ? { input_modalities: ["text"], output_modalities: ["text"], tools: false, embeddings: false, context_window: null } : null, options: {},
    };
    if (!existing) { draft.protocol = preset?.protocol ?? draft.protocol; draft.auth_type = preset?.auth_type ?? authFor(draft.protocol); draft.endpoint = preset?.endpoint ?? cloudEndpoints[draft.protocol] ?? (draft.protocol === "local-knowledge" ? "workspace" : ""); draft.local = preset?.local ?? draft.protocol === "local-knowledge"; }
    const form = el("form", "", "connection-form"), error = el("p", "", "connection-form-status"); error.setAttribute("role", "status");
    const fields = el("div", "", "connection-fields"), actionsRow = el("div", "", "connection-actions"), save = el("button", existing && !copy ? t("connections.saveChanges") : t("connections.add", { value: singular[category] })); save.type = "submit";
    actionsRow.append(save, button(t("connections.cancel"), () => { if (savingEditor) return; editing = null; host.replaceChildren(); (opener?.isConnected ? opener : target.add ?? target.refresh).focus(); }));
    // Removing is part of managing: the editor opened from a model's row can remove it there, with the
    // same confirmation the connection's card asks for, rather than sending the person to find that card.
    if (existing && !copy && !existing.read_only) actionsRow.append(button(t("connections.remove"), () => {
      if (savingEditor) return;
      const confirmation = el("div", "", "connection-remove-confirm");
      const back = () => { confirmation.remove(); actionsRow.hidden = false; };
      confirmation.append(el("p", t("connections.removeFromSavedConnections", { label: existing.label })), el("p", removalKeeps(category), "muted"),
        button(t("connections.removeConnection"), () => {
          if (busy.has(existing.connection_id)) return; busy.add(existing.connection_id);
          void actions.remove(existing.connection_id, existing.revision)
            .then(() => { results.delete(existing.connection_id); if (editing?.id === id) { editing = null; host.replaceChildren(); } return refresh(); })
            .catch(failure => { back(); error.textContent = safeError(failure); })
            .finally(() => { busy.delete(existing.connection_id); render(); });
        }), button(t("connections.cancel"), back));
      actionsRow.hidden = true; form.append(confirmation);
    }, "secondary connection-remove"));
    form.append(el("h4", existing && !copy ? t("connections.edit", { label: existing.label }) : t("connections.add", { value: singular[category] })), fields, error, actionsRow); host.append(form);
    let read: (validate?: boolean) => ConnectionSave, secretValues: () => string[] = () => [];
    let changedProtocol = false;
    function draw(): void {
      fields.replaceChildren();
      const protocol = catalog.protocols.find(p => p.protocol === draft.protocol && p.category === category);
      if (!protocol) { error.textContent = t("connections.chooseAProtocolSupportedBy"); save.disabled = true; return; }
      // A tool server is a program started on this machine: a command, its arguments and its environment,
      // not an address and a key. The same record underneath; the form asks for it in those words.
      const tool = protocol.protocol === "mcp-stdio";
      const authenticationModes = supportedAuthentication(protocol.protocol);
      if (!authenticationModes.length) { error.textContent = t("connections.updateTheAppToConfigure"); save.disabled = true; return; }
      if (!authenticationModes.includes(draft.auth_type)) draft.auth_type = authenticationModes[0]!;
      const inputs = new Map<string, HTMLInputElement>();
      const input = (key: string, label: string, value: string, parent: HTMLElement = fields, type = "text") => {
        const wrapper = el("label", label), control = el("input"); control.type = type; control.value = value; control.setAttribute("aria-label", label); control.name = key;
        wrapper.append(control); parent.append(wrapper); inputs.set(key, control); return control;
      };
      const toggle = (key: string, label: string, checked: boolean, parent: HTMLElement) => { const field = input(key, label, "", parent, "checkbox"); field.checked = checked; return field; };
      const name = input("label", t("connections.name"), draft.label); name.required = true; name.maxLength = 120;
      const selectLabel = el("label", t("connections.connectionType")), select = el("select"); select.setAttribute("aria-label", t("connections.connectionType"));
      for (const item of catalog.protocols.filter(p => p.category === category)) { const option = el("option", item.label); option.value = item.protocol; select.append(option); } select.value = protocol.protocol; selectLabel.append(select); fields.append(selectLabel);
      selectLabel.hidden = catalog.protocols.filter(p => p.category === category).length < 2;
      const endpoint = input("endpoint", tool ? t("connections.command") : t("connections.endpoint"), draft.endpoint); endpoint.required = true; endpoint.maxLength = 2048; endpoint.placeholder = tool ? "npx" /* i18n-exempt: a program's name */ : protocol.protocol === "openai" ? t("connections.http127001") : "https://service.example/api" /* i18n-exempt: an identifier, the same in every language */;
      if (tool) { endpoint.spellcheck = false; endpoint.autocapitalize = "off"; }
      if (protocol.protocol === "local-knowledge") {
        endpoint.readOnly = true; endpoint.parentElement?.remove();
        fields.append(el("p", t("connections.useThisWorkspaceSKnowledge"), "muted"));
      }
      if (category === "model") {
        const modelRow = el("div", "", "connection-inline-field"); fields.append(modelRow);
        const model = input("model", t("connections.servingModelName"), draft.model ?? "", modelRow); model.required = true; model.maxLength = 256;
        if (actions.probe) {
          const probe = actions.probe;
          const pick = el("select", "", "connection-model-pick"); pick.hidden = true; pick.setAttribute("aria-label", t("connections.modelsTheEndpointServes"));
          const found = el("p", "", "muted connection-found"); found.setAttribute("role", "status");
          const find = button(t("connections.findModels"), () => void (async () => {
            // The field shows this machine's runtime, where a model most often is, and asking it is what
            // somebody who left the field as it looked meant; "Enter the endpoint first" answered them.
            if (!endpoint.value.trim() && protocol.protocol === "openai") endpoint.value = t("connections.http127001");
            let value: ConnectionSave;
            try { value = read(false); } catch (failure) { found.textContent = safeError(failure, secretValues()); return; }
            if (!value.endpoint) { found.textContent = t("connections.enterTheEndpointFirst"); endpoint.focus(); return; }
            const { expected_revision: _revision, credentials, ...rest } = value;
            const request: ConnectionProbe = { ...rest, ...(credentials !== undefined ? { credentials } : existing && !copy ? { connection_id: existing.connection_id, expected_revision: existing.revision } : {}) };
            find.disabled = true; found.textContent = t("connections.askingForModels");
            try {
              const result = await probe(request);
              const first = el("option", t("connections.chooseAModelFound")); first.value = "";
              pick.replaceChildren(first, ...result.items.map(item => { const option = el("option", item.label === item.id ? item.id : `${item.label} (${item.id})`); option.value = item.id; return option; }));
              pick.hidden = result.items.length === 0;
              found.textContent = result.items.length ? t("connections.modelsFound", { count: result.items.length }) : result.summary;
              if (result.items.length) pick.focus();
            } catch (failure) { found.textContent = safeError(failure, secretValues()); }
            finally { find.disabled = false; }
          })(), "secondary connection-find");
          // Choosing fills the exact name, and the display name too while it is still empty.
          pick.addEventListener("change", () => { if (!pick.value) return; model.value = pick.value; if (!name.value.trim()) name.value = pick.value; });
          modelRow.append(find); fields.append(found, pick);
        }
      }
      const settings = el("details"); settings.append(el("summary", t("connections.optionsAndCapabilities"))); fields.append(settings);
      const local = toggle("local", t("connections.runsOnThisMachine"), draft.local, settings); local.disabled = true;
      const localEndpoint = () => { if (tool) return true; try { return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(endpoint.value).hostname); } catch { return protocol.protocol === "local-knowledge"; } };
      endpoint.addEventListener("input", () => { local.checked = localEndpoint(); }); local.checked = localEndpoint();
      toggle("enabled", t("connections.enabled"), draft.enabled, settings);
      const insecure = toggle("allow_insecure_http", t("connections.allowUnencryptedHttpToThis"), draft.allow_insecure_http === true, settings);
      // Neither applies to a program on this machine: it is local by definition and speaks no HTTP.
      if (tool) for (const control of [local, insecure]) if (control.parentElement) control.parentElement.hidden = true;
      const options = new Map<string, HTMLInputElement>();
      const optionLabel = (field: string) => protocol.protocol === "local-knowledge" && field === "path" ? t("connections.storeFolderOptional")
        : tool && field === "args" ? t("connections.arguments") : tool && field === "cwd" ? t("connections.workingFolderOptional") : human(field);
      for (const field of protocol.option_fields) options.set(field, input(`option:${field}`, optionLabel(field), draft.options[field] ?? "", fields));
      if (tool) {
        const args = options.get("args"); if (args) { args.placeholder = "-y @modelcontextprotocol/server-everything" /* i18n-exempt: a command line */; args.spellcheck = false; }
        const cwd = options.get("cwd"); if (cwd) cwd.spellcheck = false;
      }
      if (protocol.protocol === "local-knowledge") { const folder = options.get("path"); if (folder) folder.placeholder = t("connections.defaultCurrentWorkspaceKnowledgeStore"); }
      options.get("region")?.addEventListener("input", () => { if (protocol.protocol === "aws-ec2") { const region = options.get("region")!.value.trim(); endpoint.value = region ? `https://ec2.${region}.amazonaws.com${region.startsWith("cn-") ? ".cn" : ""}` : ""; } });
      const capabilityInputs = new Map<string, HTMLInputElement>();
      if (draft.capabilities) {
        const c = draft.capabilities;
        for (const modality of ["text", "image", "audio", "video"] as const) capabilityInputs.set(`in:${modality}`, toggle(`in:${modality}`, t("connections.input", { human: human(modality) }), c.input_modalities.includes(modality), settings));
        for (const modality of ["text", "image", "audio"] as const) capabilityInputs.set(`out:${modality}`, toggle(`out:${modality}`, t("connections.output", { human: human(modality) }), c.output_modalities.includes(modality), settings));
        toggle("tools", t("connections.toolCalls"), c.tools, settings); toggle("embeddings", t("connections.embeddings"), c.embeddings, settings);
        const context = input("context_window", t("connections.contextWindowTokensOptional"), c.context_window === null ? "" : String(c.context_window), settings, "number"); context.min = "1"; context.step = "1";
        settings.append(el("p", t("connections.declareModelCapabilitiesAConnection"), "muted"));
      }
      const authLabel = el("label", t("connections.authentication")), auth = el("select"); auth.setAttribute("aria-label", t("connections.authentication"));
      for (const value of authenticationModes) { const option = el("option", value === "none" ? t("connections.noAuthentication") : value === "api_key" ? t("connections.apiKeyOrToken") : t("connections.accessKeyPair")); option.value = value; auth.append(option); }
      auth.value = draft.auth_type; authLabel.append(auth); fields.append(authLabel);
      if (protocol.protocol === "local-knowledge") { auth.value = "none"; auth.disabled = true; authLabel.hidden = true; }
      // Whether a tool server has secrets follows from whether its environment says anything.
      if (tool) authLabel.hidden = true;
      const credentialMode = el("select"); credentialMode.setAttribute("aria-label", t("connections.savedCredentials"));
      for (const [value, label] of [["keep", "Keep saved credentials"], ["replace", "Enter credentials"], ["clear", "Clear saved credentials"]] as const) { const option = el("option", label); option.value = value; credentialMode.append(option); }
      credentialMode.value = existing && !copy && !changedProtocol ? "keep" : "replace";
      const secretFields = el("div", "", "connection-secret-fields"), secretInputs = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
      const required = protocol.protocol === "compute-http" ? ["api_key"] : protocol.credential_fields;
      for (const field of [...new Set([...required, ...(protocol.optional_credential_fields ?? [])])]) {
        if (tool && field === "env") {
          // Lines, so not a password field: NAME=value each, saved with the other credentials and never shown again.
          const wrapper = el("label", t("connections.environmentOptional")), area = el("textarea"); area.name = "credential:env"; area.rows = 3; area.spellcheck = false; area.maxLength = 8192;
          area.autocomplete = "off"; area.placeholder = "API_TOKEN=…" /* i18n-exempt: an example variable */; area.setAttribute("aria-label", t("connections.environmentOptional"));
          wrapper.append(area); secretFields.append(wrapper, el("p", t("connections.environmentHelp"), "muted")); secretInputs.set(field, area); continue;
        }
        const control = input(`credential:${field}`, `${human(field)}${required.includes(field) ? "" : t("connections.optional")}`, "", secretFields, "password"); control.autocomplete = "new-password"; control.spellcheck = false; control.maxLength = 16384; secretInputs.set(field, control);
      }
      const savedEnvironment = tool && !!existing && !copy && !changedProtocol && existing.auth_type !== "none";
      const syncAuth = () => {
        if (tool) { credentialMode.hidden = !savedEnvironment; secretFields.hidden = savedEnvironment && credentialMode.value !== "replace"; return; }
        credentialMode.hidden = auth.value === "none"; secretFields.hidden = auth.value === "none" || credentialMode.value !== "replace";
      };
      auth.addEventListener("change", syncAuth); credentialMode.addEventListener("change", syncAuth); fields.append(credentialMode, secretFields); syncAuth();
      // What must be filled in comes first; the settings most people never open come last.
      fields.append(settings);
      secretValues = () => [...secretInputs.values()].map(input => input.value).filter(Boolean);
      const optionValues = () => Object.fromEntries([...options].filter(([, input]) => input.value.trim()).map(([key, input]) => [key, input.value.trim()]));
      read = (validate = true) => {
        if (tool) {
          const mode = savedEnvironment ? credentialMode.value : "replace", env = secretInputs.get("env")?.value.trim() ?? "";
          if (validate && mode === "keep" && existing && endpoint.value.trim() !== existing.endpoint) throw new Error(t("connections.newCommandNeedsEnvironment"));
          return { label: name.value.trim(), category, protocol: select.value, endpoint: endpoint.value.trim(), local: true, enabled: inputs.get("enabled")!.checked, allow_insecure_http: false,
            auth_type: mode === "keep" || (mode === "replace" && env) ? "api_key" : "none", model: null, capabilities: null, options: optionValues(), expected_revision: editing!.revision,
            ...(mode === "keep" ? {} : { credentials: mode === "replace" && env ? { env } : null }) };
        }
        if (validate && !authenticationModes.includes(auth.value as ConnectionFields["auth_type"])) throw new Error("Choose an authentication method supported by this connection type.");
        if (validate && auth.value !== "none" && credentialMode.value === "replace" && required.some(field => !secretInputs.get(field)?.value.trim())) throw new Error("Enter the required credentials, or choose a supported authentication method.");
        if (validate && existing && !copy && auth.value !== "none" && credentialMode.value === "keep" && (endpoint.value.trim() !== existing.endpoint || auth.value !== existing.auth_type || select.value !== existing.protocol)) throw new Error("Changing the endpoint or authentication requires entering credentials again.");
        const optionsValue = optionValues();
        const context = inputs.get("context_window")?.value.trim() ?? "";
        if (context && (!Number.isSafeInteger(Number(context)) || Number(context) < 1)) throw new Error("Context window must be a positive whole number, or blank when unknown.");
        return { label: name.value.trim(), category, protocol: select.value, endpoint: endpoint.value.trim(), local: localEndpoint(), enabled: inputs.get("enabled")!.checked,
          allow_insecure_http: inputs.get("allow_insecure_http")!.checked, auth_type: auth.value as ConnectionFields["auth_type"], model: category === "model" ? inputs.get("model")!.value.trim() : null,
          capabilities: category === "model" ? { input_modalities: [...capabilityInputs].filter(([key, input]) => key.startsWith("in:") && input.checked).map(([key]) => key.slice(3)) as NonNullable<ConnectionFields["capabilities"]>["input_modalities"],
            output_modalities: [...capabilityInputs].filter(([key, input]) => key.startsWith("out:") && input.checked).map(([key]) => key.slice(4)) as NonNullable<ConnectionFields["capabilities"]>["output_modalities"],
            tools: inputs.get("tools")!.checked, embeddings: inputs.get("embeddings")!.checked, context_window: context ? Number(context) : null } : null,
          options: optionsValue, expected_revision: editing!.revision,
          ...(auth.value === "none" || credentialMode.value === "clear" ? { credentials: null } : credentialMode.value === "replace" ? { credentials: Object.fromEntries([...secretInputs].filter(([, input]) => input.value.trim()).map(([key, input]) => [key, input.value.trim()])) } : {}),
        };
      };
      select.addEventListener("change", () => { try { const { credentials: _secret, expected_revision: _revision, ...currentFields } = read(false); draft = { ...currentFields, protocol: select.value, endpoint: cloudEndpoints[select.value] ?? (select.value === "local-knowledge" ? "workspace" : ""), auth_type: authFor(select.value), options: {}, local: select.value === "local-knowledge" }; changedProtocol = true; draw(); } catch (failure) { select.value = draft.protocol; error.textContent = safeError(failure, secretValues()); } });
    }
    draw(); editorBaseline=editorSignature(form); form.scrollIntoView({block:"nearest"}); form.querySelector<HTMLInputElement>("input")?.focus({preventScroll:true});
    form.addEventListener("submit", event => {
      event.preventDefault(); if (save.disabled || editing?.id !== id) return;
      let value: ConnectionSave;
      try {
        value = read(); if (!value.label || !value.endpoint || (category === "model" && !value.model)) throw new Error(category === "tool" ? t("connections.completeNameAndCommand") : "Complete the name, endpoint and model fields.");
        // A second server running the same program offers every one of its tools twice, under another name.
        const same = category === "tool" ? catalog.connections.find(row => row.category === "tool" && row.connection_id !== id && row.endpoint === value.endpoint &&
          JSON.stringify(row.options["args"] ?? "") === JSON.stringify(value.options["args"] ?? "") && (row.options["cwd"] ?? "") === (value.options["cwd"] ?? "")) : undefined;
        if (same) throw new Error(t("connections.toolServerAlreadyAdded", { label: same.label }));
      }
      catch (failure) { error.textContent = safeError(failure, secretValues()); return; }
      savingEditor = true; save.disabled = true; for (const control of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")) control.disabled = true; error.textContent = t("connections.savingConnection");
      const adding = value.expected_revision === 0;
      void actions.save(id, value).then(async row => {
        if (row.connection_id !== id || row.revision <= value.expected_revision) throw new Error("The gateway did not confirm this saved connection.");
        if (editing?.id === id) { editing = null; host.replaceChildren(); }
        await refresh();
        /*
         * Something new on this machine is checked as it is added, and a tool server says what it offers.
         * A tool server stood as "Not checked" until two more presses, Test connection and List tools, and
         * only those said whether the program started at all. Here it is only started to be asked; its
         * tools are still asked about on every call. Nothing remote is contacted unasked.
         *
         * A model's server too: one added at a port nothing listened on read "Status unknown" in Models,
         * the same as one that worked, until a message sent to it failed (2026-09-30). The check asks the
         * server for its list of models; it runs nothing.
         */
        const saved = catalog.connections.find(entry => entry.connection_id === id);
        const offered = catalog.protocols.find(entry => entry.protocol === saved?.protocol)?.operations ?? [];
        if (adding && saved?.local && saved.enabled && (saved.category === "tool" || saved.category === "knowledge" || saved.category === "model") && offered.includes("test")) {
          await operate(saved, "test");
          const checked = catalog.connections.find(entry => entry.connection_id === id);
          if (checked && checked.category === "tool" && offered.includes("list") && !notices.has("tool")) await operate(checked, "list");
        }
      }).catch(async failure => {
        if (editing?.id !== id) return;
        error.textContent = safeError(failure, secretValues());
        if (failure && typeof failure === "object" && "code" in failure && failure.code === "stale_connection") {
          await refresh(); const current = catalog.connections.find(row => row.connection_id === id);
          if (current && editing?.id === id) {
            const compare = el("details"); compare.append(el("summary", t("connections.savedVersionIsNowRevision", { revision: current.revision })), el("pre", JSON.stringify(editableConnection(current), null, 2)));
            error.append(compare, button(t("connections.keepDraftAndUseRevision", { revision: current.revision }), () => { if (editing?.id === id) editing.revision = current.revision; error.textContent = t("connections.draftRetainedReviewItAnd"); }));
          }
        }
      }).finally(() => { savingEditor = false; save.disabled = false; for (const control of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")) control.disabled = control.name === "local"; });
    });
  }
  async function refresh(): Promise<void> {
    if (pending || destroyed) return; pending = true;
    try { const next = await actions.list(); if (destroyed) return; catalog = next; available = true; render(); actions.changed(catalog); }
    catch (error) { if (destroyed) return; available = false; for (const target of hosts.values()) { target.status.textContent = safeError(error); if (target.add) target.add.disabled = true; } }
    finally { pending = false; }
  }
  const openModels = () => { const disclosure = hosts.get("model")?.host.closest<HTMLDetailsElement>("details"); if (disclosure) disclosure.open = true; };
  void refresh();
  return { refresh, refreshContext: render,
    /** Open the model editor; `place` draws it there (beside the button pressed) rather than in its section. */
    editModel: (preset: { model?: string; label?: string }, place?: HTMLElement) => { actions.navigate("resources"); if (!place) openModels(); edit("model", undefined, false, preset, place); },
    editExistingModel: (id: string, revision: number, place?: HTMLElement) => { actions.navigate("resources"); if (!place) openModels(); const row = catalog.connections.find(row => row.connection_id === id && row.revision === revision); if (row) edit("model", row, false, undefined, place); else { notices.set("model", "This model connection changed. Refresh connections, then choose its current version."); render(); } }, destroy() { destroyed = true; for (const target of hosts.values()) target.host.replaceChildren(); editorHost?.replaceChildren(); } };
}
