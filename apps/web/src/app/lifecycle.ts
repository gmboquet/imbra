import { mountCompactComposer } from "../compact-composer.js";
import { navigationKey, readNavigation } from "../workspace-navigation.js";
import { mountResourceInventory } from "../resource-inventory.js";
import { mountConnections } from "../connections-view.js";
import { mountWebSearchSettings } from "../websearch-settings.js";
import { connectionChoice } from "../connections.js";
import { t } from "../i18n.js";
import { mountCopyControls } from "../copy-controls.js";
import { mountResourcePreview } from "../resource-preview.js";
import { publicError } from "../operational-health.js";
import { keepFocusAcrossRedraws } from "../focus-keeper.js";
import { mountWorkspaceLayout } from "../workspace-layout.js";
import { mountTeamSkills } from "../team-skills-view.js";
import { skillChoices } from "../team-skills.js";
import { mountWorkspaceHubs } from "../workspace-hubs.js";
import { GatewayError } from "../gateway.js";
import { followEventStream } from "../event-stream.js";
import { EventProjection } from "../event-replay.js";
import type { HttpGateway } from "../http-gateway.js";
import { insertionFor } from "../completion.js";
import { resolveAddress, type Addressable } from "../addressing.js";
import { adopt, readStored, storedKey } from "../conversation-store.js";
import { adoptArchive, archiveKey, readArchive } from "../transcript-archive.js";
import { mountModelCatalog } from "../model-catalog-view.js";
import { modelSourcesGateway, removalTarget } from "../model-sources.js";
import { mountModelFolder, mountModelSources, type ModelSourcesView } from "../model-sources-view.js";
import { mountResearchRecordLoader } from "../research-record-view.js";
import { PROJECT_CHANGED } from "../project-store.js";
import { encodeModelChoice, resolvePolicy } from "../chat-policy.js";
import { mountProjectWorkspace } from "../project-workspace-view.js";
import { resolveOutstanding } from "../conversation-project.js";
import { mountLibraryWorkspace } from "../library-workspace-view.js";
import { mountDurableChat } from "../durable-chat-view.js";
import { mountLibraryGraph } from "../library-graph-view.js";
import { viewAvailable } from "../unavailable-views.js";
import { install } from "./core.js";
import { $, element, HEARTBEAT_MS, LIVE_EVENTS, nowRFC3339, errorMessage, trimLive } from "./support.js";

/*
 * Starting the app, keeping it in step with the daemon, and drawing what arrives.
 *
 * `start` wires every view once; `refresh` reads the workbench and `follow` keeps reading its events;
 * `render` hands the new state to each view. `announce` and `busy` are how any part of the app tells
 * the person something is happening.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    start(): Promise<void>;
    refresh(quiet?: boolean): Promise<void>;
    refreshWorkbench(quiet?: boolean): Promise<void>;
    resolveProjectDrafts(): void;
    follow(): void;
    beat(): void;
    scheduleReconnect(): void;
    render(): void;
    announce(message: string, error?: boolean, kind?: "workbench-connection"): void;
    busy(value: boolean): void;
  }
}

install({
  async start(): Promise<void> {
    // Before anything draws: every redraw below replaces elements, and a keyboard user's focus should
    // outlive the ten-second refresh rather than be dropped to the top of the page by it.
    keepFocusAcrossRedraws(this.root);
    this.root.querySelector("#application-dismiss")?.addEventListener("click", () => {
      this.announce("");
      this.root.querySelector<HTMLElement>('[data-view-target][aria-selected="true"]')?.focus();
    });
    this.bindExperience();
    this.bindCaptureTools();
    const stream = this.root.querySelector<HTMLElement>("#messenger-stream");
    if (stream) this.copyControls = mountCopyControls(stream);
    this.resourcePreview = mountResourcePreview(this.root, source => this.resolvePreviewSource(source), source => this.revealPanel("file-preview", {
      label: source.label, path: source.path ?? null, artifactId: source.artifactId ?? null,
      kind: source.kind, href: source.href, mediaType: source.mediaType, sizeBytes: source.sizeBytes,
    }));
    this.connectionView = mountConnections(this.root, {
      list: () => this.gateway.connections(), save: (id, value) => this.gateway.saveConnection(id, value),
      remove: (id, revision) => this.gateway.removeConnection(id, revision), operate: (id, operation, input) => this.gateway.operateConnection(id, operation, input),
      removeConfigured: async (providerId) => {
        if (!await this.commandAccepted("config.providers.remove", { provider_id: providerId })) throw new Error(t("connections.removeConfiguredFailed", { provider: providerId }));
        await this.refresh(true);
      },
      probe: value => this.gateway.probeConnection(value),
      navigate: view => this.showView(view), changed: catalog => { this.connectionCatalog = catalog; this.refreshAddressable(); this.showRoute(); void this.modelDirectory?.refresh(); },
      chatAvailable: () => !this.durableChat?.enabled(), openChatSettings: () => { this.showView("admin"); this.projectWorkspace?.openConnection(); },
      useModel: row => {
        if (this.durableChat?.enabled()) { this.announce("These model connections belong to this machine. The connected shared chat does not support selecting them yet.", true); return; }
        this.chosenModel = connectionChoice(row); this.rememberPolicy({ model: this.chosenModel, modelOperation: null, modelTargets: [] });
        this.showView("messenger"); this.showRoute(); this.root.querySelector<HTMLTextAreaElement>("#messenger-input")?.focus();
        const draft = this.root.querySelector<HTMLTextAreaElement>("#messenger-input")?.value ?? "";
        const addressed = resolveAddress(draft, this.addressable as readonly Addressable[]).status === "addressed";
        this.announce(addressed ? `${row.label} selected for unaddressed messages. The @ recipient in your current draft still takes precedence.` : `${row.label} selected. Your message will use connection revision ${row.revision}.`);
      },
    });
    // Settings › Web search: its own routes, read when the section is opened.
    const webSearch = this.root.querySelector<HTMLElement>("#websearch-settings");
    if (webSearch) mountWebSearchSettings(webSearch, {
      load: () => this.gateway.webSearch(), savePolicy: (body) => this.gateway.saveWebSearch(body),
      saveEngine: (id, body) => this.gateway.saveSearchEngine(id, body), removeEngine: (id, revision) => this.gateway.removeConnection(id, revision),
      testEngine: (id, revision) => this.gateway.operateConnection(id, "test", { expected_revision: revision }),
    }, this.root.querySelector<HTMLElement>("#settings-websearch"));
    const directory = this.root.querySelector<HTMLElement>("#model-directory");
    // Adding from the Ollama library, Hugging Face or this machine, and deleting, where the daemon has the routes.
    const sources = modelSourcesGateway(this.gateway);
    let adding: ModelSourcesView | null = null;
    const removable = (model: Parameters<typeof removalTarget>[0], members: Parameters<typeof removalTarget>[1]) => removalTarget(model, members, this.connectionCatalog?.configured_models);
    if (directory) this.modelDirectory = mountModelCatalog(directory, {
      list: () => this.gateway.modelCatalog(), add: slot => adding ? adding.open(slot) : this.connectionView?.editModel({}, slot),
      manage: (id, revision, slot) => this.connectionView?.editExistingModel(id, revision, slot),
      chatAvailable: () => !this.durableChat?.enabled(), use: (model, action) => this.useCatalogModel(model, action),
      changed: catalog => { this.modelCatalog = catalog; this.root.dataset["unifiedModels"] = "true"; this.refreshAddressable(); this.showRoute(); },
      removable: (model, members) => adding !== null && removable(model, members) !== null,
      remove: (model, members, slot) => { const target = removable(model, members); if (target) adding?.removal(slot, target); },
    });
    if (sources && this.modelDirectory) adding = mountModelSources(this.modelDirectory.downloads, {
      gateway: sources, connectService: slot => this.connectionView?.editModel({}, slot),
      changed: () => { void this.connectionView?.refresh(); void this.modelDirectory?.refresh(); },
      use: name => {
        const row = this.modelCatalog?.models.find(model => model.available_actions.some(action => action.operation === "chat" && action.selection["model"] === name));
        const action = row?.available_actions.find(each => each.operation === "chat");
        if (!row || !action) return false;
        this.useCatalogModel(row, action); return true;
      },
      removeConnection: (id, revision) => this.gateway.removeConnection(id, revision),
      removeProvider: async providerId => {
        if (!await this.commandAccepted("config.providers.remove", { provider_id: providerId })) throw new Error(t("connections.removeConfiguredFailed", { provider: providerId }));
        await this.refresh(true);
      },
      announce: (message, error) => this.announce(message, error),
      // A gated repository's sentence links here: Settings › Credentials, at the token field.
      openTokenSetting: () => {
        this.showView("admin");
        const field = this.root.querySelector<HTMLInputElement>('#model-files-setting input[name="hf-token"]');
        for (let at = field?.parentElement ?? null; at; at = at.parentElement) if (at instanceof HTMLDetailsElement) at.open = true;
        field?.scrollIntoView({ block: "nearest" });
        field?.focus({ preventScroll: true });
      },
    });
    this.modelSources = adding;
    const modelFolder = this.root.querySelector<HTMLElement>("#model-files-setting");
    if (sources && modelFolder) mountModelFolder(modelFolder, sources, () => adding?.hubTokenChanged());
    const resourceInventory = this.root.querySelector<HTMLElement>("#resource-inventory");
    if (resourceInventory) mountResourceInventory(resourceInventory, {
      resources: () => this.gateway.resources(), saveResource: input => this.gateway.saveResource(input), removeResource: (id, expectedUpdatedAt) => this.gateway.removeResource(id, expectedUpdatedAt),
    }, rows => { this.resources = rows; this.explorer?.refresh(); }, () => {
      this.showView("resources"); const devices = this.root.querySelector<HTMLElement>("#admin-devices");
      const disclosure = devices?.closest("details"); if (disclosure) disclosure.open = true;
      devices?.scrollIntoView({ block: "nearest" }); devices?.querySelector<HTMLElement>("button, input")?.focus();
    });
    this.workspaceHubs = mountWorkspaceHubs(this.root, {
      navigate: view => this.showView(view),
      addModel: candidate => this.connectionView?.editModel({ label: candidate.displayName, model: candidate.id }),
      message: candidate => {
        const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
        if (!input) return;
        if (input.value.trim() || this.attachments.length || this.durableChat?.model.source || this.pending || this.durableChat?.model.busy || this.durableChat?.model.pending) {
          this.showView("messenger"); input.focus();
          this.announce("Your current draft is kept. Finish it before starting another conversation."); return;
        }
        if (this.durableChat?.enabled()) {
          this.durableChat.model.newKind = "direct"; this.durableChat.model.newMembers = [candidate.id]; this.durableChat.newChat();
        }
        input.value = insertionFor(candidate, this.addressable) + " ";
        input.dispatchEvent(new Event("input", { bubbles: true })); this.showView("messenger"); input.focus();
      },
      group: () => {
        const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
        if (!this.durableChat?.enabled() || !input) return;
        if (input.value.trim() || this.attachments.length || this.durableChat.model.source || this.pending || this.durableChat.model.busy || this.durableChat.model.pending) {
          this.showView("messenger"); input.focus(); this.announce("Your current draft is kept. Finish it before starting a group."); return;
        }
        this.durableChat.model.newKind = "group"; this.durableChat.newChat(); this.showView("messenger");
        const participants = this.root.querySelector<HTMLDetailsElement>("#conversation-header details"); if (participants) participants.open = true;
      },
    });
    this.teamSkillsView = mountTeamSkills(this.root, {
      saveAgent: value => this.saveTeamSkill("team.agent.save", value),
      saveSkill: value => this.saveTeamSkill("library.skill.save", value),
      deleteAgent: agent => this.deleteTeamSkill("team.agent.delete", { agent_id: agent.agent_id, expected_revision: agent.revision }),
      deleteSkill: skill => this.deleteTeamSkill("library.skill.delete", { skill_id: skill.skill_id, expected_revision: skill.revision }),
      refresh: () => { void this.refresh(true); },
      // The folder an agent's allowed folders are relative to; a gateway that cannot say leaves the words as they were.
      workspaceRoot: () => this.gateway.workspaceLocation().then((found) => found.root || null, () => null),
      message: agent => {
        if (this.durableChat?.enabled()) { this.announce("These agents belong to this machine. The connected shared chat does not support their access settings yet.", true); return; }
        if (this.offerToComposer(`@${agent.agent_id} `, "The agent is selected. Write your message and send when ready.")) this.managedAgentSelection = { id: agent.agent_id, revision: agent.revision };
      },
      useSkill: skill => {
        const choice = skillChoices(this.teamSkills).find(s => s.id === skill.skill_id);
        if (choice && this.skillComposer?.add(choice)) { this.showView("messenger"); this.root.querySelector<HTMLElement>("#messenger-input")?.focus(); }
        else this.announce("The skill could not be selected. Refresh its saved version or remove another selected skill.", true);
      },
    });
    this.workspaceLayout = mountWorkspaceLayout(this.root, view => this.showView(view), () => {
      this.placeResearch(this.root.dataset["activeView"] ?? "messenger");
      if (this.workspaceLayout?.splitResearch) void this.loadResearchRun();
    });
    const graph = this.root.querySelector<HTMLDetailsElement>("#library-graph");
    if (graph) this.libraryGraph = mountLibraryGraph(graph, () => this.researchRun, () => this.showView("research"), work => this.libraryWorkspace?.openItem(work));
    const libraryRoot = this.root.querySelector<HTMLElement>("#managed-library");
    if (libraryRoot) this.libraryWorkspace = mountLibraryWorkspace(libraryRoot, () => {
      this.workspaceReturnToLibrary = true;
      this.showView("admin"); this.projectWorkspace?.openConnection();
    });
    this.durableChat = mountDurableChat(this.root, () => { this.refreshAddressable(); this.renderConversations(); this.renderMessenger(); this.showRoute(); this.connectionView?.refreshContext(); this.modelDirectory?.refreshContext(); }, window.localStorage, draft => {
      const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
      if (input?.value.trim() === draft.trim()) { input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); }
    }, work => { this.resourcePreview?.show("Shared research file", host => this.libraryWorkspace?.previewItem(work, host) ?? { destroy() {} }); });
    const workspaceRoot = this.root.querySelector<HTMLElement>("#managed-projects");
    if (workspaceRoot) this.projectWorkspace = mountProjectWorkspace(workspaceRoot,
      document.querySelector<HTMLMetaElement>('meta[name="imbra-workspace-gateway"]')?.content || "http://127.0.0.1:8733/", this.gateway.workspace,
      (gateway, policy) => {
        this.workspaceHubs?.setConnection(gateway, policy);
        this.libraryWorkspace?.setConnection(gateway, policy);
        this.libraryGraph?.setConnection(gateway);
        this.durableChat?.setConnection(gateway, policy);
        this.updateLibraryMode();
        if (gateway && this.workspaceReturnToLibrary) { this.workspaceReturnToLibrary = false; this.showView("knowledge"); }
      });
    this.updateLibraryMode();
    // Before the first render, so a reload shows the planning session it is resuming.
    this.loadPlanPosts();
    /*
     * Follow the panel when it changes which project is open.
     *
     * Both surfaces edit one record and either may switch it. Without this the banner went on naming
     * a project nobody was looking at, so a typed line and the panel on screen disagreed about which
     * plan was being changed — the same failure as the panel not following the chat, in the other
     * direction.
     */
    window.addEventListener(PROJECT_CHANGED, () => this.renderPlanBanner());
    this.bindNavigation();
    const jump = window.location?.hash;
    const restoredView = jump === "#research" ? "research" : jump === "#connections" ? "admin" : readNavigation(window.localStorage, navigationKey("view", [this.gateway.workspace])).view;
    if (restoredView && viewAvailable(restoredView)) this.showView(restoredView, false);
    const researchPanel = this.root.querySelector<HTMLElement>("#panel-research");
    if (researchPanel) this.researchRecordLoader = mountResearchRecordLoader(researchPanel, this.gateway.workspace, (text) => {
      this.offerToComposer(text, "The follow-up is in the composer; nothing has been sent.");
    }, (text) => this.announce(text), (imported) => this.renderSubmissionNotices(imported));
    this.researchRecordLoader?.setRun(false);
    if (jump === "#research" || jump === "#connections") history.replaceState(history.state, "", location.pathname + location.search);
    this.bindParameters();
    this.bindComposer();
    if (!this.root.dataset["localText"]) {
      this.bindComposerDrop();
      this.bindShellDrop();
    }
    this.bindFolderAccess();
    this.bindConversations();
    this.bindConversationHeader();
    /*
     * Scoped to the daemon this page is talking to.
     *
     * These live in the browser, keyed by the page's own origin, so one page pointed at a second
     * workspace showed the first workspace's conversations — a brand-new daemon with two events in
     * its log rendered a full transcript from somewhere else. Workspaces are this app's privacy
     * boundary; this store ignored it.
     *
     * A gateway with no workspace of its own gets the unscoped keys, which is where everything
     * already written lives, so nobody loses a transcript to this change.
     */
    // Once: the conversations written before workspaces were told apart go to the first one that opens.
    if (!this.root.dataset["localText"]) {
      adopt(window.localStorage, this.gateway.workspace);
      adoptArchive(window.localStorage, this.gateway.workspace);
    }
    this.stored = readStored(window.localStorage, storedKey(this.gateway.workspace));
    this.storedBase = structuredClone(this.stored);
    this.archive = readArchive(window.localStorage, archiveKey(this.gateway.workspace));
    this.pruneOrphanTranscripts();
    this.followOtherTabs();
    this.restoreConversationSelection();
    this.markOpenedRead();
    /*
     * And its standing choices, because this assignment goes around `openConversation`.
     *
     * Without this the app opens on a conversation while holding the *previous* session's routing —
     * in practice `null`, meaning "whatever the daemon defaults to" — so the default model setting
     * would have had no effect on the one screen everybody lands on, while reading as set in
     * Settings. That is the shape of defect this codebase keeps finding: a control that is correct
     * everywhere except where it is used.
     */
    {
      const opening = resolvePolicy(
        this.stored.conversations.find((c) => c.id === this.activeConversation) ?? this.unsavedPolicy,
        this.policyDefaults(),
      );
      this.chosenModel = encodeModelChoice(opening.model);
      this.approvalMode = opening.approval;
      this.knowledgeScope = opening.knowledge;
    }
    this.bindLanguage();
    this.bindLowBandwidth();
    this.wireWorkbenchColumn();
    this.wireAddFolder();
    this.bindClaims();
    this.bindAgentTraffic();
    if (!this.root.dataset["localText"]) this.bindAttachments();
    this.bindBlockingDecisions();
    this.bindRoutePicker();
    this.bindApprovalPicker();
    this.bindKnowledgePicker();
    this.bindExecutionEnvironment();
    this.bindTeamExecution();
    mountCompactComposer(this.root);
    // Labelled now, not after the first read: with the daemon down they were three empty boxes and two
    // dots beside Add files, the choices they hold being this window's own (2026-09-30).
    this.showRoute();
    this.bindChatDefaults();
    this.bindSecurity();
    this.bindLocalTasks();
    this.bindKnowledgeStore();
    this.mountExplorer();
    this.mountInfo();
    // What the Facts list lends the graph: its store search, facts by id, and Retire.
    this.connectInfo();
    this.mountTeamPeople();
    this.beat();
    // Started alongside the heartbeat, not instead of it: the poll remains the authority and this only
    // sharpens the edge. A stream that never connects leaves everything exactly as it was.
    this.follow();
    await this.refresh();
    if (jump === "#connections" && this.root.dataset["activeView"] === "admin") {
      this.root.querySelector<HTMLInputElement>(".gateway-port input")?.focus();
    }
  },

  /**
   * Re-read the workbench.
   *
   * `quiet` skips the busy indicator, for the heartbeat below: a spinner flickering every few seconds
   * while nobody has asked for anything reads as an application struggling, and the comment on the send
   * path already records that the header "went dead for a moment on every poll".
   */
  refresh(quiet = false): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const refresh = this.refreshWorkbench(quiet).finally(() => { this.refreshing = null; });
    this.refreshing = refresh;
    return refresh;
  },

  async refreshWorkbench(quiet = false): Promise<void> {
    if (!quiet) this.busy(true);
    try {
      this.state = await this.gateway.getWorkbench();
      this.workbenchRead = true;
      this.render();
      this.showConnection(true);
      // After the render, so a grant that fails does not take the page down with it, and after the
      // state is current, so it names the run that is actually going.
      void this.applyApprovalMode();
      this.resolveProjectDrafts();
      // People come from their own route. A gateway without it simply has none, which is the
      // ordinary state of the fixture host rather than a failure worth reporting.
      if (!quiet || Date.now() - this.catalogsReadAt > 30_000) {
      this.catalogsReadAt = Date.now();
      void this.gateway.people()
        .then(({ people }) => {
          const changed = people.length !== this.people.length;
          this.people = people;
          if (changed) this.explorer?.refresh();
        })
        .catch(() => { this.people = []; });
      void this.gateway.work()
        .then(({ tasks, projects }) => {
          const changed = tasks.length !== this.tasks.length || projects.length !== this.projects.length;
          this.tasks = tasks;
          // Kept rather than discarded: `work()` has always returned these and the index dropped
          // them, so a project could not appear in the Library at all.
          this.projects = projects;
          if (changed) this.explorer?.refresh();
        })
        .catch(() => { this.tasks = []; this.projects = []; });
      /*
       * The machines, budgets, licences and roles work needs.
       *
       * The daemon has a resource store and this index never read it, so the Library held five
       * kinds while the daemon's own index held eight -- a machine recorded as unavailable was
       * simply absent here. Failing quietly to an empty list: a workspace on an older daemon has
       * no such route, and that is not an error worth a banner.
       */
      void this.gateway.resources()
        .then(({ resources }) => {
          const changed = resources.length !== this.resources.length;
          this.resources = resources;
          if (changed) this.explorer?.refresh();
        })
        .catch(() => { this.resources = []; });
      }
      /*
       * Not announced at all. It was said only on the first load, since every later refresh is a
       * background re-read, but even once it was a notice over the screen saying what the screen showed,
       * in English whatever the language (2026-09-30). The status bar says the connection; a failure is
       * still announced below. The page's own "Loading workbench…" is taken down, and its translation
       * marker with it, so a change of language does not put it back.
       */
      if (!this.hasLoaded) {
        this.hasLoaded = true;
        const status = this.root.querySelector<HTMLElement>("#application-status");
        if (status?.dataset["i18n"] === "shell.loadingWorkbench") {
          delete status.dataset["i18n"];
          if (!status.classList.contains("error")) status.textContent = "";
        }
      }
    } catch (error) {
      // Marked before the message, because everything already on screen is now stale and the reader
      // cannot tell. The app looked entirely healthy with its daemon down — a full chat history, a
      // stored-item count, an Activity page, all cached — and failed selectively: deleting knowledge
      // and saving settings worked while sending a message did nothing at all.
      this.showConnection(false, error instanceof GatewayError && error.code === "timeout" ? "timeout" : "unreachable");
      // The surfaces that do not need the daemon still render. A conversation list and its transcripts
      // are entirely client-side — that is the whole reason the archive exists — but `render()` runs only
      // after a successful read, so opening the app with the daemon down showed an empty sidebar with no
      // empty-state text at all, under a line promising "what you see is the last thing loaded". Two
      // conversations were sitting in storage the whole time.
      try {
        this.renderConversations();
      } catch (surface) {
        console.error("conversation list could not render offline", surface);
      }
      try {
        this.renderMessenger();
      } catch (surface) {
        // Reported rather than swallowed: a silent catch here is how an empty transcript looked like an
        // empty archive. The outage message below is the more important of the two, so this must not
        // stop it, but a surface failing needs to say so somewhere a developer will see it.
        console.error("transcript could not render offline", surface);
      }
      const transport = error instanceof GatewayError && (error.code === "network_error" || error.code === "timeout");
      const status = this.root.querySelector<HTMLElement>("#application-status");
      // A background retry must not overwrite a file error or interrupt local work.
      if (!transport || !status?.textContent || status.dataset["i18n"] === "shell.loadingWorkbench") {
        if (status) delete status.dataset["i18n"];
        this.announce(errorMessage(error, "Workbench could not be loaded."), true, transport ? "workbench-connection" : undefined);
      }
      // Keep trying. Going quiet after one failure left the app permanently dead with no Retry
      // anywhere, and the only recovery was reloading the window — which a person has no reason to
      // guess at. Backs off so a daemon that is down is not hammered.
      this.scheduleReconnect();
    } finally {
      if (!quiet) this.busy(false);
    }
  },

  /**
   * Check every conversation carrying an active project for a chat-driven tool call that has resolved —
   * called on the same cadence a normal reply already arrives on (`refresh`, below and its heartbeat),
   * not a new poll. Every conversation with an attachment is checked, not only the one on screen: a
   * reply can land while somebody has switched to another conversation, and it must still apply.
   */
  resolveProjectDrafts(): void {
    const carrying = (this.stored?.conversations ?? []).filter((c) => (c.attachedProjectIds ?? []).length > 0);
    if (carrying.length === 0) return;
    const events = [...(this.state.event_page?.events ?? []), ...this.live.values()];
    const view = this.projectViewNow();
    const now = nowRFC3339();
    for (const conversation of carrying) {
      resolveOutstanding(
        this.gateway.workspace,
        conversation.id,
        view,
        this.modelCatalog,
        events,
        { principalID: this.state.session.authority.principals[0] ?? "you", now, budgetedWallSeconds: this.state.problem?.budget?.wall_seconds ?? null },
        (objective, wallSeconds) => this.submitDirectly(objective, wallSeconds, conversation.id),
      );
    }
  },

  /**
   * Check the gateway is still there, while nothing else is asking.
   *
   * "Connected to this machine." is written in the present tense, and it was a claim about the last
   * successful read — which, with the app idle, could be from any time at all. Killing the daemon and
   * waiting twenty seconds left the line saying the app was connected to something that had not existed
   * for twenty seconds, and nothing would have corrected it until somebody tried to send a message.
   *
   * Only while idle: a run has its own poll, and two racing would double the reads for nothing.
   */
  /**
   * Follow the daemon's live event stream.
   *
   * The poll stays exactly as it is and remains the authority for the document — the result, the
   * status, the knowledge view. This only sharpens the edge: a run's steps and a reply's words arrive
   * when they happen instead of in whatever chunks a 1.5-second interval carves them into.
   *
   * Additive by construction. Live events are merged with the polled page by event id, so a stream
   * that never connects, drops, or falls behind costs promptness and nothing else — which is the only
   * safe way to add a second source of the same truth.
   */
  follow(): void {
    const gateway = this.gateway as { openEventStream?: HttpGateway["openEventStream"] };
    if (typeof gateway.openEventStream !== "function") return;
    const stopper = new AbortController();
    this.stopFollowing = () => stopper.abort();
    void followEventStream({
      open: async (cursor, signal) => {
        const connection = await gateway.openEventStream!(cursor, signal);
        return { chunks: connection.chunks, close: connection.close };
      },
      /*
       * Bounded like the view it feeds, and told about a gap rather than killed by one.
       *
       * The projection kept every event of the session and copied its maps on each one, so a long
       * session got slower per event without limit; and a reconnect that had missed sequences threw,
       * which ended the stream for the rest of the session with nothing said — the poll went on, and
       * hid it. A gap now reads the workbench again at once, which is where the missed events are.
       */
      projection: new EventProjection(null, {
        retain: LIVE_EVENTS,
        onGap: () => { void this.refresh(true); },
      }),
      signal: stopper.signal,
      onEvents: (events) => {
        for (const event of events) this.live.set(event.event_id, event);
        /*
         * Bounded, a model's reasoning first and then oldest first (`trimLive`).
         *
         * This grows for as long as the window is open, and a long session on a chatty run would keep
         * every event of it in memory for a view that shows the last handful. The polled page is a
         * window too, and this is the same size of window.
         */
        trimLive(this.live);
        this.scheduleMessengerRender();
      },
    }).catch(() => {
      // A stream that cannot be followed leaves the poll doing exactly what it did before this
      // existed. Nothing to announce: the person's run is unaffected and there is nothing to act on.
    });
  },

  /**
   * Read the workbench again, while nothing else here is reading it.
   *
   * "Connected to this machine." is written in the present tense, and with the app idle it was a claim
   * about a read from any time at all. The poll a send runs (`awaitAnswer`) is the other reader, so a
   * beat is skipped while this page is sending.
   *
   * Not skipped because a run is going. It was, on the reasoning that a run has its own poll — but only
   * a run this page sent does. A run started elsewhere, or one still going after a reload, froze the
   * page on its last read: an approval answered in another tab went on reading "1 waiting" for as long
   * as the run lasted, and nothing noticed when it ended.
   */
  beat(): void {
    window.setInterval(() => {
      if (this.sending) return;
      void this.refresh(true);
    }, HEARTBEAT_MS);
  },

  /**
   * Try again, with a widening gap, until the daemon answers.
   *
   * Cancelled the moment a read succeeds. Bounded at half a minute between attempts, because a person
   * who fixes whatever was wrong should not wait minutes to find out that they did.
   */
  scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2 || 2_000, 30_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.refresh();
    }, this.reconnectDelay);
  },

  render(): void {
    const view = this.root.dataset["activeView"];
    const visible = (name: string): boolean => !this.hasLoaded || !view || view === name;
    if (visible("team") || visible("admin")) this.refreshTeamSkills();
    const session = this.state.session;
    const displayName = session.extensions["imbra.app:display_name"];
    $<HTMLElement>(this.root, "#session-name").textContent =
      typeof displayName === "string" ? displayName : session.session_id;
    $(this.root, "#principal-name").textContent = session.principal_id;
    if (visible("activity")) this.renderProgram();
    if (visible("activity")) this.renderResult();
    if (visible("knowledge")) this.renderKnowledge();
    // The explorer reads the workbench document, which this render exists because it replaced. Left
    // to mount time it would show the store as it was on first load and never move again.
    this.explorer?.refresh();
    // Rebuilt on every render, not once at wiring time: wiring runs before the first workbench read,
    // and a list filled there stays empty.
    if (visible("admin")) this.showReaders();
    if (visible("knowledge")) this.showSavings();
    if (visible("knowledge")) this.showStoredFiles();
    if (visible("admin")) this.showModalities();
    if (visible("activity")) this.renderApprovals();
    if (visible("activity")) this.renderArtifacts();
    this.refreshAddressable();
    // Cheap and guarded: the first attempt runs before any session state exists, so this is where it
    // actually finds a run id. `loadResearchRun` fetches once and returns immediately after that.
    void this.loadResearchRun();
    if (visible("research") || visible("messenger")) this.renderResearch();
    this.renderPlanBanner();
    // After the roster, because the line names a model and the models are only known once a workbench
    // read has happened. Drawn on every render so it follows a provider being configured or a model
    // being pulled, without anybody reloading.
    this.showRoute();
    this.renderConversations();
    this.renderMessenger();
    if (visible("admin")) this.renderAdmin();
  },

  /**
   * Say something in the status region.
   *
   * Routine notices clear themselves; errors do not. Nothing ever cleared this, so "Workbench loaded."
   * — true for about a second at startup — sat pinned over the conversation heading for as long as the
   * window stayed open, which reads as a stuck app rather than as news.
   *
   * Errors stay until something supersedes them, because an error is a thing the reader has to act on
   * and a message that erases itself before it is noticed is worse than none.
   */
  announce(message: string, error = false, kind?: "workbench-connection"): void {
    const status = $<HTMLElement>(this.root, "#application-status");
    delete status.dataset["i18n"];
    delete status.dataset["noticeKind"];
    if (kind) status.dataset["noticeKind"] = kind;
    const shown = error ? publicError(message) : message;
    status.textContent = shown;
    status.classList.toggle("error", error);
    this.root.querySelector("#application-diagnostics")?.remove();
    if (error && shown !== message) {
      const details = element("details"); details.id = "application-diagnostics";
      details.append(element("summary", "Diagnostic details"), element("pre", message));
      status.after(details);
    }

    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
    this.statusTimer = null;
    if (error || message === "") return;

    // Long enough to read a sentence, short enough not to become furniture. Captured so a later
    // announcement cancels this one rather than having an old timer blank a new message.
    const timer = setTimeout(() => {
      if (status.textContent === message) status.textContent = "";
      this.statusTimer = null;
    }, 4_000);
    // Node's timer object has unref; a browser's numeric handle does not. Without this the test
    // process would sit waiting on a timer nobody is watching.
    (timer as unknown as { unref?: () => void }).unref?.();
    this.statusTimer = timer;
  },

  busy(value: boolean): void {
    this.busyDepth = Math.max(0, this.busyDepth + (value ? 1 : -1));
    const holding = this.busyDepth > 0;
    // A gateway read must not suppress the accessibility tree of local navigation and settings.
    this.root.setAttribute("aria-busy", "false");
    this.root.querySelector?.("#connection-state")?.setAttribute("aria-busy", String(holding));
    this.root.querySelectorAll("button, input, textarea").forEach((control) => {
      const field = control as HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement;
      /*
       * Only what this disabled is given back.
       *
       * Ending a busy spell set `disabled = false` on every control outside the exempt areas, including
       * the ones the page had disabled on purpose — so sending a chat message, which is busy every
       * second and a half, enabled the claims pager's Previous on its first page, and pressing it
       * showed "-11–0 / 38" over an empty list. A control disabled here is marked, and only a marked
       * control is enabled again; one that was already disabled is left as its owner set it. And not
       * until the last overlapping operation ends, or the first to finish re-enables the others' controls.
       */
      if (!holding) {
        if (field.dataset["busyHeld"] === "true") {
          field.disabled = false;
          delete field.dataset["busyHeld"];
        }
        return;
      }
      // The composer stays live while the app re-reads in the background. Disabling it meant the box
      // went dead for a moment on every poll, and `requestSubmit()` — which routes through the submit
      // button — quietly did nothing when Enter landed in one of those moments.
      //
      // The folder question is exempt for the same reason and a sharper one: it is a modal asking for
      // an answer, and a poll landing while it is open would grey out every control on it — including
      // the only way to close it.
      const live = field.dataset["viewTarget"] !== undefined ||
        (control as HTMLElement).closest("#messenger-composer, #folder-access, #managed-projects, #project-workspace, .project-local-drafts, #managed-library, #team-agent-directory, #library-skills, #workspace-tools, #meeting-dock, #local-import-host, .sidebar, .workspace-command-button, .workspace-command-dialog, #panel-admin, #connection-details, #open-connection-details, #application-dismiss, .research-home, .research-record-toolbar, .research-imported-host, .workspace-offline") !== null;
      if (field.id === "low-bandwidth" || live || field.disabled) return;
      field.disabled = true;
      field.dataset["busyHeld"] = "true";
    });
  },
});
