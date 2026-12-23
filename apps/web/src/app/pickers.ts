import { readExecutionCatalog } from "../execution-environment.js";
import { canChatWith, connectionChoice, readConnectionChoice, modelBadges } from "../connections.js";
import { standingTool } from "../interaction-model.js";
import {
  asideFor,
  blocked,
  changeable,
  eligible,
  labelFor,
  LOCAL_ONLY,
  readDefaultBinding,
  routeLine,
  routeLabel,
  type Candidate as RouteCandidate,
} from "../routing-line.js";
import { resolveAddress, type Addressable } from "../addressing.js";
import { upsert } from "../conversation-store.js";
import { comparisonCandidates, validateModelTargets } from "../model-comparison.js";
import { mountComparisonPicker } from "../model-comparison-view.js";
import {
  actionSelection,
  catalogRows,
  selectionKey,
  type CatalogModel,
  type CatalogAction,
  type ModelSelection,
} from "../model-catalog.js";
import { t } from "../i18n.js";
import {
  ALWAYS_ASKS,
  approvalLabel,
  behaviourFor,
  decodeApprovalMode,
  decodeKnowledgeScope,
  decodeModelChoice,
  knowledgeDetail,
  knowledgeLabel,
  resolvePolicy,
  standPayloadFor,
  type ApprovalMode,
  type KnowledgeScope,
} from "../chat-policy.js";
import { install, type WorkbenchApp } from "./core.js";
import { readArray, nowRFC3339, identifier } from "./support.js";

/*
 * The choices under the composer: which model answers, how much the chat asks before acting,
 * and the decisions a run is blocked on.
 */

/**
 * Line an open list up with the button that opened it.
 *
 * The list floats above the composer (decisions.css) rather than growing it, so the button stays where
 * it was pressed. Starting at the button's own left edge is what makes the list read as that button's;
 * it is pulled back left only as far as it takes to stay inside the composer. Where there is no layout
 * to measure, the stylesheet's position stands.
 */
function alignWithButton(list: HTMLElement, button: HTMLElement): void {
  const host = list.parentElement;
  if (!host || typeof host.getBoundingClientRect !== "function" || typeof button.getBoundingClientRect !== "function") return;
  const box = host.getBoundingClientRect();
  const edge = host.clientLeft || 0;
  const room = box.width - edge * 2;
  const width = list.getBoundingClientRect().width;
  const left = Math.max(0, Math.min(button.getBoundingClientRect().left - box.left - edge, room - width));
  list.style.left = `${Math.round(left)}px`;
}

/**
 * Close an open list on Escape or on a press anywhere else, and put focus back on its button.
 *
 * Escape is heard on the document as well as in the list: a list opened with the mouse leaves focus
 * wherever the pointer put it, and a popup that only closes when it has focus is one that stays open.
 */
function dismissible(list: HTMLElement, button: HTMLElement, close: () => void, inside: string): void {
  document.addEventListener("click", (event) => {
    if (list.hidden) return;
    if (!(event.target as HTMLElement | null)?.closest?.(inside)) close();
  });
  document.addEventListener("keydown", (event) => {
    if (list.hidden || (event as KeyboardEvent).key !== "Escape") return;
    event.preventDefault();
    close();
    button.focus();
  });
}

// Keep the current run separate from the setting inherited by future messages.
// A refresh after changing a default must not relabel an unchanged live run.
function activeExecution(app: WorkbenchApp) {
  const execution = app.state?.session?.extensions?.["imbra.app:execution_environment"];
  return execution && typeof execution === "object" && !Array.isArray(execution) &&
    typeof execution["run_id"] === "string" && app.approvalRunHere() === execution["run_id"] ? execution : null;
}

function visibleApproval(mode: ApprovalMode): "manual" | "auto" {
  return mode === "bypass" ? "auto" : mode;
}

declare module "./core.js" {
  interface WorkbenchApp {
    bindBlockingDecisions(): void;
    selectedModelTargets(): readonly ModelSelection[];
    bindRoutePicker(): void;
    grantOutlivesChoice(mode: ApprovalMode): string;
    rememberPolicy(change: { model?: string; approvalMode?: ApprovalMode; knowledge?: KnowledgeScope; executionProfile?: string | null; workingFolder?: string | null; modelOperation?: "image_generation" | null; modelTargets?: readonly ModelSelection[] }): void;
    useCatalogModel(model: CatalogModel, action: CatalogAction): void;
    routeCandidates(): RouteCandidate[];
    bindApprovalPicker(): void;
    showApprovalMode(): void;
    executionApprovalDescription(mode: ApprovalMode): string;
    bindKnowledgePicker(): void;
    showKnowledgeScope(): void;
    showRoute(): void;
    applyApprovalMode(): Promise<void>;
    currentApprovalMode(): "manual" | "auto";
    changeApprovalMode(mode: ApprovalMode, inherit?: boolean): Promise<boolean>;
    policyDefaults(): { model: ReturnType<typeof decodeModelChoice>; approval: ApprovalMode };
  }
}

install({
  /**
   * Taking an attachment back off the message.
   *
   * Delegated from the row rather than bound per chip, because the row is redrawn whole on every change
   * and a listener attached to a chip dies with it.
   *
   * The passages stay in the store. Removing the chip says "this is not what I am asking about", not
   * "forget you read that" — the file was added to the workspace's knowledge, and unreading it on a
   * change of mind about one message would be a much larger and less recoverable act. Knowledge is where
   * a stored item is retired.
   */
  /**
   * Answering a decision from the conversation.
   *
   * Delegated from the stream, because the block is redrawn on every refresh and a listener bound to a
   * card dies with it. It goes through the same path the Activity panel uses — one way to decide, so
   * the two surfaces cannot drift into disagreeing about what a decision means.
   */
  bindBlockingDecisions(): void {
    const stream = this.root.querySelector<HTMLElement>("#messenger-stream");
    stream?.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      const modelStop = target?.closest<HTMLElement>("[data-stop-model-run]");
      if (modelStop?.dataset["stopModelRun"]) {
        modelStop.setAttribute("disabled", "true");
        void this.adminCommand("run.stop", { run_id: modelStop.dataset["stopModelRun"] }); return;
      }
      // The standing grant, offered here as well as in Activity: the same decision should not depend
      // on which screen somebody happens to be reading it from.
      const stand = target?.closest<HTMLElement>("[data-stand]");
      if (stand) {
        const held = this.state.approvals.find((a) => a.approval_id === stand.dataset["approvalId"]);
        const tool = stand.dataset["stand"];
        // Same silence, same fix: the standing grant is a decision like any other and a card offering
        // one can outlive it too.
        if (!held || !tool) {
          this.announce(
            "That decision is no longer waiting — it was answered elsewhere, or its run has ended.",
            true,
          );
          void this.refresh();
          return;
        }
        void this.standApproval(held, tool);
        return;
      }
      const button = target?.closest<HTMLElement>("[data-decide]");
      const id = button?.dataset["approvalId"];
      const decision = button?.dataset["decide"];
      if (!id || (decision !== "approved" && decision !== "denied" && decision !== "narrowed")) return;
      const approval = this.state.approvals.find((a) => a.approval_id === id);
      /*
       * A card can outlive the decision it belongs to, and pressing it must not be silent.
       *
       * The transcript keeps what it was told, so a decision answered elsewhere -- in Activity, or by
       * the run ending -- leaves its card on screen here. This returned without a word, so the button
       * looked live, did nothing, and said nothing about why. Watched: a Deny that had no effect,
       * followed by an identical Deny seconds later that worked, with no way to tell the two apart
       * from the outside.
       *
       * "I pressed it and nothing happened" is the report that comes back from this, and it is the
       * hardest kind to act on.
       */
      if (!approval) {
        this.announce(
          "That decision is no longer waiting — it was answered elsewhere, or its run has ended.",
          true,
        );
        void this.refresh();
        return;
      }
      void this.decideApproval(approval, decision);
    });
  },

  /**
   * The line under the composer saying who will answer, and the picker behind it.
   *
   * Choosing who answers was the least visible decision in the application: a message went wherever the
   * runtime sent it, and the only lever was knowing that `@name` meant something — which for a long
   * while it did not, because the address was parsed off the message and thrown away.
   */
  selectedModelTargets(): readonly ModelSelection[] {
    const policy = this.stored?.conversations.find(c => c.id === this.activeConversation) ?? this.unsavedPolicy;
    return Array.isArray(policy?.modelTargets) ? policy.modelTargets : [];
  },

  bindRoutePicker(): void {
    const button = this.root.querySelector<HTMLButtonElement>("#route-pick");
    const list = this.root.querySelector<HTMLElement>("#route-options");
    if (!button || !list) return;

    const close = (): void => {
      list.hidden = true;
      button.setAttribute("aria-expanded", "false");
    };

    const host = this.root.querySelector<HTMLElement>("#messenger-composer");
    if (host) this.comparisonPicker = mountComparisonPicker(host, {
      catalog: () => this.modelCatalog, selected: () => this.selectedModelTargets(),
      apply: targets => { this.rememberPolicy({ modelTargets: targets, modelOperation: null }); this.showRoute(); this.announce(`${targets.length} models selected. They will answer independently, one after another.`); },
      close: () => button.focus(),
    });
    button.addEventListener("click", () => {
      if (!list.hidden) return close();
      list.replaceChildren();
      if (this.modelCatalog) {
        const compare = document.createElement("li"); compare.className = "route-option"; compare.setAttribute("role", "option"); compare.tabIndex = 0; compare.dataset["model"] = "__compare__";
        compare.textContent = t("app.askMultipleModels"); compare.setAttribute("aria-selected", String(this.selectedModelTargets().length > 0)); list.append(compare);
      }
      for (const model of eligible(this.routeCandidates())) {
        const option = document.createElement("li");
        option.className = "route-option";
        option.setAttribute("role", "option");
        option.tabIndex = 0;
        option.dataset["model"] = model.name;
        option.setAttribute("aria-selected", String(this.selectedModelTargets().length === 0 && this.chosenModel === model.name));
        const name = document.createElement("span");
        name.className = "route-option-name";
        // The two entries that are not models need words. `local-only` rendered as its own slug, which
        // reads as a bug rather than as an option.
        name.textContent = model.label ?? labelFor(model.name);
        const aside = document.createElement("span");
        aside.className = "muted";
        aside.textContent = asideFor(model);
        option.append(name, aside);
        list.append(option);
      }
      list.hidden = false;
      button.setAttribute("aria-expanded", "true");
      alignWithButton(list, button);
      // The current choice takes focus, so arrows move from where the reader already is.
      (list.querySelector<HTMLElement>('[aria-selected="true"]') ?? list.querySelector<HTMLElement>(".route-option"))?.focus();
    });

    const choose = (target: HTMLElement | null): void => {
      const picked = target?.closest<HTMLElement>("[data-model]")?.dataset["model"];
      if (!picked) return;
      if (picked === "__compare__") { close(); this.comparisonPicker?.open(); return; }
      this.chosenModel = picked;
      // Onto the conversation, not just this session. A choice that is forgotten on reload is one the
      // reader has to make again every time, which is indistinguishable from it not having worked.
      this.rememberPolicy({ model: picked, modelOperation: null, modelTargets: [] });
      close();
      this.showRoute();
      this.announce(
        picked === "cheap"
          ? "This message will run on the cheapest model that can do it."
          : picked === "fast"
            ? "This message will run on whichever model has been quickest here."
            : `This message will run on ${picked}.`,
      );
      this.root.querySelector<HTMLTextAreaElement>("#messenger-input")?.focus();
    };
    list.addEventListener("click", (event) => choose(event.target as HTMLElement));
    list.addEventListener("keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      const options = [...list.querySelectorAll<HTMLElement>(".route-option")];
      const at = options.indexOf(document.activeElement as HTMLElement);
      if (key === "Enter" || key === " ") {
        event.preventDefault();
        choose(document.activeElement as HTMLElement);
      } else if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        const step = key === "ArrowDown" ? 1 : -1;
        options[(at + step + options.length) % options.length]?.focus();
      }
    });
    // Escape returns focus to the control that opened it: a popup that strands focus somewhere
    // invisible is worse than one that will not open.
    dismissible(list, button, close, "#route-options, #route-pick");
  },

  /**
   * What a stricter choice cannot undo on the run already going, said with the choice.
   *
   * A standing grant lasts until its run ends, and the platform has no command that takes one back. So
   * switching a conversation to "Approve each step" while its run held a write grant announced "Every
   * consequential step asks first", and writes went on without asking for the rest of that run.
   */
  grantOutlivesChoice(mode: ApprovalMode): string {
    if (behaviourFor(mode).standAtStart) return "";
    const execution = this.state?.execution;
    const runID = execution?.run_id ?? "";
    const running = execution?.status === "running" || execution?.status === "pending";
    if (!running || runID === "" || this.activeConversation === null) return "";
    if (this.conversationThatSent(runID)?.id !== this.activeConversation) return "";
    const events = [...(this.state?.event_page?.events ?? []), ...(this.live?.values() ?? [])];
    const granted = this.stood?.has(runID) === true ||
      events.some((event) => event.event_type === "approval.standing" && event.subject_id === runID);
    if (!granted) return "";
    return " The run already going keeps the write permission it was given until it ends — a standing " +
      "grant cannot be taken back — so this applies from the next question.";
  },

  /**
   * Write a standing choice onto the open conversation.
   *
   * Silent when nothing is open: a choice made before the first message belongs to the conversation
   * that message will create, and `noteSent` carries the live values onto it. Throwing here instead
   * would make the picker fail on the one screen where somebody is most likely to use it.
   */
  rememberPolicy(change: { model?: string; approvalMode?: ApprovalMode; knowledge?: KnowledgeScope; executionProfile?: string | null; workingFolder?: string | null; modelOperation?: "image_generation" | null; modelTargets?: readonly ModelSelection[] }): void {
    const open = this.stored.conversations.find((c) => c.id === this.activeConversation);
    if (!open) {
      this.unsavedPolicy = { ...this.unsavedPolicy, ...change };
      return;
    }
    this.stored = upsert(this.stored, { ...open, ...change });
    this.policySaveFailed = this.persistConversations() === false;
  },

  /** The models worth offering: whatever is installed or configured, plus letting the runtime decide. */
  useCatalogModel(model: CatalogModel, action: CatalogAction): void {
    if (action.operation === "embedding") { this.showView("knowledge"); this.root.querySelector<HTMLElement>("#connection-vector")?.scrollIntoView({ block: "start" }); this.announce("Choose this embedding model in a vector store query."); return; }
    if (this.durableChat?.enabled()) { this.announce("This model is available in local chat. Shared chat uses its own model directory.", true); return; }
    this.chosenModel = selectionKey(actionSelection(action)); this.rememberPolicy({ model: this.chosenModel, modelOperation: action.operation === "image_generation" ? "image_generation" : null, modelTargets: [] });
    this.showView("messenger"); this.showRoute(); const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input"); input?.focus();
    const addressed = resolveAddress(input?.value ?? "", this.addressable as readonly Addressable[]).status === "addressed";
    this.announce(addressed ? `${model.label} selected for unaddressed messages. Change the @ recipient in your draft to use this selection.` : action.operation === "image_generation" ? `${model.label} selected. Describe the image you want, then send.` : `${model.label} selected. Your draft is kept.`);
  },

  routeCandidates(): RouteCandidate[] {
    if (this.modelCatalog) {
      // One entry a model, as Resources and the comparison list draw it: see `comparisonCandidates`.
      const models = new Map(catalogRows(this.modelCatalog.models).map(row => row.model).flatMap(model => model.available_actions.filter(action => action.operation === "chat").map(action => {
        const name = selectionKey(actionSelection(action));
        // Show capabilities and current availability without the full history of provider checks.
        const capabilities = [
          ...(model.capabilities.output_modalities.includes("text") ? ["completion"] : []),
          ...(model.capabilities.input_modalities.includes("image") ? ["vision"] : []),
          ...(model.capabilities.tools === true ? ["tools"] : []),
        ];
        return [name, { name, label: model.label, capabilities, canAnswer: true, where: model.local === true ? "local" as const : "remote" as const,
          ...(model.readiness.state === "unavailable" ? { detail: t("connections.unavailable") } : {}) }] as const;
      })));
      return [{ name: "cheap", capabilities: [], where: "chosen-for-you" }, { name: "fast", capabilities: [], where: "chosen-for-you" },
        ...([...models.values()].some(model => model.where === "local") ? [{ name: LOCAL_ONLY, capabilities: [], where: "chosen-for-you" as const }] : []), ...models.values()];
    }
    const ext = this.state?.session?.extensions ?? {};
    const local = readArray(ext["imbra.app:local_models"]).flatMap((raw): RouteCandidate[] => {
      const m = raw as Record<string, unknown>;
      if (typeof m["name"] !== "string") return [];
      const capabilities = Array.isArray(m["capabilities"]) ? (m["capabilities"] as unknown[]).map(String) : [];
      // What a run here observed, which is a different claim from what the runtime advertises above.
      // Absent from an older daemon, which had no way to notice, so absence means "not seen" rather
      // than "does not happen".
      const narrates = typeof m["narrates_calls"] === "object" && m["narrates_calls"] !== null;
      return [{ name: m["name"], capabilities, where: "local", ...(narrates ? { narratesCalls: true } : {}) }];
    });
    const remote = readArray(ext["imbra.app:credentials"]).flatMap((raw): RouteCandidate[] => {
      const c = raw as Record<string, unknown>;
      if (typeof c["provider"] !== "string" || c["local"] === true || c["configured"] !== true) return [];
      const name = typeof c["default_model"] === "string" ? c["default_model"] : c["provider"];
      return [{ name, capabilities: [], where: "remote", detail: "on another server" }];
    });
    return [
      { name: "cheap", capabilities: [], where: "chosen-for-you" },
      // The other axis. Offered beside cheap rather than instead of it, because "what does this cost"
      // and "how long will I wait" are different questions and the answer is often a different model.
      { name: "fast", capabilities: [], where: "chosen-for-you", detail: "timed on this machine" },
      /*
       * Offered only when there is something local to honour it with.
       *
       * A machine with no local models would show a promise the runtime would then refuse, and a
       * constraint that fails at send time is worse than one that was never offered.
       */
      ...(local.length > 0
        ? [{ name: LOCAL_ONLY, capabilities: [], where: "chosen-for-you" } as RouteCandidate]
        : []),
      ...local,
      ...remote,
      ...(this.connectionCatalog?.connections.filter(canChatWith).map(row => ({ name: connectionChoice(row), label: row.label,
        capabilities: modelBadges(row), canAnswer: true, where: row.local ? "local" as const : "remote" as const, detail: `Saved connection · revision ${row.revision}` })) ?? []),
    ];
  },

  currentApprovalMode(): "manual" | "auto" {
    const active = activeExecution(this)?.["approval"];
    return active === "manual" || active === "auto" ? active : visibleApproval(this.approvalMode);
  },

  bindApprovalPicker(): void {
    const button = this.root.querySelector<HTMLButtonElement>("#approval-pick");
    const list = this.root.querySelector<HTMLElement>("#approval-options");
    if (!button || !list) return;

    const close = (): void => {
      list.hidden = true;
      button.setAttribute("aria-expanded", "false");
    };

    let openedFor: string | null = null;
    button.addEventListener("click", () => {
      if (!list.hidden) return close();
      openedFor = this.activeConversation;
      list.replaceChildren();
      const current = this.currentApprovalMode();
      const optionFor = (mode: "manual" | "auto", inherit = false): void => {
        const option = document.createElement("li");
        option.className = "route-option";
        option.setAttribute("role", "option");
        option.tabIndex = 0;
        option.dataset["mode"] = inherit ? "default" : mode;
        option.setAttribute("aria-selected", String(!inherit && current === mode));
        const name = document.createElement("span");
        name.className = "route-option-name";
        name.textContent = inherit ? t("actions.default", { name: approvalLabel(mode) }) : approvalLabel(mode);
        option.append(name);
        if (!inherit) {
          const aside = document.createElement("span");
          aside.className = "muted";
          aside.textContent = this.executionApprovalDescription(mode);
          option.append(aside);
        }
        list.append(option);
      };
      optionFor("manual");
      optionFor("auto");
      const policy = this.stored.conversations.find(c => c.id === openedFor) ?? this.unsavedPolicy;
      if (policy?.approvalMode !== undefined) optionFor(visibleApproval(this.policyDefaults().approval), true);
      if (this.approvalRunHere()) {
        const caveat = document.createElement("li");
        caveat.className = "route-option-note muted";
        caveat.textContent = t("actions.runningQuestion");
        list.append(caveat);
      }
      list.hidden = false;
      button.setAttribute("aria-expanded", "true");
      alignWithButton(list, button);
      (list.querySelector<HTMLElement>('[aria-selected="true"]') ?? list.querySelector<HTMLElement>(".route-option"))?.focus();
    });

    const choose = (target: HTMLElement | null): void => {
      const picked = target?.closest<HTMLElement>("[data-mode]")?.dataset["mode"];
      if (!picked) return;
      close();
      if (openedFor !== this.activeConversation) return;
      void this.changeApprovalMode(decodeApprovalMode(picked), picked === "default");
      this.root.querySelector<HTMLTextAreaElement>("#messenger-input")?.focus();
    };
    list.addEventListener("click", (event) => choose(event.target as HTMLElement));
    list.addEventListener("keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      const options = [...list.querySelectorAll<HTMLElement>(".route-option")];
      const at = options.indexOf(document.activeElement as HTMLElement);
      if (key === "Enter" || key === " ") {
        event.preventDefault();
        choose(document.activeElement as HTMLElement);
      } else if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        const step = key === "ArrowDown" ? 1 : -1;
        options[(at + step + options.length) % options.length]?.focus();
      }
    });
    dismissible(list, button, close, "#approval-options, #approval-pick");
  },

  async changeApprovalMode(mode: ApprovalMode, inherit = false): Promise<boolean> {
    const origin = this.activeConversation;
    const button = this.root.querySelector<HTMLButtonElement>("#approval-pick");
    if (button?.disabled) return false;
    if (button) button.disabled = true;
    try {
      if (this.durableChat?.enabled()) throw new Error(t("actions.shared"));
      const run = this.root.dataset?.["localText"] ? null : this.approvalRunHere();
      const target = visibleApproval(inherit ? this.policyDefaults().approval : mode);
      if (run) {
        const catalog = readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]);
        if (!catalog?.live_approval) throw new Error("This runtime cannot change permissions during a run. Update it or stop the run first.");
        await this.runCommand("run.approval", { run_id: run, approval: target }, `run.approval:${identifier("change")}`);
      }
      // Resolve the original chat again after the acknowledgement. Switching tabs,
      // starting a new chat or deleting a conversation cannot transfer its policy.
      this.policySaveFailed = false;
      if (origin === null) {
        const next = { ...this.unsavedPolicy };
        if (inherit) delete next.approvalMode;
        else next.approvalMode = target;
        this.unsavedPolicy = next;
      } else {
        const owner = this.stored.conversations.find(c => c.id === origin);
        if (!owner) return false;
        const next = { ...owner };
        if (inherit) delete next.approvalMode;
        else next.approvalMode = target;
        this.stored = upsert(this.stored, next);
        this.policySaveFailed = this.persistConversations() === false;
      }
      if (origin === this.activeConversation) {
        this.approvalMode = inherit ? this.policyDefaults().approval : target;
        this.showApprovalMode();
        if (this.policySaveFailed) this.announce(t("settings.sessionOnly"), true);
        else this.announce(run ? (target === "manual" ? "Applied now. Upcoming code and file changes will ask. An action already executing cannot be recalled." : "Applied now. Eligible waiting actions can continue automatically. Tool servers and privileged actions still ask.") : `${approvalLabel(target)}. ${this.executionApprovalDescription(target)}`);
      }
      return true;
    } catch (error) {
      this.announce(error instanceof Error ? error.message : t("settings.approvalRejected"), true);
      this.showApprovalMode();
      return false;
    } finally { if (button) button.disabled = false; }
  },
  executionApprovalDescription(mode: ApprovalMode): string {
    if (this.root?.dataset?.["localText"]) return t(mode === "manual" ? "settings.folderAsk" : "settings.folderAuto");
    const catalog = readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]);
    const live = activeExecution(this);
    const id = live?.["profile"] ?? this.questionExecutionProfile ?? (this.preferences.load().defaultExecutionProfile || catalog?.default_profile);
    if (live?.["kind"] === "host" || catalog?.profiles.find(p => p.id === id)?.kind === "host") {
      if (mode === "manual") return "Ask before code runs or files change on this computer.";
      return catalog?.automatic_host_approval ? "Run tools on this computer without step-by-step prompts. Tool servers and privileged actions still ask." : `${behaviourFor(mode).says} ${ALWAYS_ASKS}`;
    }
    return t(mode === "manual" ? "chat.approvalManualIsolatedDescription" : "chat.approvalAutoIsolatedDescription");
  },
  showApprovalMode(): void {
    const button = this.root.querySelector<HTMLButtonElement>("#approval-pick");
    if (!button) return;
    button.hidden = this.durableChat?.enabled() === true;
    this.root.dataset["modelOverride"] = String(!button.hidden && this.chosenModel !== null);
    if (button.hidden) return;
    const mode = this.currentApprovalMode();
    button.textContent = approvalLabel(mode);
    button.title = this.executionApprovalDescription(mode);
  },

  /**
   * What the conversation's messages may draw on: everything the workspace can reach, or nothing from
   * any knowledge store.
   *
   * A third list beside the model and the approvals, built the same way, because it is the same kind of
   * standing choice about the work. Only two entries for now; the stores to choose between will be
   * listed here when there is more than the one.
   */
  bindKnowledgePicker(): void {
    const button = this.root.querySelector<HTMLButtonElement>("#knowledge-pick");
    const list = this.root.querySelector<HTMLElement>("#knowledge-options");
    if (!button || !list) return;

    const close = (): void => {
      list.hidden = true;
      button.setAttribute("aria-expanded", "false");
    };

    button.addEventListener("click", () => {
      if (!list.hidden) return close();
      list.replaceChildren();
      for (const scope of ["all", "none"] as const) {
        const option = document.createElement("li");
        option.className = "route-option";
        option.setAttribute("role", "option");
        option.tabIndex = 0;
        option.dataset["knowledge"] = scope;
        option.setAttribute("aria-selected", String(this.knowledgeScope === scope));
        const name = document.createElement("span");
        name.className = "route-option-name";
        name.textContent = knowledgeLabel(scope);
        const aside = document.createElement("span");
        aside.className = "muted";
        aside.textContent = knowledgeDetail(scope);
        option.append(name, aside);
        list.append(option);
      }
      list.hidden = false;
      button.setAttribute("aria-expanded", "true");
      alignWithButton(list, button);
      (list.querySelector<HTMLElement>('[aria-selected="true"]') ?? list.querySelector<HTMLElement>(".route-option"))?.focus();
    });

    const choose = (target: HTMLElement | null): void => {
      const picked = target?.closest<HTMLElement>("[data-knowledge]")?.dataset["knowledge"];
      if (!picked) return;
      const scope = decodeKnowledgeScope(picked);
      this.knowledgeScope = scope;
      this.rememberPolicy({ knowledge: scope });
      close();
      this.showKnowledgeScope();
      this.announce(`${knowledgeLabel(scope)}. ${knowledgeDetail(scope)}`);
      this.root.querySelector<HTMLTextAreaElement>("#messenger-input")?.focus();
    };
    list.addEventListener("click", (event) => choose(event.target as HTMLElement));
    list.addEventListener("keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      const options = [...list.querySelectorAll<HTMLElement>(".route-option")];
      const at = options.indexOf(document.activeElement as HTMLElement);
      if (key === "Enter" || key === " ") {
        event.preventDefault();
        choose(document.activeElement as HTMLElement);
      } else if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        const step = key === "ArrowDown" ? 1 : -1;
        options[(at + step + options.length) % options.length]?.focus();
      }
    });
    dismissible(list, button, close, "#knowledge-options, #knowledge-pick");
  },

  /** The label, so what an answer may draw on is readable without opening the list. */
  showKnowledgeScope(): void {
    const button = this.root.querySelector<HTMLButtonElement>("#knowledge-pick");
    if (!button) return;
    // The shared chat has its own sources (the Library picker) and does not send this choice.
    button.hidden = this.durableChat?.enabled() === true;
    if (button.hidden) return;
    button.textContent = knowledgeLabel(this.knowledgeScope);
    button.title = knowledgeDetail(this.knowledgeScope);
    button.dataset["knowledge"] = this.knowledgeScope;
  },

  showRoute(): void {
    // Drawn together: they sit on the same line and are hidden by the same condition, and letting them
    // drift apart is how one of them comes to be left visible in a mode that cannot honour it.
    this.showApprovalMode();
    this.showSecurity();
    this.showKnowledgeScope();
    this.showExecutionEnvironment();
    this.teamExecution?.update();
    const button = this.root.querySelector<HTMLButtonElement>("#route-pick");
    if (!button) return;
    button.hidden = this.durableChat?.enabled() === true;
    if (button.hidden) return;
    const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
    const resolution = resolveAddress(input?.value ?? "", this.addressable as readonly Addressable[]);
    const sendingAddress = this.sending && !input?.value.trim() && this.inFlightAddress?.conversationId === this.activeConversation
      ? this.inFlightAddress : null;
    const addressed = resolution.status === "addressed" ? resolution.target.id : sendingAddress?.id ?? null;
    // A role and a model are different answers to what pressing Send does; the line says which.
    const addressedKind = resolution.status === "addressed" ? resolution.target.kind : sendingAddress?.kind ?? null;
    this.root.dataset["modelOverride"] = String(this.chosenModel !== null || addressedKind === "model");
    const situation = { addressed, addressedKind, chosen: this.chosenModel };
    const models = this.routeCandidates();
    const fallback =
      models.find((m) => m.where === "remote")?.name ?? models.find((m) => m.where === "local")?.name ?? null;
    // What the daemon says it would actually use, in preference to anything this client can derive.
    const standard = readDefaultBinding(this.state?.session?.extensions?.["imbra.app:default_binding"]);
    let explanation = routeLine(situation, fallback, standard);
    button.textContent = routeLabel(situation, fallback, standard);
    let selected: ReturnType<typeof readConnectionChoice> = null;
    try { selected = readConnectionChoice(addressedKind === "model" ? addressed : this.chosenModel); }
    catch { explanation = t("chat.modelSelectionInvalid"); button.textContent = t("app.chooseACurrentModel"); }
    if (selected) {
      const row = this.connectionCatalog?.connections.find(row => row.connection_id === selected.id);
      const usable = row && row.revision === selected.revision && canChatWith(row);
      explanation = usable ? t("chat.modelConnectionRevision", { label: row.label, revision: row.revision }) : t("chat.modelConnectionChanged");
      button.textContent = usable ? row.label : t("app.chooseACurrentModel");
    }
    // Not a button at all while the message is dictating the answer: offering to change something that
    // will be overruled is offering a control that does nothing.
    button.disabled = !changeable(situation);
    const modelTargets = this.selectedModelTargets();
    if (modelTargets.length && resolution.status !== "addressed") {
      try {
        const valid = validateModelTargets(modelTargets, this.modelCatalog), candidates = comparisonCandidates(this.modelCatalog);
        button.textContent = t("app.modelsQueued", { length: valid.length });
        explanation = t("chat.modelsAnswerInTurn", { models: valid.map(target => candidates.find(candidate => selectionKey(candidate.selection) === selectionKey(target))?.label ?? selectionKey(target)).join(" → ") });
      } catch (error) { button.textContent = t("app.reviewSelectedModels"); explanation = error instanceof Error ? error.message : t("connections.chooseCurrentTextModels"); }
    }
    if (sendingAddress) { button.textContent = t("app.thisRunPrefix", { label: button.textContent }); explanation = t("app.thisRunAddressedTo", { addressed: addressed ?? sendingAddress.id }); }
    button.title = explanation;
    button.setAttribute("aria-label", `${explanation.replace(/\.+$/, "")}${button.disabled ? t("app.changeTheRecipientInYour") : t("app.changeModel")}`);
    /*
     * Look like a control in the one state where the line *is* the remedy.
     *
     * "Will not run: remote takes its API key from REMOTE_API_KEY... Pick a local model" is an
     * instruction whose only means of being followed is clicking that very sentence -- and it renders
     * as quiet muted text, which is exactly what it should render as while it is merely reporting
     * which model answered. The understatement that is right for a report is wrong for a remedy.
     */
    if (blocked(situation, standard)) button.dataset["blocked"] = "true";
    else delete button.dataset["blocked"];
  },

  /**
   * Ask the daemon to stand a grant, if this conversation's mode wants one for the run now going.
   *
   * Driven from the polled state rather than from the moment of sending, because the run the grant
   * binds to is the daemon's, and reading it from the state that just came back is the only way to
   * name it without guessing. `bypass` asks as soon as a run exists; `auto` waits until something has
   * actually been asked for, so the reader is asked exactly once and then not again.
   *
   * Guarded by `stood` so a grant is requested once per run rather than on every poll — the daemon is
   * idempotent about it, but a command per second for the length of a run is a log nobody can read.
   *
   * Failure is deliberately quiet. A refused grant means the reader keeps being asked, which is the
   * safe direction, and an error toast on a background poll would fire repeatedly for something they
   * did not just do. The mode is still visible on the composer, and the approval cards still appear.
   *
   * **Whose mode.** The mode of the conversation that sent the run — never the one on screen, and
   * never the settings default on its own. This read `this.approvalMode`, which is whatever
   * conversation happens to be open: opening a "Bypass" conversation while another conversation's run
   * was going stood a write grant on *that* run, whose own composer still said "Approve each step".
   * And with Bypass as the default and the New chat screen open, it stood one on a run started from
   * the command line — a run this page never sent. Both are the client granting authority nobody
   * gave it. A run no conversation here sent is left asking, which is the only direction that is safe
   * to get wrong.
   */
  async applyApprovalMode(): Promise<void> {
    if (readExecutionCatalog(this.state?.session?.extensions?.["imbra.app:execution_environments"])?.live_approval) return;
    const execution = this.state?.execution;
    if (!execution) return;
    const running = execution.status === "running" || execution.status === "pending";
    const runID = execution.run_id ?? "";
    if (!running || runID === "" || this.stood.has(runID)) return;

    const environment = this.state.session.extensions["imbra.app:execution_environment"];
    if (environment && typeof environment === "object" && !Array.isArray(environment) && environment["kind"] !== "host") return;
    const owner = this.conversationThatSent(runID);
    if (owner === null) return;
    const mode = resolvePolicy(owner, this.policyDefaults()).approval;

    const moment = behaviourFor(mode).standAtStart
      ? "run-start"
      : // `auto` waits for something to have been asked: a standable card sitting in the inbox for
        // this run. Without that wait it would be indistinguishable from `bypass`.
        (this.state?.approvals ?? []).some(
          (a) => a.command_id === runID && standingTool(a.requested_authority.allowed_effects) !== null,
        )
        ? "first-request"
        : null;
    if (moment === null) return;
    const payload = standPayloadFor(mode, runID, moment);
    if (payload === null) return;

    // Marked before the request, not after: two polls can overlap, and marking on success would send
    // the same grant twice.
    this.stood.add(runID);
    try {
      await this.gateway.submitCommand({
        schema_version: "1.0.0",
        command_id: identifier("command"),
        client_request_id: identifier("web"),
        idempotency_key: `approval.stand:${runID}:${payload.tools.join(",")}`,
        command_type: "approval.stand",
        target_id: runID,
        scope: this.state.session.authority.writable_scopes[0] ?? "",
        payload: { run_id: payload.run_id, tools: [...payload.tools] },
        authority: this.state.session.authority,
        issued_at: nowRFC3339(),
        deadline: new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
        expected_revision: this.state.program.revision,
        extensions: { "imbra.app:surface": "web" },
      });
      this.state = await this.gateway.getWorkbench();
      this.render();
    } catch {
      // Left standing so a later run can try again: the failure may have been that no run was going
      // yet, which the next poll fixes.
      this.stood.delete(runID);
    }
  },

  policyDefaults(): { model: ReturnType<typeof decodeModelChoice>; approval: ApprovalMode } {
    const stored = this.chatPreferences.load();
    return {
      model: decodeModelChoice(stored.defaultModel),
      approval: decodeApprovalMode(stored.defaultApprovalMode),
    };
  },
});
