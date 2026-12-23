import { CARRIED_FILES, filesForMessage } from "../conversation-files.js";
import { skillChoices, skillReferences } from "../team-skills.js";
import { leadingSkill, mountSkillCompletion } from "../skill-completion.js";
import { count } from "../presentation.js";
import { applyTaskStarter, type TaskStarter } from "../task-starters.js";
import { GatewayError } from "../gateway.js";
import { nameOf, attachedPaths } from "../attachments.js";
import { LOCAL_ONLY } from "../routing-line.js";
import { parseAddress, routeByDescription } from "../space-model.js";
import { parseRequest } from "../request-parameters.js";
import { activeMention, applyCompletion } from "../completion.js";
import {
  EMPTY,
  keyFor,
  moveSelection,
  announceActive,
  renderCompletions,
  scrollActiveIntoView,
  stateFor,
} from "../completion-view.js";
import { addressHint, resolveAddress, type Addressable } from "../addressing.js";
import { upsert } from "../conversation-store.js";
import { lastAsked } from "../transcript-archive.js";
import { validateModelTargets } from "../model-comparison.js";
import { pictureModels, readModelRoster } from "../model-roster.js";
import { runControlView } from "../run-control.js";
import { parsePlanLine } from "../plan-chat.js";
import { taskRequest } from "./local-tasks.js";
import { settingIntent } from "../security-intent.js";
import { chatCommand, commandHelp } from "../chat-commands.js";
import { t } from "../i18n.js";
import { holdsShortcutKey, isMacPlatform } from "../shortcut-keys.js";
import { install } from "./core.js";
import { nowRFC3339, identifier, forget, errorMessage, ROUTING_MODES } from "./support.js";

/*
 * The composer: typing, sending, completion, chat commands and goals, and offering text to it
 * from elsewhere in the app.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    bindComposer(): void;
    handleChatCommand(text: string): boolean;
    goalNow(): string | null;
    sendGoal(text: string | null): Promise<void>;
    offerToComposer(text: string, ready: string): boolean;
    startTask(starter: TaskStarter): void;
    basePlaceholder(): string;
    restoreDraft(text: string, conversationId?: string | null): void;
  }
}

install({
  bindComposer(): void {
    const form = this.root.querySelector<HTMLFormElement>("#messenger-composer");
    const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
    const hint = this.root.querySelector<HTMLElement>("#messenger-hint");
    const box = this.root.querySelector<HTMLElement>("#completion-box");
    if (!form || !input) return;
    input.spellcheck = true;
    const skillBox = this.root.querySelector<HTMLElement>("#skill-completion-box"), skillChips = this.root.querySelector<HTMLElement>("#composer-skills");
    if (skillBox && skillChips) this.skillComposer = mountSkillCompletion(input, skillBox, skillChips, {
      catalog: () => ({ skills: skillChoices(this.teamSkills), state: this.teamSkills ? "ready" : "error", error: this.teamSkillsIssue }),
      changed: () => { resize(); updateHint(); this.showRoute(); },
      library: () => { this.showView("knowledge"); this.teamSkillsView?.openSkills(); },
      retry: () => { void this.refresh(true); },
    });

    // Remember a typed mention even before discovery has supplied matching candidates.
    // Escape, blur, or selecting an option cancels that request.
    let completionRequested = false;
    const closeCompletions = (): void => {
      completionRequested = false;
      this.skillComposer?.close();
      this.completion = EMPTY;
      if (box) renderCompletions(box, this.completion, this.addressable);
      input.setAttribute("aria-expanded", "false");
      announceActive(input, this.completion);
    };

    const openCompletions = (preserveSelection = false): void => {
      if ((this.openTasks && taskRequest(input.value)) || settingIntent(input.value)?.explicit) return closeCompletions();
      if (this.skillComposer?.update(preserveSelection)) { this.completion = EMPTY; completionRequested = false; if (box) renderCompletions(box, EMPTY, this.addressable); return; }
      if (!box) return;
      input.setAttribute("aria-controls", "completion-box");
      // Explicit @ addressing is available in both views. Simple mode hides passive model controls,
      // but typing a mention is a request to choose who answers.
      const mention = activeMention(input.value, input.selectionStart ?? input.value.length);
      if (!mention) return closeCompletions();
      completionRequested = true;
      const previous = preserveSelection && this.completion.open
        ? this.completion.candidates[this.completion.active] : undefined;
      this.completion = stateFor(mention.query, this.addressable);
      if (previous) {
        const active = this.completion.candidates.findIndex((candidate) =>
          candidate.id === previous.id && candidate.source === previous.source);
        if (active >= 0) this.completion = { ...this.completion, active };
      }
      renderCompletions(box, this.completion, this.addressable);
      input.setAttribute("aria-expanded", String(this.completion.open));
      announceActive(input, this.completion);
    };
    this.refreshComposerCompletions = () => {
      if (completionRequested) openCompletions(true);
    };

    const choose = (index: number): void => {
      const candidate = this.completion.candidates[index];
      const mention = activeMention(input.value, input.selectionStart ?? input.value.length);
      if (!candidate || !mention || !box) return;
      const row = box.querySelector<HTMLElement>(`[data-index="${index}"]`);
      const next = applyCompletion(input.value, mention, candidate, row?.dataset["insertion"]);
      this.managedAgentSelection = candidate.agentRevision === undefined ? null : { id: candidate.id, revision: candidate.agentRevision };
      this.mentionedImageModel = candidate.modelOperation === "image_generation" ? candidate.id : null;
      input.value = next.text;
      input.setSelectionRange(next.caret, next.caret);
      closeCompletions();
      resize();
      updateHint();
      this.showRoute();
      input.focus();
    };

    box?.addEventListener("mousedown", (event) => {
      // mousedown rather than click: the textarea loses focus on mouseup, and a blur handler that
      // closed the box first would make the click land on nothing.
      const row = (event.target as HTMLElement).closest<HTMLElement>("[data-index]");
      if (!row) return;
      event.preventDefault();
      choose(Number(row.dataset["index"]));
    });

    const resize = (): void => {
      // Grows with the message up to the height the stylesheet caps, then scrolls. A fixed one-line box
      // hides a long message from the person writing it.
      input.style.height = "auto";
      input.style.height = `${Math.max(44, Math.min(140, input.scrollHeight))}px`;
    };

    const updateHint = (): void => {
      if (!hint) return;
      const text = input.value.trim();
      if (!text) {
        hint.textContent = "";
        return;
      }
      if (this.durableChat?.enabled()) { hint.textContent = ""; return; }
      const roster = this.roster();
      /*
       * Said, not done. A line that addresses the plan is carried out when it is sent, in the submit
       * handler below — this only tells the reader that Enter will change the plan rather than ask
       * anyone anything.
       *
       * The edit itself used to run here, and this runs on every keystroke: typing "Plan a field"
       * opened a project called "a" as the space after "a" went in, and typing "remove the task fuse"
       * removed "fetch the DEM" as soon as the "f" did — then emptied the box and forgot the files
       * attached to it. Nothing was pressed.
       */
      if (parsePlanLine(text, this.openProject() !== null) !== null) {
        hint.textContent = t("app.enterChangesThePlanThis");
        return;
      }
      // Resolved against everything addressable, so the hint can say whether this is heading to an
      // agent, to a model on this machine, or to a model on another server before it is sent.
      const resolution = resolveAddress(text, this.addressable as readonly Addressable[]);
      const body = resolution.status === "addressed" ? resolution.body : text;
      const routed = resolution.status === "addressed" ? null : routeByDescription(body, roster);
      const { understood } = parseRequest(text, this.parameters);
      const where = this.experienceMode === "simple" ? "" : addressHint(resolution, routed, this.chosenModel);
      /*
       * How close the box is to its ceiling, once that starts to matter.
       *
       * The textarea caps at 4,000 characters, and a browser enforces that by *silently discarding*
       * whatever comes after it. So somebody pasting a long document into the box loses the end of it
       * with nothing on screen saying so — the same silent loss as a message destroyed by a failed
       * send, arriving through a different door. Said only near the limit, because a character counter
       * on every message is noise for the ninety-nine that never approach it.
       */
      const cap = input.maxLength;
      const room = cap > 0 && input.value.length > cap * 0.9
        ? t("app.charactersLeftOf", { value: cap - input.value.length, cap })
        : "";
      const base = understood.length > 0 ? t("app.running", { where, join: understood.join(", ") }) : where;
      hint.textContent = `${base}${room}`;
    };

    // A paste larger than the box holds. The browser keeps the first 4,000 characters and throws the
    // rest away without a word, so this says what happened — somebody who has just lost the second half
    // of what they pasted needs to know before they press Send, not after an answer arrives about half
    // a document.
    input.addEventListener("paste", (event) => {
      const pasted = (event as ClipboardEvent).clipboardData?.getData("text") ?? "";
      const cap = input.maxLength;
      if (cap <= 0 || pasted === "") return;
      const selected = (input.selectionEnd ?? 0) - (input.selectionStart ?? 0);
      const room = cap - input.value.length + selected;
      if (pasted.length > room) {
        this.announce(
          `That paste is longer than this box holds, so ${pasted.length - Math.max(room, 0)} characters were left out.`,
          true,
        );
      }
    });


    input.addEventListener("input", () => {
      const addressed = resolveAddress(input.value, this.addressable);
      if (this.managedAgentSelection && (addressed.status !== "addressed" || addressed.target.id !== this.managedAgentSelection.id)) this.managedAgentSelection = null;
      resize();
      openCompletions();
      updateHint();
      // Typing `@someone` changes who answers, so the line follows the words rather than sitting
      // there contradicting them.
      this.showRoute();
    });
    input.addEventListener("click", () => openCompletions());
    input.addEventListener("keyup", event => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) openCompletions(true); });
    input.addEventListener("blur", () => closeCompletions());

    input.addEventListener("keydown", (event) => {
      // Enter commits an IME character before it can select a mention or send a message.
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (this.skillComposer?.keydown(event)) return;
      if (event.key === "Escape" && completionRequested) {
        event.preventDefault();
        closeCompletions();
        return;
      }
      // The box owns these keys while it is open. Enter selecting rather than sending is the whole
      // contract: a list that appears over the send key and then lets Enter send is worse than none,
      // because the first time it happens the message goes somewhere nobody chose.
      if (this.completion.open && box) {
        const key = keyFor(event);
        if (key === "down" || key === "up") {
          event.preventDefault();
          this.completion = moveSelection(this.completion, key === "down" ? 1 : -1);
          renderCompletions(box, this.completion, this.addressable);
          announceActive(input, this.completion);
          scrollActiveIntoView(box, this.completion);
          return;
        }
        if (key === "select") {
          event.preventDefault();
          choose(this.completion.active);
          return;
        }
        if (key === "dismiss") {
          event.preventDefault();
          closeCompletions();
          return;
        }
      }
      /*
       * Escape stops the run.
       *
       * The key every harness stops on, and the composer is where a hand already is while a run is
       * going — it is disabled for typing, so the key is free and reaching for the mouse to stop
       * something is the wrong shape of action for the moment.
       *
       * Only while something is running. Escape on an idle composer belongs to whatever else wants it
       * (the completion list above claims it first, and closes), and a key that silently does nothing
       * most of the time is one nobody trusts when it matters.
       */
      if (event.key === "Escape" && (this.sending || this.durableChat?.model.activeJob || this.liveRunHere())) {
        event.preventDefault();
        const stopper = this.root.querySelector<HTMLButtonElement>("#messenger-stop");
        if (stopper && !stopper.disabled) stopper.click();
        return;
      }
      // Mentions and skills get first choice of Enter. Shift+Enter always inserts a new line.
      if (event.key !== "Enter" || event.shiftKey) return;
      if (this.workspaceLayout?.sendShortcut === "modifier" && (event.altKey || !holdsShortcutKey(event, isMacPlatform()))) return;
      event.preventDefault();
      // Dispatched rather than `requestSubmit()`. That method routes through the form's default submit
      // button and declines silently when it is disabled — which `busy()` does on every background
      // re-read. The result was an Enter key that consumed the keystroke (no newline appeared) and sent
      // nothing, so a person who only ever presses Enter concluded the app did not work at all.
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    let readingFolder = false;
    const submitComposer = (event?: Event, localContext?: string): void => {
      event?.preventDefault();
      if (readingFolder || this.root.querySelector("#security-dialog")) return;
      if (this.openTasks && taskRequest(input.value) && !this.attachments?.length) {
        this.openTasks(input);
        return;
      }
      const intent = settingIntent(input.value);
      if (intent && (intent.explicit || (!this.attachments?.length && !this.durableChat?.enabled()))) {
        this.reviewSecurity(intent, input);
        return;
      }
      /*
       * While a run is going, the box talks to it.
       *
       * Enter used to do nothing at all until the run ended, so a correction had to wait for the model
       * to finish answering the question it had wrong. It now goes to the run and reaches the model with
       * its next request. Only in the conversation the run belongs to: a line typed into another one is
       * not meant for it, and is said to be waiting rather than silently swallowed.
       */
      const running = this.liveRunHere();
      if (this.sending || running) {
        // One at a time while the message is still on its way: the first press is already carrying it,
        // and the Send button says "Sending…" rather than looking dead.
        if (this.sending && !this.runAccepted) return;
        if (this.teamExecution?.enabled()) { this.announce(t("teamrun.newQuestionOnly"), true); return; }
        const said = input.value.trim();
        if (said === "") return;
        // A line to the plan or a chat command never leaves this window, so a run elsewhere is no
        // reason to refuse it: "task: fetch the DEM" typed while another chat's question runs is kept.
        if (this.handleChatCommand(said) || (!this.durableChat?.enabled() && this.handlePlanLine(said))) {
          input.value = "";
          resize();
          updateHint();
          input.focus();
          return;
        }
        if (!running) {
          this.announce(this.sending && this.sendingIn !== this.activeConversation ? t("app.anotherConversationIsRunning") : t("app.thisRunIsFinishing"), true);
          return;
        }
        const view = runControlView(running, { mine: true, submitting: false, requested: this.pauseRequested ?? null });
        if (view.send === "blocked") { this.announce(view.blockedBecause ?? t("app.thisRunIsFinishing"), true); return; }
        void this.steer(running, said);
        return;
      }
      // A skill typed in full at the start and sent is the skill chosen; see `leadingSkill`.
      const named = this.skillComposer && this.teamSkills ? leadingSkill(input.value, skillChoices(this.teamSkills)) : null;
      if (named && this.skillComposer?.add(named.skill)) input.value = named.text;
      const text = input.value.trim();
      const selectedSkills = this.skillComposer?.selection() ?? [];
      const skillIssue = this.skillComposer?.validate();
      if (skillIssue) { this.announce(skillIssue, true); return; }
      if (selectedSkills.length && this.durableChat?.enabled()) { this.announce(t("chat.sharedChatNoSkills"), true); return; }
      /*
       * A line that addresses the plan never becomes a Problem.
       *
       * Asking a model to add a task would spend a whole run on a string operation, and would take
       * minutes to do what the client can do at once. Declining is the common case — with no project
       * open only `plan:` means anything — so an ordinary question falls straight through.
       *
       * Ahead of the attachment checks because an edit carries no files, and the files stay where they
       * are: they were attached for a question, and changing the plan is not a reason to throw them
       * away. Not in the durable chat, which has its own send and never took plan lines.
       */
      /*
       * A command is not a question, and must not cost a run.
       *
       * `/goal …` changes what this workspace is for. Sending it as a message would spend a model on a
       * string operation and put "remember this" in the transcript as though somebody had asked it.
       */
      if (text !== "" && this.handleChatCommand(text)) {
        input.value = "";
        resize();
        updateHint();
        input.focus();
        return;
      }
      if (text !== "" && selectedSkills.length === 0 && !this.teamExecution?.enabled() && !this.durableChat?.enabled() && this.handlePlanLine(text)) {
        input.value = "";
        resize();
        updateHint();
        input.focus();
        return;
      }
      if (this.pendingImports > 0 || this.attachments.some((file) => file.state === "reading")) {
        // Sent for them as soon as the last file is read, rather than asking for a second press: the
        // press already said "send this", and a draft that waits until somebody notices is a draft lost.
        this.sendWhenRead = true;
        this.announce(t("chat.filesStillBeingRead"));
        return;
      }
      this.sendWhenRead = false;
      if (this.attachments.some((file) => file.state !== "ready")) {
        this.announce(t("chat.attachmentUnreadable"), true);
        return;
      }
      // An attachment alone is a message: somebody who drops a report and presses Send is asking about
      // the report, and refusing that would be refusing the one thing the chip is for.
      if (!text && !this.attachments.some((a) => a.state === "ready") && !this.durableChat?.model.source) return;
      if (this.durableChat?.enabled() && this.teamExecution?.enabled()) { this.announce(t("teamrun.sharedUnsupported"), true); return; }
      if (this.durableChat?.enabled()) {
        closeCompletions();
        void this.durableChat.send(text, this.attachments.length > 0);
        return;
      }
      const resolution = resolveAddress(text, this.addressable as readonly Addressable[]);
      if (resolution.status === "unknown" && text.startsWith("@")) {
        this.announce(t("chat.participantUnavailable"), true);
        input.focus();
        return;
      }
      // Keep the draft and report connectivity before checking a possibly absent catalog.
      if (!this.connected) {
        this.announce(t("chat.notConnectedNotSent"), true);
        return;
      }
      const folder = this.localFolders?.get(this.activeConversation);
      if (folder && localContext === undefined && this.root.dataset["localFolder"] === "true") {
        const origin = this.activeConversation;
        const mode = this.approvalMode, model = this.chosenModel;
        readingFolder = true;
        void this.folderContext(folder, text).then(context => {
          if (context === null) return;
          if (this.sending || this.liveRunHere() || origin !== this.activeConversation ||
              text !== input.value.trim() || model !== this.chosenModel || mode !== this.approvalMode ||
              this.localFolders?.get(origin) !== folder) {
            this.announce(t("settings.approvalStale"), true);
            return;
          }
          readingFolder = false;
          submitComposer(undefined, context);
        }).catch(error => this.announce(errorMessage(error, t("settings.folderFailed")), true))
          .finally(() => { readingFolder = false; });
        return;
      }
      const body = resolution.status === "addressed" ? resolution.body : parseAddress(text, this.roster()).body;
      // Expressed as the very fields the typed form submits, so a message and a form entry reach the
      // platform through one path. A second command shape for "the chat one" would be a second set of
      // defaults to keep in step, and they would drift.
      // Configuration, overridden by anything the sentence said. Neither is a form the person had to
      // fill in before they could ask for anything.
      const { parameters } = parseRequest(text, this.parameters);
      const form = new FormData();
      try { form.set("execution_environment", JSON.stringify(this.questionExecutionRequest())); }
      catch (error) { this.announce(error instanceof Error ? error.message : "Choose an execution environment."); return; }
      // Whatever is attached is named in the message, because that is what makes it answerable: the
      // passages are in the store under these names, and "summarise this" with nothing else to go on
      // gives a model no way to know which "this" was meant.
      form.set("objective", body);
      if (selectedSkills.length) form.set("skills", JSON.stringify(skillReferences(selectedSkills)));
      // The attachments travel as paths, so the runtime supplies those passages whether or not they
      // share words with the question. Weaving the names into the message instead made a model asked
      // about a dropped folder go hunting for a file by that name and report having no content from it.
      const conversation = this.stored.conversations.find(c => c.id === this.activeConversation);
      const files = filesForMessage(conversation?.attachmentPaths, attachedPaths(this.attachments));
      const attached = files.send;
      if (attached.length > 0) form.set("attachments", JSON.stringify(attached));
      form.set("wall_seconds", String(parameters.wallSeconds));
      /*
       * What was addressed decides which field carries it, and the three are not interchangeable.
       *
       * A routing mode is an instruction the runtime acts on; a persona is a role the daemon validates
       * and narrows authority by; a model is a model. This was a chain that special-cased `cheap` and
       * ended "any other name is a model" — true when only models were addressable, and false twice
       * since. `@fast` went out as `model=fast` and came back "404 model 'fast' not found", and every
       * persona would have done the same the moment the roster was published.
       *
       * Read off the target rather than off its name, so adding a role or a mode does not require
       * remembering this line.
       */
      if (resolution.status === "addressed" && ROUTING_MODES.has(resolution.target.id)) {
        form.set("route", resolution.target.id);
      } else if (resolution.status === "addressed" && resolution.target.kind === "agent" && resolution.target.source === "agent" && this.addressable.some(a => a.id === resolution.target.id && a.source === resolution.target.source && a.agentRevision !== undefined)) {
        const agent = this.teamSkills?.agents.find(a => a.agent_id === resolution.target.id);
        const revision = this.managedAgentSelection?.id === agent?.agent_id ? this.managedAgentSelection!.revision : agent?.revision;
        if (!agent?.enabled || revision !== agent.revision) { this.announce(t("chat.agentChangedOrDisabled"), true); return; }
        if (attached.length) { this.announce(t("chat.agentNoAttachments"), true); return; }
        form.set("agent_id", agent.agent_id); form.set("agent_revision", String(revision));
      } else if (resolution.status === "addressed" && resolution.target.kind === "agent") {
        // The daemon validates this against its own list and refuses an unknown one, which is why it
        // must not be smuggled through as a model name that would 404 instead.
        form.set("persona", resolution.target.id);
      } else if (resolution.status === "addressed") {
        // Parsing the address off the message and then not sending it meant eight of the nine names
        // the completion list offered did nothing: the question ran on the default model and the
        // answer arrived as though the person had been heard.
        form.set("model", resolution.target.id);
        if (resolution.target.source === "local" && /^@local:/i.test(text)) form.set("must_stay_local", "on");
      }
      /*
       * Otherwise whatever was picked from the line under the box. A routing mode is an instruction
       * rather than a model name, so it travels as one.
       *
       * As a set rather than a chain of comparisons, because the chain was the bug: `@cheap` was
       * special-cased here and `@fast`, added later, was not — so it fell through to the line below,
       * went out as `model=fast`, and the daemon answered `404 model 'fast' not found`. The daemon has
       * always accepted `route: "fast"` and validated it and dispatched on it; the client never sent
       * it, so one of the two routing modes this app offers had never once worked.
       *
       * It stayed invisible because the failure looked like a model error. It surfaced the moment the
       * routing decision became visible in the transcript: "Answered by fast — you asked for it by
       * name" is the app saying it thought `fast` was somebody's model.
       */
      else if (ROUTING_MODES.has(this.chosenModel ?? "")) form.set("route", this.chosenModel!);
      // Locality is a constraint rather than a target, so it travels as one and the runtime chooses
      // within it. Sending it as a model name would ask the daemon to run a model called "local-only".
      else if (this.chosenModel === LOCAL_ONLY) form.set("must_stay_local", "on");
      else if (this.chosenModel) form.set("model", this.chosenModel);
      // A direct mention or model comparison must not drop the local-only constraint.
      if (this.chosenModel === LOCAL_ONLY || this.root.dataset?.["localText"]) form.set("must_stay_local", "on");
      if (this.root.dataset?.["localText"]) {
        if (resolution.status !== "addressed") {
          const chosen = this.localChoice();
          if (!chosen && this.root.dataset["localFolder"]) { this.announce(t("settings.modelMissing"), true); return; }
          form.delete("route");
          if (chosen) form.set("model", chosen.id);
        }
        if (localContext) form.set("local_context", localContext);
      }
      const comparison = this.selectedModelTargets();
      if (comparison.length) {
        if (resolution.status === "addressed") { this.announce(t("chat.recipientAndModels"), true); return; }
        try { form.set("model_targets", JSON.stringify(validateModelTargets(comparison, this.modelCatalog))); }
        catch (error) { this.announce(error instanceof Error ? error.message : t("chat.chooseCurrentModels"), true); return; }
        form.delete("model"); form.delete("route");
      }
      // What the answer may draw on besides the message, as the Knowledge list under the composer says.
      if (this.knowledgeScope === "none") form.set("knowledge_scope", "none");
      const selectedPolicy = this.stored.conversations.find(c => c.id === this.activeConversation) ?? this.unsavedPolicy;
      const imageIntent = resolution.status === "addressed"
        ? resolution.target.kind === "model" && (this.mentionedImageModel === resolution.target.id || this.addressable.some(candidate => candidate.id === resolution.target.id && candidate.modelOperation === "image_generation") || pictureModels(readModelRoster(this.state?.session?.extensions?.["imbra.app:model_roster"])).includes(resolution.target.id))
        : selectedPolicy?.modelOperation === "image_generation";
      if (imageIntent) {
        if (form.has("skills") || form.has("agent_id") || form.has("persona") || form.has("route")) { this.announce(t("chat.imageNoAgents"), true); return; }
        form.set("model_operation", "image_generation");
      }
      form.set("confidence_target", String(parameters.confidenceTarget));
      if (parameters.requiresEvidence) form.set("requires_evidence", "on");
      /*
       * What was asked just before this, in this conversation.
       *
       * Read here rather than in `submitProblem`, because it has to be read *before* `noteSent` files
       * the message being sent — otherwise the previous question is this one, every message looks like
       * a re-ask of itself, and the runtime would conclude the person is dissatisfied with everything.
       *
       * The daemon cannot work this out. Conversations exist only on this side, and it serves one
       * problem at a time with no memory of the last; so a person rewording a question rather than
       * complaining about the answer was a correction nothing could see.
       */
      const askedBefore = lastAsked(this.archive, this.activeConversation);
      if (askedBefore) form.set("previous_objective", askedBefore);
      let submittedTeam: import("../team-execution-view.js").TeamSubmission | null = null;
      try { submittedTeam = this.teamExecution?.prepare(form) ?? null; }
      catch (error) { this.announce(error instanceof Error ? error.message : t("teamrun.invalidSelection"), true); input.focus(); return; }
      // Cleared optimistically so the composer is ready for the next message, and restored if the send
      // fails: silently keeping text in a box that already looked sent is how a message gets lost.
      if (!comparison.length) input.value = "";
      resize();
      updateHint();
      // Keep attached files until the gateway accepts the request, so a refusal retains the whole draft.
      const submittedAttachments = new Set(this.attachments);
      // The conversation as it was before this message touched it, so a message the daemon refuses can
      // be taken back out of the list rather than leaving a conversation behind that nothing was said in.
      const before = this.stored.conversations.find((c) => c.id === this.activeConversation) ?? null;
      const wasStartingNew = this.startingNew;
      this.startingNew = false;
      const submittedProfile = this.questionExecutionProfile;
      const sentIn = this.noteSent(body);
      if (folder && !before) {
        this.localFolders?.delete(null);
        this.localFolders?.set(sentIn, folder);
      }
      // Shown at once, before the daemon has answered. Sending previously emptied the box and changed
      // nothing else for three seconds — no echo, no spinner, and Send stayed enabled, so an impatient
      // person pressed it again. The echo is provisional and is replaced by the real message when the
      // workbench comes back with it.
      this.pending = { conversationId: sentIn, text: body, at: nowRFC3339() };
      this.sending = true;
      this.runAccepted = false;
      this.sendingIn = sentIn;
      this.inFlightAddress = resolution.status === "addressed" ? { conversationId: sentIn, id: resolution.target.id, kind: resolution.target.kind } : null;
      this.showRoute();
      // Shown only while something is running. A stop control that is always there and mostly does
      // nothing is one nobody reaches for at the moment they need it.
      const stop = this.root.querySelector<HTMLButtonElement>("#messenger-stop");
      if (stop) stop.disabled = false;
      this.renderRunControls();
      const done = (): void => {
        this.sending = false;
        this.runAccepted = false;
        this.sendingIn = null;
        this.pauseRequested = null;
        this.inFlightAddress = null;
        this.showRoute();
        this.returnUndelivered();
        if (stop) stop.disabled = false;
        this.renderRunControls();
      };
      this.renderMessenger();
      let accepted = false;
      void this.submitProblem(form, sentIn)
        .then(async (commandId) => {
          accepted = true;
          this.teamExecution?.accepted(submittedTeam);
          // Clear a one-off choice while retaining the chat's saved policy and any newer selection.
          if (this.activeConversation === sentIn && this.questionExecutionProfile === submittedProfile) {
            this.restoreExecutionEnvironment();
          }
          // Sent. From here the model is working, not the message travelling, and the box adds to it.
          this.runAccepted = true;
          this.renderRunControls();
          if (comparison.length && this.activeConversation === sentIn && input.value === text) { input.value = ""; resize(); updateHint(); }
          if (comparison.length && this.draftTexts?.get(sentIn) === text) this.draftTexts.delete(sentIn);
          this.saveConversationSelection();
          this.skillComposer?.accepted(selectedSkills);
          const conversation = this.stored.conversations.find(c => c.id === sentIn);
          if (conversation) {
            this.stored = upsert(this.stored, { ...conversation, attachmentPaths: files.remember });
            this.persistConversations();
          }
          if (files.forgotten.length > 0) {
            const names = files.forgotten.map(nameOf);
            this.announce(
              `Sent with every attached file. Follow-up questions in this chat carry the newest ${CARRIED_FILES}; ` +
              `${count(names.length, "earlier file")} no longer ${names.length === 1 ? "goes" : "go"} with them: ` +
              `${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}.`,
            );
          }
          for (const held of submittedAttachments) forget(held);
          this.attachments = this.attachments.filter(held => !submittedAttachments.has(held));
          this.renderAttachments();
          // Bound to the conversation this message was sent from — not to whatever happens to be
          // selected, which is what once attached a message to an older conversation and left a
          // permanently-empty decoy at the top of the list.
          await this.awaitAnswer(commandId);
          this.pending = null;
          done();
          await this.refresh();
        })

        .catch((error) => {
          // Restored, because a message that looked sent and was not is a message the person has lost.
          // The box is cleared optimistically so it is ready for the next line; if the send fails the
          // text has to come back, or it is simply destroyed — which is what happened while the daemon
          // was unreachable: the box cleared, the conversation rose to the top as though something had
          // happened, and the words were gone.
          this.pending = null;
          done();
          if (accepted) {
            this.announce(t("chat.acceptedNotRefreshed"), true);
            return;
          }
          /*
           * A refusal is an answer: the daemon replied, and what it replied was no. That message was
           * never said, so the conversation it created — titled after it, risen to the top of the list,
           * showing a transcript that said it predated the app — goes again. Without a reply the
           * outcome is unknown: the request may have landed, and a run that starts must still have a
           * conversation to bind to, so that one stays.
           */
          if (error instanceof GatewayError && error.status >= 400) {
            this.unsend(sentIn, before, wasStartingNew);
            if (folder && !before && !this.stored.conversations.some(c => c.id === sentIn)) {
              const retained = this.localFolders?.get(sentIn);
              this.localFolders?.delete(sentIn);
              if (retained && this.activeConversation === null) this.localFolders?.set(null, retained);
              this.showSecurity();
            }
          }
          /*
           * Put back without taking anything else away. The box stays live while a message is sending,
           * so somebody waiting on a slow send starts the next one — and restoring by assignment
           * replaced that draft with the failed message, which lost the newer of the two instead.
           */
          const target = before === null && !this.stored.conversations.some(c => c.id === sentIn) ? null : sentIn;
          if (this.activeConversation !== target) {
            this.restoreDraft(text, target);
            return;
          }
          const since = input.value.trim();
          input.value = since === "" ? text : comparison.length && input.value === text ? input.value : `${text}\n\n${input.value}`;
          resize();
          updateHint();
          input.focus();
          this.announce(
            `${errorMessage(error, "Sending could not be confirmed.")} ` +
              (since === "" ? "Your draft is back in the box." : "It is back in the box, above what you typed since."),
            true,
          );
        });
    };
    form.addEventListener("submit", submitComposer);
    // Reachable without an event, for a message held until its files were read and for Continue.
    this.submitComposer = () => submitComposer();
  },

  /**
   * A composer line that is a command, handled here rather than sent anywhere.
   *
   * Returns whether it was one. Anything unrecognised is a message — a line beginning with a slash is
   * usually a path, and a composer that refuses sentences is worse than one with no commands at all.
   */
  handleChatCommand(text: string): boolean {
    const command = chatCommand(text);
    if (command === null) return false;
    if (command.kind === "goal.show") {
      const goal = this.goalNow();
      this.announce(goal === null ? `${t("app.goalNone")}\n${commandHelp()}` : t("app.goalNow", { text: goal }));
      return true;
    }
    void this.sendGoal(command.kind === "goal.set" ? command.text : null);
    return true;
  },

  /** The standing goal this workspace holds, as the daemon publishes it. */
  goalNow(): string | null {
    const held = this.state?.session?.extensions?.["imbra.app:goal"];
    const text = held && typeof held === "object" ? (held as { text?: unknown }).text : undefined;
    return typeof text === "string" && text.trim() !== "" ? text : null;
  },

  /**
   * Set or clear the goal, which is a change to the workspace and so goes to the daemon.
   *
   * Never decided here: a client that kept the goal to itself would tell every run nothing, which is
   * exactly the state this replaces.
   */
  async sendGoal(text: string | null): Promise<void> {
    const scope = this.state?.session?.authority?.writable_scopes?.[0];
    if (!scope || !this.connected) { this.announce(t("app.goalNeedsConnection"), true); return; }
    const commandType = text === null ? "goal.clear" : "goal.set";
    const commandID = identifier("command");
    try {
      const receipt = await this.gateway.submitCommand({
        schema_version: "1.0.0", command_id: commandID, client_request_id: identifier("web"),
        idempotency_key: `${commandType}:${commandID}`, command_type: commandType, target_id: "goal", scope,
        payload: text === null ? {} : { text },
        authority: this.state.session.authority, issued_at: nowRFC3339(),
        deadline: new Date(Date.now() + 60_000).toISOString(),
        expected_revision: this.state.program.revision, extensions: { "imbra.app:surface": "web" },
      });
      if (receipt.state !== "accepted") throw new Error(receipt.state);
      this.state = await this.gateway.getWorkbench();
      this.render();
      this.announce(text === null ? t("app.goalCleared") : t("app.goalSet", { text }));
    } catch (error) {
      this.announce(t("app.goalFailed", { message: errorMessage(error, "unknown reason") }), true);
    }
  },

  /**
   * Put words in the composer for somebody to read and send — unless they are already writing.
   *
   * The project panel's "ask to raise this" and a research record's follow-up both assigned straight
   * into the box: a half-written message was replaced by project JSON, and the status line then said
   * the request was ready to send, which is the one moment nobody looks at what went missing. Every
   * other way into the composer — a starter, a context check, a hub's "message" — already keeps a
   * draft, and these two now say the same thing those do.
   */
  offerToComposer(text: string, ready: string): boolean {
    const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
    if (!input) return false;
    this.showView("messenger");
    input.focus();
    /*
     * A draft is what the person has put together, and files attached to it are part of it.
     *
     * Only typed text counted, so with `field-notes.pdf` attached and the box empty, a research
     * follow-up was put beside the attachment, and Send would have sent both as one request.
     */
    if (input.value.trim() !== "" || (this.attachments?.length ?? 0) > 0) {
      this.announce(t("chat.draftKeptNothingInserted"));
      return false;
    }
    input.value = text;
    // So the hint and the route line read the new words rather than describing an empty box.
    input.dispatchEvent(new Event("input", { bubbles: true }));
    this.announce(ready);
    return true;
  },

  startTask(starter: TaskStarter): void {
    const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
    if (!input) return;
    if (!applyTaskStarter(input, starter)) this.announce(t("chat.draftStillHere"));
  },

  basePlaceholder(): string {
    if (this.root?.dataset["localText"]) return t("shell.localPlaceholder");
    return this.experienceMode === "simple" ? t("app.askImbraOrAddYour") : t("app.askForSomethingOrName");
  },

  /** Words that did not go where they were sent, back in the box above whatever was typed since. */
  restoreDraft(text: string, conversationId?: string | null): void {
    if (conversationId === undefined) conversationId = this.activeConversation;
    if (this.activeConversation !== conversationId) {
      const drafts = this.draftTexts ??= new Map();
      const since = drafts.get(conversationId);
      drafts.set(conversationId, since && since !== text ? `${text}\n\n${since}` : text);
      this.saveConversationSelection();
      return;
    }
    const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
    if (!input) return;
    const since = input.value.trim();
    input.value = since === "" ? text : `${text}\n\n${input.value}`;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  },
});
