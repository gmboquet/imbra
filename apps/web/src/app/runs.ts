import { computerState } from "../computer-control.js";
import { renderComputerControl } from "../computer-control-view.js";
import { readTeamExecution, validateTeamRouting } from "../team-execution.js";
import { executionRequest, readExecutionCatalog, requestFromForm } from "../execution-environment.js";
import {
  conversationContextPayload,
  bindConversationEvents,
  subjectsForCommand,
} from "../conversation-events.js";
import { connectionRouting } from "../connections.js";
import { knowledgeFor, resolvePolicy, routingFor } from "../chat-policy.js";
import { submissionNotice } from "../operational-health.js";
import { parseSkillReferences } from "../team-skills.js";
import type {
  JsonObject,
  ApprovalDecision,
  ApprovalRequest,
  ApprovalState,
  CommandEnvelope,
} from "@imbra/client-contracts";
import { GatewayError } from "../gateway.js";
import type { Conversation } from "../conversations.js";
import { upsert } from "../conversation-store.js";
import { readModelResponses, validateModelTargets } from "../model-comparison.js";
import {
  drawIcon,
  labelIcon,
  PAUSE_ICON,
  readRunControl,
  RESUME_ICON,
  runControlView,
  steerId,
  type LiveRun,
  type PendingSteer,
} from "../run-control.js";
import { t } from "../i18n.js";
import { projectView, type ProjectView } from "../project-model.js";
import { attachToolRequest } from "../conversation-project.js";
import { install, WorkbenchApp } from "./core.js";
import { numberOr, element, nowRFC3339, identifier, emptyAuthority, errorMessage } from "./support.js";

/*
 * Submitting a problem and controlling the run it starts: sending, unsending, pausing, steering,
 * stopping, waiting for the answer, deciding approvals, and saying whether the answer answered.
 */

/** The controls a verdict on a reply can be pressed in, named for the daemon; see `sendVerdict`. */
export type VerdictOrigin = "reply_row" | "research_journey" | "learning_panel";

declare module "./core.js" {
  interface WorkbenchApp {
    sendVerdict(runID: string, delivered: boolean, origin: VerdictOrigin): Promise<boolean>;
    submitDirectly(objective: string, wallSeconds: number, conversationId?: string): Promise<{ ok: boolean; why: string }>;
    projectViewNow(): ProjectView;
    submitProblem(form: FormData, conversationId?: string): Promise<string>;
    unsend(conversationId: string, before: Conversation | null, wasStartingNew: boolean): void;
    conversationThatSent(runID: string, problemId?: string): Conversation | null;
    decideApproval(approval: ApprovalRequest, state: ApprovalState): Promise<void>;
    liveRun(): LiveRun | null;
    liveRunHere(): LiveRun | null;
    approvalRunHere(): string | null;
    wakeAnswerPoll?: () => void;
    renderRunControls(): void;
    runCommand(commandType: "run.stop" | "run.pause" | "run.resume" | "run.steer" | "run.approval", payload: JsonObject, idempotencyKey: string): Promise<void>;
    stopRun(): Promise<void>;
    togglePause(): Promise<void>;
    steer(live: LiveRun, text: string): Promise<void>;
    returnUndelivered(): void;
    awaitAnswer(commandId: string): Promise<void>;
    attributeProblemToConversation(): void;
    standApproval(approval: ApprovalRequest, tool: string): Promise<void>;
    renderSubmissionNotices(imported?: boolean): void;
  }
}

install({
  /**
   * The person's verdict on a reply, naming the control it was pressed in.
   *
   * The daemon counts a verdict as the person's only when the app says where it was given. A verdict
   * posted straight to its API names nothing, and the scripts that post them had been counted as the
   * person judging. Which button was pressed is this client's fact, so it travels in this client's
   * namespace rather than in the platform's payload.
   *
   * Resolves to whether the daemon recorded it, for a control that shows the verdict as recorded;
   * a refusal is announced here either way.
   */
  sendVerdict(runID: string, delivered: boolean, origin: VerdictOrigin): Promise<boolean> {
    return this.commandAccepted("feedback.verdict", { run_id: runID, delivered },
      { done: t("journey.verdictRecorded"), failed: t("journey.verdictFailed") },
      { "imbra.app:verdict_origin": origin });
  },

  /**
   * Submit an objective directly through the gateway, reporting what happened rather than assuming it
   * worked — for a caller that records the submission itself and watches for the run it became, not for
   * the composer's own send (`submitProblem`, below): that one catches its own errors and announces
   * them, which is right when the person is looking at the message they just sent, and wrong here, where
   * a submission recorded and then refused would be the worst of the two possible states.
   *
   * Shared by the project panel's own "Submit this project" action and by a chat-driven tool call's one
   * correction retry (see `conversation-project.ts`) — both need exactly this, not the composer's.
   */
  async submitDirectly(objective: string, wallSeconds: number, conversationId?: string): Promise<{ ok: boolean; why: string }> {
    const scope = this.state.session.authority.writable_scopes[0];
    if (!scope) return { ok: false, why: "this session has no writable project scope" };
    const commandID = identifier("command");
    const acceptance = {
      requires_evidence: this.state.problem?.acceptance?.["requires_evidence"] === true,
      confidence_target: numberOr(this.state.problem?.acceptance?.["confidence_target"], 0.8),
    };
    try {
      // A correction can be issued while another chat is open. Only its owner can
      // supply the routing, folder and permissions. A standalone project uses defaults.
      const owner = conversationId === undefined ? undefined : this.stored.conversations.find(c => c.id === conversationId);
      if (conversationId !== undefined && !owner) throw new Error("The conversation could not be found. Nothing was sent.");
      if (owner?.modelOperation === "image_generation") throw new Error("Project corrections require a chat model.");
      const policy = resolvePolicy(owner, this.policyDefaults());
      const execution = executionRequest(readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]),
        this.preferences.load().defaultExecutionProfile, owner?.executionProfile ?? null, policy.approval, owner?.workingFolder);
      const route = routingFor(policy.model);
      const targets = owner?.modelTargets?.length ? validateModelTargets(owner.modelTargets, this.modelCatalog) : null;
      const routing = targets ? { model_targets: targets, ...(route.must_stay_local ? { must_stay_local: true } : {}) }
        : connectionRouting(route.model, this.connectionCatalog) ?? route;
      const receipt = await this.gateway.submitProblem({
        schema_version: "1.0.0",
        command_id: commandID,
        client_request_id: identifier("web"),
        idempotency_key: `problem.submit:${commandID}`,
        command_type: "problem.submit",
        target_id: this.state.problem?.problem_id ?? null,
        scope,
        payload: {
          objective, acceptance, ...routing, ...knowledgeFor(policy.knowledge),
          execution_environment: { ...execution },
          ...(wallSeconds > 0 ? { wall_seconds: wallSeconds } : {}),
          ...(this.parameters.costLimit > 0 ? { cost_limit: this.parameters.costLimit } : {}),
        },
        authority: this.state.session.authority,
        issued_at: nowRFC3339(),
        deadline: new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
        expected_revision: this.state.program.revision,
        extensions: { "imbra.app:surface": "web-project" },
      });
      if (receipt?.command_id !== commandID || receipt.state !== "accepted" ||
          (receipt.idempotency_key !== undefined && receipt.idempotency_key !== `problem.submit:${commandID}`)) {
        throw new Error("The gateway did not confirm this request. Check Activity before retrying.");
      }
      // Keep a correction controllable from the chat that requested it, even
      // when an unrelated chat is open as the gateway replies.
      const current = owner && this.stored.conversations.find(c => c.id === owner.id);
      if (current) {
        this.stored = upsert(this.stored, { ...current, commandIds: [...(current.commandIds ?? []), commandID] });
        this.persistConversations();
      }
      return { ok: true, why: "" };
    } catch (error) {
      return { ok: false, why: errorMessage(error, "the daemon refused it") };
    }
  },

  /** The same reading the project panel's Dock tile is given — see `sharedParams.project` in `workbench-view.ts`. */
  projectViewNow(): ProjectView {
    return projectView({
      problem: this.state.problem,
      program: this.state.program,
      run: this.researchRun,
      principals: this.state.session.authority.principals,
      addressable: (this.addressable ?? []).map((candidate) => ({
        name: candidate.displayName,
        kind: candidate.kind === "agent" ? "agent" : "model",
        where: candidate.source === "remote" ? "remote" : "local",
        detail: candidate.detail,
      })),
    });
  },

  async submitProblem(form: FormData, conversationId?: string): Promise<string> {
    const modelTargets = form.get("model_targets") ? validateModelTargets(JSON.parse(String(form.get("model_targets"))), this.modelCatalog) : null;
    if (modelTargets && ["model", "route", "model_operation"].some(key => form.has(key))) throw new Error("Choose one model action or a set of text models.");
    const selectedConnection = connectionRouting(form.get("model"), this.connectionCatalog);
    if (selectedConnection && form.get("route")) throw new Error("Choose one model connection or routing mode.");
    const executionCatalog = readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]);
    const execution = requestFromForm(form.get("execution_environment"), executionCatalog, this.preferences.load().defaultExecutionProfile, this.approvalMode);
    const team = form.has("team_execution") ? readTeamExecution(JSON.parse(String(form.get("team_execution"))), this.teamExecution?.catalog() ?? null, execution, executionCatalog, this.modelCatalog) : null;
    if (team) {
      if (this.durableChat?.enabled()) throw new Error(t("teamrun.sharedUnsupported"));
      validateTeamRouting(form, team, !!selectedConnection);
    }
    const issuedAt = nowRFC3339();
    const commandID = identifier("command");
    const objective = String(form.get("objective") ?? "").trim();
    /*
     * Every message sent while this conversation carries an active project offers the model the tool
     * contract (`project-tools.ts`) instead of the plain text typed — the same thing the retired bespoke
     * chat did to its own, separate input, now reached through the one real composer. `null` (no project
     * attached, or none active) means send exactly what was typed.
     */
    const sentObjective = conversationId && !team
      ? attachToolRequest(this.gateway.workspace, conversationId, objective, () => this.projectViewNow(), issuedAt) ?? objective
      : objective;
    const wallSeconds = Number(form.get("wall_seconds"));
    const scope = this.state.session.authority.writable_scopes[0];
    if (!scope) {
      throw new Error("This session has no writable project scope.");
    }
    const acceptance = {
      requires_evidence: form.get("requires_evidence") === "on",
      confidence_target: Number(form.get("confidence_target")),
    };
    const command: CommandEnvelope = {
      schema_version: "1.0.0",
      command_id: commandID,
      client_request_id: identifier("web"),
      idempotency_key: `problem.submit:${commandID}`,
      command_type: "problem.submit",
      target_id: this.state?.problem?.problem_id ?? null,
      scope,
      payload: {
        execution_environment: { ...execution },
        ...(this.root?.dataset?.["localFolder"] === "true" && form.has("local_context") && form.get("must_stay_local") === "on"
          ? { local_context: String(form.get("local_context")) } : {}),
        ...(team ? { team_execution: JSON.parse(JSON.stringify(team)) as JsonObject } : {}),
        // The routing instruction, which had been set on the form and then never read out of it. Both
        // `@cheap` and every named model were parsed off the message, put on a FormData, and dropped
        // here — so the completion list, the app's one affordance for choosing who answers, had never
        // changed which model ran. The daemon refuses a name it cannot serve, so a typo is reported
        // rather than silently run on the default.
        // Two routing modes, both asking the runtime to choose rather than naming a model: `@cheap`
        // orders the qualified set by what it costs, `@fast` by how long it has actually taken here.
        ...(form.get("route") === "cheap" || form.get("route") === "fast"
          ? { route: String(form.get("route")) as "cheap" | "fast" }
          : {}),
        ...(modelTargets ? { model_targets: modelTargets } : selectedConnection ?? (form.get("model") ? { model: String(form.get("model")) } : {})),
        ...(form.get("model_operation") === "image_generation" ? { model_operation: "image_generation" } : {}),
        /*
         * The role a question was addressed to, which the daemon validates and narrows authority by.
         *
         * Set on the form and, like `route` and `model` before it, never read out of it here — so
         * `@modeling` resolved in the composer, said "To modeling, with its skills and history", and
         * submitted a payload with no persona in it at all. This mapping is enumerated by hand, so
         * anything added to the form and not added here is dropped silently; that is the third time.
         */
        ...(form.get("persona") ? { persona: String(form.get("persona")) } : {}),
        ...(form.get("agent_id") ? { agent_id: String(form.get("agent_id")), agent_revision: Number(form.get("agent_revision")) } : {}),
        ...(form.get("skills") ? { skills: parseSkillReferences(JSON.parse(String(form.get("skills")))) } : {}),
        ...(form.get("attachments")
          ? { attachments: JSON.parse(String(form.get("attachments"))) as string[] }
          : {}),
        // What the person asked immediately before, so the runtime can see a rephrasing for what it is.
        // Absent on a first message, and absent for a typed form entry, which has no conversation behind it.
        ...(form.get("previous_objective")
          ? { previous_objective: String(form.get("previous_objective")) }
          : {}),
        ...(conversationId ? conversationContextPayload(this.stored.conversations.find(c => c.id === conversationId)) : {}),
        ...(form.get("must_stay_local") === "on" ? { must_stay_local: true } : {}),
        // Nothing from any knowledge store, when the conversation says so (`chat-policy.ts`); absent is everything.
        ...(form.get("knowledge_scope") === "none" ? knowledgeFor("none") : {}),
        objective: sentObjective,
        acceptance,
        // Only when there is one: absent means unbounded, and sending 0 would be sending a cap of
        // nothing. The daemon refuses anything that is not a positive number. The same for the time
        // limit, which used to be sent whatever it was, so "No limit" could not be asked for.
        ...(wallSeconds > 0 ? { wall_seconds: wallSeconds } : {}),
        ...(this.parameters.costLimit > 0 ? { cost_limit: this.parameters.costLimit } : {}),
      },
      authority: this.state.session.authority,
      issued_at: issuedAt,
      deadline: new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
      expected_revision: this.state.program.revision,
      /*
       * What the person typed, apart from what this client wraps around it.
       *
       * With a project attached the objective is a tool request: their words, a marker and the tool
       * contract under them. The daemon learns how somebody writes from their messages, and it read
       * "reply with exactly one JSON object" as them asking for JSON. Only the composer's send says
       * this; a request the project panel composes, or its correction round, was typed by nobody.
       */
      extensions: { "imbra.app:surface": "web", "imbra.app:typed_text": objective },
    };

    this.busy(true);
    try {
      if (conversationId) {
        const conversation = this.stored.conversations.find(c => c.id === conversationId);
        if (!conversation) throw new Error("The conversation could not be found; nothing was sent.");
        this.stored = upsert(this.stored, {
          ...conversation, commandIds: [...(conversation.commandIds ?? []), commandID],
        });
        if (this.pending?.conversationId === conversationId) this.pending = { ...this.pending, commandId: commandID };
        this.persistConversations();
      }
      const receipt = await this.gateway.submitProblem(command);
      if (receipt.command_id !== commandID || receipt.state !== "accepted" ||
          (receipt.idempotency_key !== undefined && receipt.idempotency_key !== command.idempotency_key)) {
        throw new Error("The gateway did not confirm this request. Check Activity before retrying.");
      }
      // The chat already shows a live echo. Leave its title and controls unobstructed.
      if (!conversationId) this.announce("Sent. The answer appears below as it arrives.");
      return commandID;
    } catch (error) {
      this.announce(errorMessage(error, "Problem could not be submitted."), true);
      throw error;
    } finally {
      this.busy(false);
    }
  },

  /**
   * Take a message the daemon refused back out of the conversation list.
   *
   * A conversation this message created is removed, and the screen goes back to where it was; one it
   * was added to gets back its place in the list and loses the command id that was never accepted.
   * Its bound runs are kept, because those came from messages that were.
   */
  unsend(conversationId: string, before: Conversation | null, wasStartingNew: boolean): void {
    const current = this.stored.conversations.find((c) => c.id === conversationId);
    if (!current) return;
    if (before === null && (current.problemIds ?? []).length === 0) {
      this.stored = { ...this.stored, conversations: this.stored.conversations.filter((c) => c.id !== conversationId) };
      if (this.activeConversation === conversationId) {
        this.activeConversation = null;
        this.startingNew = wasStartingNew;
        // Back to waiting, so the next attempt at this first message still carries what was picked for it.
        this.unsavedPolicy = {
          ...(current.model !== undefined ? { model: current.model } : {}),
          ...(current.approvalMode !== undefined ? { approvalMode: current.approvalMode } : {}),
          ...(current.executionProfile !== undefined ? { executionProfile: current.executionProfile } : {}),
          ...(current.workingFolder !== undefined ? { workingFolder: current.workingFolder } : {}),
          ...(current.knowledge !== undefined ? { knowledge: current.knowledge } : {}),
          ...(current.modelOperation !== undefined ? { modelOperation: current.modelOperation } : {}),
          ...(current.modelTargets !== undefined ? { modelTargets: current.modelTargets } : {}),
        };
      }
    } else {
      const { commandIds: _refused, ...rest } = current;
      this.stored = upsert(this.stored, {
        ...rest,
        ...(before === null ? {} : { updatedAt: before.updatedAt }),
        ...(before?.commandIds ? { commandIds: before.commandIds } : {}),
        // Sending brought it out of the archive; a message that was not sent does not.
        ...(before?.archivedAt !== undefined ? { archivedAt: before.archivedAt } : {}),
      });
    }
    this.persistConversations();
    this.renderConversations();
    this.renderMessenger();
  },

  /**
   * The one conversation here that sent `runID`, or null.
   *
   * Bound through the daemon's own causation — the run's events name the command that started it, and
   * the conversation holds that command id from before it was sent — rather than through what is on
   * screen. Read from the events as they are now as well as from the stored binding, because the
   * first poll after sending is exactly when a `bypass` grant is wanted and the stored binding is
   * written a moment later. Two claimants is a corrupt binding, and a grant is not something to hand
   * out on a guess between them.
   */
  conversationThatSent(runID: string, problemId?: string): Conversation | null {
    const events = [...(this.state?.event_page?.events ?? []), ...(this.live?.values() ?? [])];
    const claimants = bindConversationEvents(this.stored, events).conversations
      .filter(({ problemIds }) => problemIds?.includes(runID) || (problemId && problemIds?.includes(problemId)));
    return claimants.length === 1 ? claimants[0]! : null;
  },

  async decideApproval(
    approval: ApprovalRequest,
    state: ApprovalState,
  ): Promise<void> {
    const decision: ApprovalDecision = {
      schema_version: "1.0.0",
      decision_id: identifier("decision"),
      approval_id: approval.approval_id,
      principal_id: this.state.session.principal_id,
      state,
      decided_at: nowRFC3339(),
      effective_authority: state === "denied" ? emptyAuthority() : approval.requested_authority,
      reason: state === "narrowed" ? "Limit approval to this request." : null,
    };
    this.busy(true);
    try {
      const receipt = await this.gateway.decideApproval(decision);
      this.state.approvals = this.state.approvals.filter(
        (item) => item.approval_id !== approval.approval_id,
      );
      this.renderApprovals();
      this.renderMessenger();
      // What the daemon recorded, not what was asked for. A run that had already ended has nobody left
      // to authorise: the receipt comes back "denied" whichever button was pressed, and announcing the
      // requested state instead told somebody who pressed Allow that it had been approved while nothing
      // whatever had happened. "I pressed allow but nothing happened" was exactly right.
      const settled = receipt.state ?? state;
      this.announce(
        settled !== state && state === "approved"
          ? "That run had already finished, so allowing it did nothing. The request is cleared."
          : `Approval ${settled}.`,
      );
    } catch (error) {
      this.announce(errorMessage(error, "Approval decision failed."), true);
    } finally {
      this.busy(false);
    }
  },

  /** Watch only the run caused by this request; other clients may change the current workbench. */
  /** The run in progress as the daemon publishes it, or null when nothing runs. */
  liveRun(): LiveRun | null {
    const live = readRunControl(this.state?.session?.extensions?.["imbra.app:run_control"]);
    // The terminal event may reach the transcript before the next workbench poll.
    if (live && [...(this.live?.values() ?? [])].some(event => event.event_type === "run.finished" &&
      event.subject_id === live.runId && !event.payload["parent_run_id"])) return null;
    return live;
  },

  /**
   * The run in progress, if it belongs to the open conversation.
   *
   * A run this page sent belongs where it was sent from. One it did not send — still going after a
   * reload, or started from another window — belongs to the conversation that holds its problem, which
   * is how its controls come back after a reload instead of leaving it unstoppable from here.
   */
  liveRunHere(): LiveRun | null {
    const live = this.liveRun();
    if (!live) return null;
    if (this.sending && this.sendingIn !== this.activeConversation) return null;
    const owner = this.conversationThatSent(live.runId, this.state?.problem?.problem_id ?? undefined);
    return owner && owner.id === this.activeConversation ? live : null;
  },

  approvalRunHere(): string | null {
    if (!this.activeConversation) return null;
    // Published controls identify the root of a comparison. A null control or
    // terminal event takes precedence over an earlier execution snapshot.
    if (Object.hasOwn(this.state?.session?.extensions ?? {}, "imbra.app:run_control")) {
      return this.liveRunHere()?.runId ?? null;
    }
    const execution = this.state?.execution;
    if (!execution?.run_id || !["running", "pending"].includes(execution.status)) return null;
    return this.conversationThatSent(execution.run_id)?.id === this.activeConversation ? execution.run_id : null;
  },

  /**
   * Draw the composer's run controls from what the daemon publishes.
   *
   * Called on every redraw of the conversation, which is every poll and every streamed event, so the
   * state shown follows the run rather than the last button pressed.
   */
  renderRunControls(): void {
    const statusbar = this.root.querySelector<HTMLElement>(".workspace-statusbar");
    if (statusbar) {
      const live = this.liveRun();
      const events = live ? [...(this.state?.event_page?.events ?? []), ...this.live.values()] : [];
      renderComputerControl(statusbar, computerState(events, this.state?.approvals ?? [], live), this.connected,
        async (type, runId) => this.runCommand(type, { run_id: runId }, `${type}:${identifier("command")}`));
    }
    if (this.durableChat?.enabled()) return;
    const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
    // Found by walking the form rather than by an attribute selector: this runs on every redraw, and a
    // selector the page can read is not one every host of this code can.
    const composer = this.root.querySelector<HTMLElement>("#messenger-composer");
    const send = [...(composer?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((button) => button.type === "submit") ?? null;
    const stop = this.root.querySelector<HTMLButtonElement>("#messenger-stop");
    const pause = this.root.querySelector<HTMLButtonElement>("#messenger-pause");
    const state = this.root.querySelector<HTMLElement>("#run-state");
    const live = this.liveRunHere();
    if (!this.sending) this.stopOnAcceptance = false;
    const submitting = this.sending && !this.runAccepted;
    const view = runControlView(live, { mine: live !== null, submitting, requested: this.pauseRequested ?? null });
    // A sample conversation stays read-only across navigation, polls and redraws.
    if (input?.readOnly) return;
    if (send) {
      send.disabled = this.connected === false || submitting || view.send === "blocked";
      const label = submitting ? t("app.sending") : t("app.send");
      if (send.textContent !== label) send.textContent = label;
      if (this.connected === false) send.title = t("shell.chatDraft");
      else if (view.send === "blocked" && view.blockedBecause) send.title = view.blockedBecause;
      else if (input?.title) send.title = input.title;
      else send.removeAttribute("title");
    }
    if (stop) {
      const shown = view.stop || (this.sending && this.sendingIn === this.activeConversation);
      stop.hidden = !shown;
      // Named for the key as well as the button, because the key is the one a hand reaches for. Left
      // alone while a stop is on its way, which is when it reads "Stopping…".
      stop.disabled = this.stopRequested === live?.runId || this.stopOnAcceptance;
      labelIcon(stop, t(stop.disabled ? "app.stopping" : "app.stopThisRunEscape"));
    }
    if (pause) {
      pause.hidden = view.pause === null;
      if (view.pause) {
        pause.disabled = view.pause.busy;
        labelIcon(pause, view.pause.label);
        pause.setAttribute("aria-pressed", String(view.pause.action === "resume"));
        const icon = view.pause.action === "resume" ? RESUME_ICON : PAUSE_ICON;
        if (pause.dataset["icon"] !== icon) drawIcon(pause, icon);
      }
    }
    if (state) {
      state.hidden = view.state === null;
      if (state.textContent !== (view.state ?? "")) state.textContent = view.state ?? "";
    }
    if (input) {
      const placeholder = view.placeholder ?? this.basePlaceholder();
      if (input.placeholder !== placeholder) input.placeholder = placeholder;
    }
  },

  /**
   * A command about the run in progress.
   *
   * Not `adminCommand`: that holds the page busy and announces a generic success, and a pause or a line
   * added to a run is neither an administrative act nor news — the composer and the conversation show
   * what came of it. Each press carries its own key, because pressing pause again later is a new
   * request, not a retry of the old one.
   */
  async runCommand(commandType: "run.stop" | "run.pause" | "run.resume" | "run.steer" | "run.approval", payload: JsonObject, idempotencyKey: string): Promise<void> {
    const scope = this.state?.session?.authority?.writable_scopes?.[0];
    if (!scope || !this.connected) throw new Error(t("app.runControlNeedsConnection"));
    const commandID = identifier("command");
    const receipt = await this.gateway.submitCommand({
      schema_version: "1.0.0", command_id: commandID, client_request_id: identifier("web"),
      idempotency_key: idempotencyKey, command_type: commandType, target_id: this.state?.problem?.problem_id ?? null, scope, payload,
      authority: this.state.session.authority, issued_at: nowRFC3339(),
      deadline: new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
      expected_revision: this.state.program.revision, extensions: { "imbra.app:surface": "web" },
    });
    if (commandType === "run.approval") {
      if (receipt?.command_id !== commandID || receipt.state !== "applied" ||
          (receipt.idempotency_key !== undefined && receipt.idempotency_key !== idempotencyKey)) {
        throw new Error(t("settings.approvalRejected"));
      }
      const ext = this.state.session.extensions;
      const snapshot = ext["imbra.app:execution_environment"];
      if (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) &&
          snapshot["run_id"] === payload["run_id"] && (payload["approval"] === "manual" || payload["approval"] === "auto")) {
        ext["imbra.app:execution_environment"] = { ...snapshot, approval: payload["approval"] };
      }
    }
    // Control acknowledgement must not wait for a full workbench read or transcript render.
    void this.refresh(true);
  },

  async stopRun(): Promise<void> {
    if (this.stopRequested) return;
    const live = this.liveRunHere();
    if (!live) {
      // A submit in flight has no run id yet. Never turn this into a workspace-wide stop.
      this.stopOnAcceptance = this.sending && this.sendingIn === this.activeConversation;
      this.renderRunControls();
      return;
    }
    this.stopOnAcceptance = false;
    this.stopRequested = live.runId;
    this.renderRunControls();
    try {
      await this.runCommand("run.stop", { run_id: live.runId }, `run.stop:${identifier("command")}`);
    } catch (error) {
      this.announce(errorMessage(error, "Could not stop this run. Try again."), true);
    } finally {
      this.stopRequested = null;
      this.renderRunControls();
    }
  },

  async togglePause(): Promise<void> {
    const live = this.liveRunHere();
    if (!live || !live.canPause || (this.pauseRequested ?? null) !== null) return;
    const action = live.pause === "running" ? "pause" : "resume";
    this.pauseRequested = action;
    this.renderRunControls();
    try {
      await this.runCommand(action === "pause" ? "run.pause" : "run.resume", { run_id: live.runId }, `run.${action}:${identifier("command")}`);
      const published = this.state.session.extensions["imbra.app:run_control"];
      if (published && typeof published === "object" && !Array.isArray(published) && published["run_id"] === live.runId) {
        published["pause"] = action === "pause" ? "pausing" : "running";
      }
    } catch (error) {
      this.announce(t(action === "pause" ? "app.pauseFailed" : "app.resumeFailed", { reason: errorMessage(error, "") }), true);
    } finally {
      this.pauseRequested = null;
      this.renderRunControls();
    }
  },

  /**
   * Say something to the run in progress.
   *
   * Shown at once, marked as waiting for the model's next step, and taken out of the box — the same
   * bargain a sent message makes. A refusal puts the words back: a run that finished a moment before
   * the line arrived is the common case, and the line is still worth sending as a message of its own.
   */
  async steer(live: LiveRun, text: string): Promise<void> {
    const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
    const conversationId = this.activeConversation;
    if (conversationId === null) return;
    const steer: PendingSteer = { id: steerId(), text, conversationId, runId: live.runId, at: nowRFC3339(), delivered: false };
    this.steers = [...(this.steers ?? []), steer];
    if (input && input.value.trim() === text) {
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    this.renderMessenger();
    try {
      await this.runCommand("run.steer", { run_id: live.runId, steer_id: steer.id, text }, `run.steer:${steer.id}`);
    } catch (error) {
      // The final event may already have returned this line while the refusal was in flight.
      if (!this.steers.some(s => s.id === steer.id)) return;
      this.steers = this.steers.filter((s) => s.id !== steer.id);
      this.restoreDraft(text, conversationId);
      const finished = error instanceof GatewayError && error.status === 409 && error.code === "run_not_running";
      this.announce(finished ? t("app.steerRefusedRunEnded") : t("app.steerFailed", { reason: errorMessage(error, "") }), true);
      this.renderMessenger();
    }
  },

  /**
   * Hand back what was added to a run that ended before its model read it.
   *
   * The daemon records these too (`steer_undelivered`), for anybody reading the conversation later;
   * this is the half that matters now, to the person whose words they are.
   */
  returnUndelivered(): void {
    const left = (this.steers ?? []).filter((s) => !s.delivered);
    this.steers = [];
    if (left.length === 0) return;
    for (const id of new Set(left.map(s => s.conversationId))) {
      this.restoreDraft(left.filter(s => s.conversationId === id).map(s => s.text).join("\n\n"), id);
    }
    this.announce(t("app.steerNotDelivered", { count: left.length }), true);
  },

  async awaitAnswer(commandId: string): Promise<void> {
    let deadline = Date.now() + 5 * 60_000;
    const subjects = new Set<string>();
    for (;;) {
      await this.refresh(true);
      const events = [...(this.state?.event_page?.events ?? []), ...this.live.values()];
      for (const subject of subjectsForCommand(events, commandId)) subjects.add(subject);
      this.attributeProblemToConversation();
      if (this.stopOnAcceptance && this.liveRunHere()) void this.stopRun();
      const group = readModelResponses(this.state?.session?.extensions?.["imbra.app:model_responses"]);
      if (group?.command_id === commandId) {
        if (group.status !== "running" && group.status !== "queued") return;
        deadline = Date.now() + 5 * 60_000;
        await new Promise(resolve => setTimeout(resolve, 1_500)); continue;
      }
      const status = this.state?.execution?.status ?? "";
      if (subjects.has(this.state?.execution?.run_id) && status !== "" &&
          status !== "running" && status !== "pending") return;
      if (events.some(event => event.event_type === "run.finished" && event.causation_id === commandId && !event.payload["parent_run_id"])) return;
      if (subjects.has(this.state?.execution?.run_id) && ["running", "pending"].includes(status)) {
        // A live, matching run remains stoppable however long its approved budget is.
        deadline = Date.now() + 5 * 60_000;
      }
      if (Date.now() > deadline) {
        // Said rather than silently abandoned. The run may still finish; what has stopped is the
        // watching, and the reader needs to know which.
        this.announce("The answer is not confirmed yet. Incoming messages will continue to appear in their conversation.", true);
        return;
      }
      // Redrawn each pass now that the conversation owns this run, so the reply appears as it streams
      // rather than all at once at the end — or, as happened, not at all.
      // A streamed reply can finish between polls. Wake on this command's final event so
      // Enter after the visible answer sends a follow-up, even before the next timed read.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1_500);
        this.wakeAnswerPoll = () => {
          for (const event of this.live.values()) {
            if (event.event_type === "run.finished" && event.causation_id === commandId && !event.payload["parent_run_id"]) {
              clearTimeout(timer);
              resolve();
              return;
            }
          }
        };
      });
      delete this.wakeAnswerPoll;
    }
  },

  attributeProblemToConversation(): void {
    const next = bindConversationEvents(this.stored, [
      ...(this.state?.event_page?.events ?? []), ...this.live.values(),
    ]);
    if (next === this.stored) return;
    this.stored = next;
    this.persistConversations();
  },

  /**
   * Stop being asked about one tool for the rest of this run.
   *
   * The daemon binds it to the run and clears it when the run ends, so nothing here has to remember
   * a permission or expire one. What this does is say plainly what was granted and for how long,
   * because a permission somebody cannot see they gave is one they cannot take back.
   */
  async standApproval(approval: ApprovalRequest, tool: string): Promise<void> {
    this.busy(true);
    try {
      await this.gateway.submitCommand({
        schema_version: "1.0.0",
        command_id: identifier("command"),
        client_request_id: identifier("web"),
        idempotency_key: `approval.stand:${approval.command_id}:${tool}`,
        command_type: "approval.stand",
        target_id: approval.command_id,
        scope: this.state.session.authority.writable_scopes[0] ?? "",
        payload: { run_id: approval.command_id, tools: [tool] },
        authority: this.state.session.authority,
        issued_at: nowRFC3339(),
        deadline: new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
        expected_revision: this.state.program.revision,
        extensions: { "imbra.app:surface": "web" },
      });
      this.state = await this.gateway.getWorkbench();
      this.render();
      this.announce(`${tool}s in this workspace will not be asked about again until this run ends.`);
    } catch (error) {
      this.announce(errorMessage(error, "That could not be granted."), true);
    } finally {
      this.busy(false);
    }
  },

  /** Imported records retain their own warnings; live submission state stays intact. */
  renderSubmissionNotices(this: WorkbenchApp, imported = this.researchRecordLoader?.hasRecord() === true): void {
    const failedSubmission = submissionNotice(this.state?.session?.extensions?.["imbra.app:submission"]);
    for (const id of ["panel-research", "panel-activity"]) {
      const panel = this.root.querySelector<HTMLElement>(`#${id}`);
      if (!panel) continue;
      let notice = panel.querySelector<HTMLElement>(".submission-notice");
      if (failedSubmission && !notice) {
        notice = element("p", undefined, "submission-notice"); notice.setAttribute("role", "status"); panel.prepend(notice);
      }
      if (notice) { notice.hidden = failedSubmission === null || (id === "panel-research" && imported); if (notice.textContent !== failedSubmission) notice.textContent = failedSubmission; }
    }
  },
});
