import type { PreviewSource } from "../resource-preview-events.js";
import { dataKind } from "../data-kinds.js";
import { readModalities } from "../modalities.js";
import { readResearchRun, researchRunFromCalls } from "../research-run.js";
import { recordedContext, runReply } from "../run-reply.js";
import { toolCalls } from "../tool-call.js";
import { researchRunIDs, selectedResearchRun, unthreadedRunID } from "../research-context.js";
import type { Problem } from "@imbra/client-contracts";
import { t } from "../i18n.js";
import { mountWorkbench } from "../workbench-view.js";
import { ClientGateway } from "../gateway.js";
import { showRunTurn } from "../run-turn-view.js";
import { install } from "./core.js";
import { element } from "./support.js";

/** Each run's turn as the daemon records it: asked once per run, null while asked or when it has none. */
const turns = new Map<string, import("../run-turn.js").RunTurn | null>();

/*
 * The Research view: the workbench over a run, opening recorded runs and files, and the capture
 * tools.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    renderResearch(): void;
    loadResearchRun(): Promise<void>;
    openRun(runId: string): boolean;
    renderResearchAttention(): void;
    researchContext(): { runID: string; runs: string[]; problem: Problem | null; objective: string | null; current: boolean };
    renderResearchPicker(): void;
    resolvePreviewSource(source: PreviewSource): PreviewSource;
    openFilePreview(path: string): void;
    bindCaptureTools(): void;
  }
}

install({
  researchContext() {
    const conversation = this.stored.conversations.find(c => c.id === this.activeConversation);
    const currentRun = this.state.execution.run_id;
    const workspaceRun = unthreadedRunID(this.state, this.stored.conversations, this.activeConversation, this.startingNew);
    const runs = workspaceRun ? [workspaceRun] : researchRunIDs(conversation, currentRun, this.state.problem?.problem_id ?? "");
    const selected = this.researchSelection?.conversation === conversation?.id ? this.researchSelection?.run : undefined;
    const runID = selectedResearchRun(runs, selected);
    const current = runID !== "" && runID === currentRun;
    const known = turns.get(`${this.gateway.workspace}:${runID}`);
    const asked = [...(this.archive?.[conversation?.id ?? ""] ?? [])].reverse().find(post =>
      post.eventType === "problem.submitted" && (post.subjectId === runID || post.problemId === runID));
    return { runID, runs, current, problem: current ? this.state.problem : null,
      objective: known?.objective ?? asked?.summary ?? (current ? this.state.problem?.objective ?? null : null) };
  },

  renderResearchPicker(): void {
    const host = this.root.querySelector<HTMLElement>("#research-workbench");
    if (!host) return;
    const context = this.researchContext();
    let picker = host.querySelector<HTMLElement>(".research-context-picker");
    if (!picker) {
      picker = element("div", undefined, "research-context-picker");
      const chatLabel = element("label", t("app.chat"));
      const chat = element("select"); chat.className = "research-chat-select"; chat.setAttribute("aria-label", t("app.chat"));
      chat.addEventListener("change", () => {
        this.openConversation(chat.value || null);
        this.renderResearch(); void this.loadResearchRun();
      });
      chatLabel.append(chat);
      const questionLabel = element("label", t("journey.question"));
      const question = element("select"); question.className = "research-question-select";
      question.setAttribute("aria-label", t("journey.question"));
      question.addEventListener("change", () => {
        if (!this.activeConversation) return;
        this.researchSelection = { conversation: this.activeConversation, run: question.value };
        this.renderResearch(); void this.loadResearchRun();
      });
      questionLabel.append(question);
      const messages = element("button", t("journey.openChat"), "secondary"); messages.type = "button";
      messages.addEventListener("click", () => this.showView("messenger"));
      const retry = element("button", t("app.retry2"), "secondary"); retry.type = "button";
      retry.className += " research-retry";
      retry.addEventListener("click", () => { this.researchAskedRunID = null; void this.loadResearchRun(); });
      const status = element("span"); status.className = "research-load-status"; status.setAttribute("role", "status");
      picker.append(chatLabel, questionLabel, messages, status, retry); host.prepend(picker);
    }
    const chat = picker.querySelector<HTMLSelectElement>(".research-chat-select")!;
    const chats = this.stored.conversations;
    const workspaceRun = this.activeConversation === null && context.current;
    const chatSignature = JSON.stringify([workspaceRun, chats.map(c => [c.id, c.title])]);
    if (chat.dataset["options"] !== chatSignature) {
      chat.replaceChildren(); const empty = element("option", workspaceRun ? t("journey.workspace") : t("chat.newConversation")); empty.value = ""; chat.append(empty);
      for (const conversation of chats) { const option = element("option", conversation.title); option.value = conversation.id; chat.append(option); }
      chat.dataset["options"] = chatSignature;
    }
    chat.value = this.activeConversation ?? "";
    const question = picker.querySelector<HTMLSelectElement>(".research-question-select")!;
    const choices = context.runs.map((id, index) => {
      const turn = turns.get(`${this.gateway.workspace}:${id}`);
      const post = this.archive?.[this.activeConversation ?? ""]?.find(p => p.eventType === "problem.submitted" && (p.subjectId === id || p.problemId === id));
      const title = turn?.objective ?? post?.summary ?? (id === context.runID ? context.objective : null) ?? id;
      return [id, `${index + 1}. ${title.slice(0, 100)}${title.length > 100 ? "…" : ""}`] as const;
    });
    const questionSignature = JSON.stringify(choices);
    if (question.dataset["options"] !== questionSignature) {
      question.replaceChildren();
      if (!choices.length) { const empty = element("option", t("journey.noRun")); empty.value = ""; question.append(empty); }
      for (const [id, title] of choices) { const option = element("option", title); option.value = id; question.append(option); }
      question.dataset["options"] = questionSignature;
    }
    question.value = context.runID; question.disabled = choices.length < 2;
    const loading = this.researchLoadState?.run === context.runID ? this.researchLoadState.status : null;
    picker.querySelector<HTMLElement>(".research-load-status")!.textContent = loading === "loading" ? t("common.loading")
      : loading === "failed" ? t("journey.recordLoadFailed") : "";
    picker.querySelector<HTMLButtonElement>(".research-retry")!.hidden = loading !== "failed";
  },
  /**
   * Build the run the research workbench reads, and mount it once.
   *
   * Two sources, and the second is not a fallback for the first. The daemon may publish a whole run
   * document — decoded traces, elevation grids, the store's contents, the model's plan — and it may
   * publish nothing but the calls riding on its events, which is what a run *in progress* looks like.
   * Both produce the same type; the panels with no input say why they are empty.
   *
   * Mounted once per run rather than on every render. The workbench is an arrangement somebody built,
   * and re-mounting it on each heartbeat would take their layout, their scroll position and their
   * selection away every second and a half — which is the same class of mistake as a panel that
   * re-renders when a link is followed.
   */
  renderResearch(): void {
    const host = this.root.querySelector<HTMLElement>("#research-workbench");
    if (!host) return;

    const events = [...this.state.event_page.events, ...this.live.values()];
    const context = this.researchContext();
    const { runID, problem } = context;
    this.researchRecordLoader?.setRun(!!runID);
    const live = runID ? toolCalls(events, runID) : [];
    const runDocument = this.researchDocumentRunID === runID ? this.researchDocument : null;
    this.researchRun = runID === "" ? null :
      runDocument === null
        ? researchRunFromCalls(live, runID)
        : readResearchRun(runDocument, runID, live);
    // The turn retains the run's terminal outcome after its events leave the current page.
    const known = runID ? turns.get(`${this.gateway.workspace}:${runID}`) : undefined;
    let reply = runReply(events, runID, (id) => {
      try { return this.gateway.artifactUrl(id); } catch { return ""; }
    }, known);
    // And what it was given, from the same record, when the window no longer holds the manifest.
    const given = runDocument === null ? undefined : recordedContext(runDocument);
    if (reply && !reply.context && given) reply = { ...reply, context: given };

    // Identity, not contents: a run gains calls while it is running, and remounting on every new call
    // would make the workspace unusable during exactly the run somebody is watching.
    const key = `${this.activeConversation}:${runID}:${runDocument === null ? "live" : "document"}:${context.current}`;
    if (this.workbench !== null && key === this.mountedRunKey) {
      this.workbench.updateRun(this.researchRun, problem, reply);
      this.renderResearchPicker();
      this.renderResearchAttention();
      return;
    }
    this.mountedRunKey = key;
    this.workbench?.destroy();
    this.workbench = mountWorkbench(host, {
      ...(context.objective ? { objective: context.objective } : {}),
      openProject: () => this.showView("projects"),
      attachProject: (conversationId, projectId) => this.attachProjectToConversation(conversationId, projectId),
      resolvePreview: (source) => this.resolvePreviewSource(source),
      reply,
      judgeReply: (runId, delivered) => this.sendVerdict(runId, delivered, "research_journey"),
      artifactUrl: (id) => this.gateway.artifactUrl(id),
      /*
       * Only when this gateway can actually answer.
       *
       * The in-memory reference gateway has no case route, and a bar mounted against it would say
       * "no case is loaded" — a statement about the workspace produced by the absence of a route.
       * The bar is left off instead, which says nothing rather than something false.
       */
      ...(context.current && "getCase" in this.gateway && typeof (this.gateway as { getCase?: unknown }).getCase === "function"
        ? { caseOf: () => (this.gateway as unknown as { getCase(): Promise<unknown> }).getCase() }
        : {}),
      ...("questions" in this.gateway && typeof (this.gateway as { questions?: unknown }).questions === "function"
        ? {
            questionsOf: () => (this.gateway as unknown as { questions(): Promise<never> }).questions(),
            askQuestion: (input: { text: string; problemId: string | null }) =>
              (this.gateway as unknown as { askQuestion(i: typeof input): Promise<never> }).askQuestion(input),
            assessQuestion: (input: { questionId: string; assessment: string; supports: string[]; challenges: string[] }) =>
              (this.gateway as unknown as { assessQuestion(i: typeof input): Promise<never> }).assessQuestion(input),
          }
        : {}),
      ...("branches" in this.gateway && typeof (this.gateway as { branches?: unknown }).branches === "function"
        ? {
            branchesOf: () => (this.gateway as unknown as { branches(): Promise<never> }).branches(),
            takeBranch: (input: { label: string; parentId: string | null; problemId: string | null; changes: string[] }) =>
              (this.gateway as unknown as { takeBranch(i: typeof input): Promise<never> }).takeBranch(input),
          }
        : {}),
      ...("sources" in this.gateway && typeof (this.gateway as { sources?: unknown }).sources === "function"
        ? {
            sourcesOf: () => (this.gateway as unknown as { sources(): Promise<never> }).sources(),
            absenceOf: (what: string, where: string | null) =>
              (this.gateway as unknown as { absenceOf(w: string, e: string | null): Promise<never> }).absenceOf(what, where),
          }
        : {}),
      /*
       * The calibration this workspace has already measured about itself.
       *
       * Passed through rather than re-derived: `renderCalibration` in Settings reads the same
       * extension through the same reader, so the two cannot drift into disagreeing about whether a
       * confidence number may be quoted.
       */
      calibration: this.state.session.extensions["imbra.app:calibration"] ?? null,
      ...("checkRules" in this.gateway && typeof (this.gateway as { checkRules?: unknown }).checkRules === "function"
        ? { checkRules: (payload: unknown) => (this.gateway as unknown as { checkRules(b: unknown): Promise<never> }).checkRules(payload) }
        : {}),
      ...("checkCoupled" in this.gateway && typeof (this.gateway as { checkCoupled?: unknown }).checkCoupled === "function"
        ? { checkCoupled: (payload: unknown) => (this.gateway as unknown as { checkCoupled(b: unknown): Promise<never> }).checkCoupled(payload) }
        : {}),
      ...("comparableResults" in this.gateway && typeof (this.gateway as { comparableResults?: unknown }).comparableResults === "function"
        ? { comparableResults: (payload: unknown) =>
            (this.gateway as unknown as { comparableResults(b: unknown): Promise<never> }).comparableResults(payload) }
        : {}),
      ...("taskOutline" in this.gateway && typeof (this.gateway as { taskOutline?: unknown }).taskOutline === "function"
        ? { taskOutline: () => (this.gateway as unknown as { taskOutline(): Promise<never> }).taskOutline() }
        : {}),
      ...("rerunDerivations" in this.gateway && typeof (this.gateway as { rerunDerivations?: unknown }).rerunDerivations === "function"
        ? {
            derivationsOf: () =>
              (this.gateway as unknown as { derivations(): Promise<never> }).derivations(),
            rerunDerivations: (refs: string[]) =>
              (this.gateway as unknown as { rerunDerivations(r: string[]): Promise<never> }).rerunDerivations(refs),
          }
        : {}),
      ...("supportAt" in this.gateway && typeof (this.gateway as { supportAt?: unknown }).supportAt === "function"
        ? { supportAt: (x: number, y: number, signal?: AbortSignal) =>
            (this.gateway as unknown as { supportAt(x: number, y: number, signal?: AbortSignal): Promise<never> }).supportAt(x, y, signal) }
        : {}),
      ...("assimilate" in this.gateway && typeof (this.gateway as { assimilate?: unknown }).assimilate === "function"
        ? { assimilate: (payload: unknown) =>
            (this.gateway as unknown as { assimilate(b: unknown): Promise<never> }).assimilate(payload) }
        : {}),
      ...("spatialReproject" in this.gateway && typeof (this.gateway as { spatialReproject?: unknown }).spatialReproject === "function"
        ? { spatialReproject: (q: {
              x: number; y: number; from: string; to: string;
              shift: { dx: number; dy: number; dz: number; accuracy: number; source: string } | null;
            }) => (this.gateway as unknown as {
              spatialReproject(q: {
                x: number; y: number; from: string; to: string;
                shift: { dx: number; dy: number; dz: number; accuracy: number; source: string } | null;
              }): Promise<never>;
            }).spatialReproject(q) }
        : {}),
      ...("spatialNear" in this.gateway && typeof (this.gateway as { spatialNear?: unknown }).spatialNear === "function"
        ? {
            spatialNear: (q: { x: number; y: number; crs: string; radius: number | null; limit: number }) =>
              (this.gateway as unknown as {
                spatialNear(q: { x: number; y: number; crs: string; radius: number | null; limit: number }): Promise<never>;
              }).spatialNear(q),
            spatialInside: (s: { crs: string; ring: { x: number; y: number }[] | null; extent: number[] | null }) =>
              (this.gateway as unknown as {
                spatialInside(s: { crs: string; ring: { x: number; y: number }[] | null; extent: number[] | null }): Promise<never>;
              }).spatialInside(s),
          }
        : {}),
      ...("audioEnvelope" in this.gateway && typeof (this.gateway as { audioEnvelope?: unknown }).audioEnvelope === "function"
        ? {
            audioEnvelope: (p: string, o: { buckets: number }) =>
              (this.gateway as unknown as { audioEnvelope(p: string, o: { buckets: number }): Promise<never> }).audioEnvelope(p, o),
            audioSpectrum: (p: string, o: { from: number; to: number }) =>
              (this.gateway as unknown as { audioSpectrum(p: string, o: { from: number; to: number }): Promise<never> }).audioSpectrum(p, o),
          }
        : {}),
      ...("fitModel" in this.gateway && typeof (this.gateway as { fitModel?: unknown }).fitModel === "function"
        ? { fitModel: (payload: unknown) => (this.gateway as unknown as { fitModel(b: unknown): Promise<never> }).fitModel(payload) }
        : {}),
      ...("believe" in this.gateway && typeof (this.gateway as { believe?: unknown }).believe === "function"
        ? { believe: (payload: unknown) => (this.gateway as unknown as { believe(b: unknown): Promise<never> }).believe(payload) }
        : {}),
      ...("capabilityQualifications" in this.gateway
        && typeof (this.gateway as { capabilityQualifications?: unknown }).capabilityQualifications === "function"
        ? {
            qualificationsOf: () =>
              (this.gateway as unknown as { capabilityQualifications(): Promise<never> }).capabilityQualifications(),
          }
        : {}),
      ...("supportOver" in this.gateway && typeof (this.gateway as { supportOver?: unknown }).supportOver === "function"
        ? {
            supportOver: (grid: { west: number; south: number; east: number; north: number; width: number; height: number }, signal?: AbortSignal) =>
              (this.gateway as unknown as { supportOver(g: typeof grid, signal?: AbortSignal): Promise<never> }).supportOver(grid, signal),
          }
        : {}),
      ...("smartGisAnalyze" in this.gateway && typeof (this.gateway as { smartGisAnalyze?: unknown }).smartGisAnalyze === "function"
        ? {
            smartGisAnalyze: (input: import("../smartgis.js").SmartGisAnalysisInput) =>
              (this.gateway as unknown as {
                smartGisAnalyze(value: import("../smartgis.js").SmartGisAnalysisInput): Promise<import("../smartgis.js").SmartGisAnalysisReceipt>;
              }).smartGisAnalyze(input),
        }
        : {}),
      ...("smartGisStatus" in this.gateway && typeof (this.gateway as { smartGisStatus?: unknown }).smartGisStatus === "function"
        ? {
            smartGisStatus: () =>
              (this.gateway as unknown as {
                smartGisStatus(): Promise<import("../smartgis.js").SmartGisStatus>;
              }).smartGisStatus(),
          }
        : {}),
      ...("smartGisCheckConnection" in this.gateway
        && typeof (this.gateway as { smartGisCheckConnection?: unknown }).smartGisCheckConnection === "function"
        ? {
            smartGisCheckConnection: () =>
              (this.gateway as unknown as {
                smartGisCheckConnection(): Promise<import("../smartgis.js").SmartGisAcceptedConnection>;
              }).smartGisCheckConnection(),
        }
        : {}),
      ...("smartGisRequestEmailCode" in this.gateway
        && typeof (this.gateway as { smartGisRequestEmailCode?: unknown }).smartGisRequestEmailCode === "function"
        ? {
            smartGisRequestEmailCode: (email: string) =>
              (this.gateway as unknown as {
                smartGisRequestEmailCode(value: string): Promise<import("../smartgis.js").SmartGisVerificationRequestReceipt>;
              }).smartGisRequestEmailCode(email),
          }
        : {}),
      ...("smartGisCompleteEmailLogin" in this.gateway
        && typeof (this.gateway as { smartGisCompleteEmailLogin?: unknown }).smartGisCompleteEmailLogin === "function"
        ? {
            smartGisCompleteEmailLogin: (email: string, code: string) =>
              (this.gateway as unknown as {
                smartGisCompleteEmailLogin(email: string, code: string): Promise<import("../smartgis.js").SmartGisAcceptedConnection>;
              }).smartGisCompleteEmailLogin(email, code),
          }
        : {}),
      run: this.researchRun,
      problem,
      program: context.current ? this.state.program : null,
      principals: this.state.session.authority.principals,
      /*
       * Everyone and everything `@` can reach, as the project panel's team.
       *
       * The same roster the composer offers, which is the point: a team list assembled from somewhere
       * else would name agents and models the reader cannot actually give work to. `source` already
       * says whether choosing one spends money, and that is the fact the panel is built around.
       */
      addressable: this.addressable.map((candidate) => ({
        name: candidate.displayName,
        kind: candidate.kind === "agent" ? "agent" : "model",
        where: candidate.source === "remote" ? "remote" : "local",
        detail: candidate.detail,
      })),
      workspace: this.gateway.workspace,
      // What this machine measured about what it can read. The project panel checks a project's
      // declared inputs against it, which is the one thing it can say before any compute is spent.
      modalities: readModalities(this.state.session.extensions["imbra.app:modalities"]),
      /*
       * Read fresh on every call rather than passed as a snapshot.
       *
       * The panel correlates its own submissions and drafts by matching a marker in the objective an
       * event carries, and the events it needs arrive minutes after it mounted. A snapshot taken at
       * mount would find nothing, forever.
       */
      eventsNow: () => [...this.state.event_page.events, ...this.live.values()],
      acceptanceKeys: Object.keys(problem?.acceptance ?? {}),
      /**
       * Submitting a project's specification.
       *
       * The same `problem.submit` the composer uses — a post is an utterance and the platform decides
       * what Problem it becomes, and a panel that built one itself would be a second opinion about
       * that with no way to reconcile the two. Reports what happened rather than assuming it worked:
       * a submission the panel recorded and the daemon refused is the worst of the possible states.
       */
      submit: (objective, wallSeconds) => this.submitDirectly(objective, wallSeconds),
      /*
       * A request the panel composes goes where a person's own words go.
       *
       * The client owns transport of what somebody wants done; it does not own the budget, and no
       * pinned contract carries a command to change one. So "ask to raise this" fills the composer
       * and leaves the sending — and the deciding — to the person, which is the only version of this
       * that does not have a client authorising itself.
       */
      request: (text) => this.offerToComposer(text, "The request is in the composer. Send it when you are ready."),
      announce: (message) => this.announce(message),
    });
    this.renderResearchPicker();
    this.renderResearchAttention();
  },

  /**
   * Ask the daemon for the run's decoded data, once.
   *
   * Not on the heartbeat: this is seismic traces and elevation grids, and the workbench document is
   * re-read every few seconds. A daemon that does not serve it leaves the workbench on the live calls,
   * which is a smaller workspace rather than a broken one — so the failure is recorded and not
   * announced.
   */
  async loadResearchRun(): Promise<void> {
    const { runID } = this.researchContext();
    /*
     * Nothing to ask about yet is not the same as having asked.
     *
     * The flag was set before this check, which was harmless while the only caller was a tab somebody
     * pressed after the session had loaded. The workbench is on screen from the first paint now, so
     * the first call arrives before any state does — and it burned the flag, leaving every panel
     * saying "no calls" for a run that was sitting there.
     */
    if (runID === "" || runID === "run-none") return;
    if (this.researchAskedRunID === runID) return;
    this.researchAskedRunID = runID;
    const revision = this.researchLoadRevision = (this.researchLoadRevision ?? 0) + 1;
    this.researchLoadState = { run: runID, status: "loading" };
    this.renderResearchPicker();
    // Who answered and what, from the daemon's record of the turn; never rejects, and a gateway that
    // cannot say has simply said nothing.
    const turnKey = `${this.gateway.workspace}:${runID}`;
    const turned = turns.get(turnKey)?.outcome ? Promise.resolve() : Promise.resolve().then(() => this.gateway.runTurn(runID)).then(
      (turn) => { if (this.researchLoadRevision === revision) turns.set(turnKey, turn); },
      // Not kept: a daemon that could not answer now may on the next visit.
      () => { if (this.researchLoadRevision === revision) turns.delete(turnKey); },
    );
    try {
      const [document] = await Promise.all([this.gateway.getResearchRun(runID), turned]);
      if (this.researchContext().runID !== runID || this.researchLoadRevision !== revision) return;
      this.researchLoadState = { run: runID, status: "loaded" };
      this.researchDocument = document;
      this.researchDocumentRunID = runID;
      this.mountedRunKey = "";
      this.renderResearch();
    } catch {
      // Left on the live calls. Nothing to tell the reader: the panels that need the document already
      // say what they are missing, and a toast about a capability the daemon may simply not have is
      // noise on every start. What the turn says is still worth drawing.
      await turned;
      if (this.researchContext().runID !== runID || this.researchLoadRevision !== revision) return;
      this.researchLoadState = { run: runID, status: "failed" };
      this.mountedRunKey = ""; this.renderResearch();
    }
  },

  /**
   * The chat a run belongs to, opened; or, when this window keeps no chat holding it, the run's turn
   * as the daemon kept it, read-only. False only where the gateway cannot fetch a turn, and a turn
   * that cannot be had is said the way a missing chat always was.
   */
  openRun(runId: string): boolean {
    const owner = this.stored.conversations.find((c) => (c.problemIds ?? []).includes(runId));
    if (!owner) {
      if (this.gateway.runTurn === ClientGateway.prototype.runTurn) return false;
      void this.gateway.runTurn(runId).then(
        (turn) => { showRunTurn(this.root, turn); },
        () => this.announce(t("info.noChat"), true),
      );
      return true;
    }
    this.openConversation(owner.id);
    this.showView("messenger");
    return true;
  },

  renderResearchAttention(): void {
    const host = this.root.querySelector<HTMLElement>("#research-workbench");
    if (!host) return;
    const runId = this.researchContext().runID;
    const waiting = this.state.approvals.filter(a => a.command_id === runId && Date.parse(a.expires_at) > Date.now());
    const previous = host.querySelector<HTMLElement>(".research-approval-attention");
    if (!waiting.length) { previous?.remove(); return; }
    if (previous) return;
    const banner = element("div", undefined, "research-approval-attention");
    banner.setAttribute("role", "status");
    banner.append(element("span", t("chat.waitingForYourDecision")));
    const review = element("button", t("journey.review"), "secondary");
    review.type = "button";
    review.addEventListener("click", () => {
      const owner = this.stored.conversations.find(c => (c.problemIds ?? []).includes(runId));
      if (owner) this.openConversation(owner.id);
      this.showView("messenger");
      const target = this.root.querySelector<HTMLElement>(".space-blocking");
      target?.scrollIntoView({ block: "center" });
      target?.querySelector<HTMLButtonElement>("button")?.focus();
    });
    banner.append(review);
    host.prepend(banner);
  },

  /**
   * A bare source — a path, a kind guessed from its extension — given the fetchers that turn it into
   * something `mountDataView` can actually show: a bounded preview read and, for a well log, its depth
   * tracks. Shared by the floating popover (`resource-preview.ts`) and the docked `file-preview` panel
   * (`panel-file-preview.ts`, via `sharedParams.filePreview` in `workbench-view.ts`) so a file previews
   * the same way wherever it is opened from.
   */
  resolvePreviewSource(source: PreviewSource): PreviewSource {
    return this.withPassages({
      ...source,
      ...(!source.preview && (source.artifactId || source.path)
        ? { preview: (band?: number) => this.gateway.resourcePreview(source.artifactId ? { artifactId: source.artifactId } : source.path!, band) }
        : {}),
      ...(source.path ? { wellLog: (path: string) => this.gateway.wellLogTracks(path) as Promise<import("../data-view.js").LogTracks> } : {}),
    });
  },

  /**
   * Open a path as a docked, resizable panel — the sidebar disclosure's browsing entry point, as
   * distinct from the floating popover a click on an attachment chip still opens for a quick look (see
   * `renderMessenger`). Same source shape either way; only where it lands differs.
   */
  openFilePreview(path: string): void {
    if (path === "") return;
    this.revealPanel("file-preview", {
      path,
      label: path.split("/").pop() ?? path,
      kind: dataKind(null, null, path),
      href: /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(path) ? this.gateway.previewUrl(path) : null,
      mediaType: null,
      sizeBytes: null,
    });
  },

  bindCaptureTools(): void {
    const header = this.root.querySelector<HTMLElement>("#composer-utilities") ?? this.root.querySelector<HTMLElement>(".app-header");
    if (!header) return;
    const tools = document.createElement("div"); tools.id = "workspace-tools"; tools.className = "workspace-tools";
    const make = (label: string, action: () => void): HTMLButtonElement => {
      const button = document.createElement("button"); button.type = "button"; button.className = "secondary"; button.textContent = label;
      button.addEventListener("click", action); return button;
    };
    const picker = document.createElement("input"); picker.type = "file"; picker.multiple = true; picker.hidden = true;
    picker.addEventListener("change", () => {
      this.showView("messenger");
      this.queueBrowserDrop({ files: Array.from(picker.files ?? []) }, "attach"); picker.value = "";
    });
    const attach = make(t("app.addFiles"), () => picker.click()); attach.id = "chat-attach-files";
    attach.setAttribute("aria-label", t("app.addFilesToChat"));
    tools.append(attach, picker); header.append(tools);
    this.bindWorkingFolder(tools);
    const connect = this.root.querySelector<HTMLButtonElement>("#library-connect");
    connect?.addEventListener("click", () => {
      this.workspaceReturnToLibrary = true; this.showView("admin"); this.projectWorkspace?.openConnection();
    });
    const library = this.root.querySelector<HTMLElement>("#panel-knowledge");
    library?.addEventListener("dragover", event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); });
    library?.addEventListener("drop", event => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("#folder-drop, #library-drop") || !event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault(); this.queueBrowserDrop(event.dataTransfer, "index");
    });
    this.root.querySelector<HTMLElement>("#messenger-stream")?.addEventListener("click", event => {
      const question = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-context-question]")?.dataset["contextQuestion"];
      const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
      if (!question || !input) return;
      input.focus();
      if (input.value.trim()) { this.announce("Your current draft is kept. Send or clear it before preparing a context check."); return; }
      input.value = question; input.dispatchEvent(new Event("input", { bubbles: true }));
      this.announce("Context check prepared. Review it, then send when ready.");
    });
  },
});
