/**
 * Two standing choices a conversation carries: who answers it, and how much it asks before acting.
 *
 * Both are per-conversation with a settings-wide default behind them, because they are not properties
 * of the product — they are properties of the work. A conversation that is reading a survey and
 * writing notes wants the cheap model and wants to stop being asked about every file it writes; the
 * one that is about to spend real money on a remote model and touch things outside the workspace wants
 * neither. Making that a single global switch means whichever way it is set is wrong for half the
 * conversations open at the time.
 *
 * The arithmetic is here rather than in the view for the reason `post-actions.ts` gives: these are
 * decisions about what gets sent to a daemon that can spend money and change files, and a decision
 * like that should be checkable without a browser.
 *
 * **What this file will not do is decide an approval.** The client cannot authorize itself — that is
 * the rule the whole approval model rests on. What an approval mode does is ask the daemon, in
 * advance and in writing, to stop asking about one named tool for the duration of one run. The daemon
 * decides, the daemon refuses anything reaching outside the workspace, and every action allowed that
 * way is still recorded with the grant named on the record. A permission mode that made actions stop
 * appearing in the log would be worse than no permission mode.
 */

import { t } from "./i18n.js";
export class ChatPolicyError extends Error {}

/* --------------------------------------------------------------------------- who answers */

/**
 * Which model a conversation asks for.
 *
 * Two of these name a *rule* rather than a model, and that is the point: `cheapest` and `fastest` ask
 * the runtime to order the models that could actually do the job and take the first. Naming a model
 * instead pins it, and the daemon refuses a name it cannot serve rather than quietly running the
 * default — so a typo is reported instead of being answered by something else.
 */
export type ModelChoice =
  | { kind: "cheapest" }
  | { kind: "fastest" }
  | { kind: "local" }
  | { kind: "named"; model: string };

export const CHEAPEST: ModelChoice = { kind: "cheapest" };

/**
 * The default, and why it is this one.
 *
 * Cheapest, because the alternative defaults are all worse in the same way: pinning a model makes
 * every conversation cost whatever that model costs whether or not the question needed it, and
 * "fastest" optimises the one axis nobody is billed for. Cheapest is not "the weakest model" — the
 * runtime orders only the models *qualified* for the objective and takes the cheapest of those, so a
 * question that needs to see a picture is not handed to a model that cannot.
 */
export const DEFAULT_MODEL_CHOICE: ModelChoice = CHEAPEST;

/**
 * What a choice looks like in storage — and it is the picker's own vocabulary, deliberately.
 *
 * `cheap`, `fast`, `local-only` and a bare model name are what `#route-pick` already puts on
 * `chosenModel` and what the submit path already turns into `route`, `must_stay_local` and `model`.
 * Inventing a second spelling here would mean two vocabularies for one idea and a translation between
 * them — which is exactly the shape of the bug that left `@fast` going out as `model=fast` for
 * months, because one side was special-cased and the other was not.
 */
export function encodeModelChoice(choice: ModelChoice): string {
  switch (choice.kind) {
    case "cheapest": return "cheap";
    case "fastest": return "fast";
    case "local": return "local-only";
    case "named": return choice.model;
  }
}

/**
 * Read a stored choice, falling back rather than throwing.
 *
 * A conversation whose model preference cannot be parsed should open on the default, not refuse to
 * open. The only thing that must not happen is a malformed value being passed through to the daemon
 * as a model name.
 */
export function decodeModelChoice(value: unknown): ModelChoice {
  if (typeof value !== "string") return DEFAULT_MODEL_CHOICE;
  const text = value.trim();
  if (text === "cheap" || text === "cheapest") return CHEAPEST;
  if (text === "fast" || text === "fastest") return { kind: "fastest" };
  if (text === "local-only") return { kind: "local" };
  // A name has to look like one. Anything else is a corrupted record, and passing it on would have
  // the daemon refuse a model nobody chose.
  if (/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,127}$/.test(text)) return { kind: "named", model: text };
  return DEFAULT_MODEL_CHOICE;
}

/**
 * The routing fields for a `problem.submit` payload.
 *
 * Returned as a fragment to spread, matching how the rest of that payload is built, and deliberately
 * *empty* for nothing-chosen rather than carrying an explicit null. The daemon reads `route` and
 * `model`; a key present with a null value is not the same as an absent key, and this payload has
 * already lost three fields to being set somewhere and never read out.
 */
export function routingFor(
  choice: ModelChoice,
): { route?: "cheap" | "fast"; model?: string; must_stay_local?: true } {
  switch (choice.kind) {
    case "cheapest": return { route: "cheap" };
    case "fastest": return { route: "fast" };
    // Locality is a constraint, not a target: the runtime still chooses, inside it. Sending it as a
    // model name would ask the daemon to run a model called "local-only".
    case "local": return { must_stay_local: true };
    case "named": return { model: choice.model };
  }
}

/** What the control says, so the reader knows what they picked without opening settings. */
export function modelLabel(choice: ModelChoice): string {
  switch (choice.kind) {
    case "cheapest": return "Cheapest that works";
    case "fastest": return "Fastest that works";
    case "local": return "Only models on this machine";
    case "named": return choice.model;
  }
}

export function modelDetail(choice: ModelChoice): string {
  switch (choice.kind) {
    case "cheapest":
      return t("chat.theRuntimeListsTheModels2");
    case "fastest":
      return t("chat.theRuntimeListsTheModels");
    case "local":
      return t("chat.nothingLeavesThisMachineThe");
    case "named":
      return t("chat.everyQuestionInThisConversation", { model: choice.model });
  }
}

/* ------------------------------------------------------------------------ how much it asks */

/**
 * How much a conversation asks before it acts.
 *
 * The three differ only in *when* the standing grant is asked for, which is the only lever a client
 * actually has. None of them turns the gate off, and none of them can: the daemon refuses to stand a
 * grant for anything that reaches outside the workspace, so a subprocess is asked about every time in
 * all three modes, however tedious that is.
 */
export type ApprovalMode = "manual" | "auto" | "bypass";

export const DEFAULT_APPROVAL_MODE: ApprovalMode = "manual";

export function decodeApprovalMode(value: unknown): ApprovalMode {
  return value === "auto" || value === "bypass" || value === "manual" ? value : DEFAULT_APPROVAL_MODE;
}

/**
 * The one tool a standing grant can name.
 *
 * `write` and nothing else, mirroring `standingTool` in `interaction-model.ts` and the daemon's own
 * refusal. Written as a list because the command takes one, not because a second is expected — and if
 * a second ever becomes standable, it becomes standable here and in the daemon together or not at all.
 */
export const STANDABLE_TOOLS: readonly string[] = ["write"];

export interface ApprovalBehaviour {
  /** Ask for the standing grant as soon as the run starts, before anything has been requested. */
  standAtStart: boolean;
  /** Ask for it the first time a standable request arrives, so the reader is asked exactly once. */
  standOnFirstRequest: boolean;
  /** One line under the control saying what this does. */
  says: string;
}

export function behaviourFor(mode: ApprovalMode): ApprovalBehaviour {
  switch (mode) {
    case "manual":
      return {
        standAtStart: false,
        standOnFirstRequest: false,
        says: "Every consequential step asks first.",
      };
    case "auto":
      return {
        standAtStart: false,
        standOnFirstRequest: true,
        says: "Asks once per run about writing files, then stops asking. Anything outside the workspace still asks.",
      };
    case "bypass":
      return {
        standAtStart: true,
        standOnFirstRequest: false,
        says: "Never asks about writing files. Anything outside the workspace still asks, every time.",
      };
  }
}

export function approvalLabel(mode: ApprovalMode): string {
  switch (mode) {
    case "manual": return t("chat.approveEachStep");
    case "auto": return t("chat.autoApprove");
    case "bypass": return t("chat.bypassApprovals");
  }
}

/**
 * What no mode can do, said once and in one place so every surface says the same thing.
 *
 * Offered to the view as a caveat rather than buried, because "bypass approvals" reads as *bypass all
 * approvals*, and somebody who believes that is somebody who will leave a run unattended expecting it
 * to finish. It will stop and wait the first time it needs a subprocess.
 */
export const ALWAYS_ASKS =
  "No mode skips an approval that reaches outside this workspace — the daemon refuses to grant one " +
  "in advance. Every action allowed by a standing grant is still recorded, with the grant named on it.";

/**
 * Whether a mode can be offered at all, and why not.
 *
 * A standing grant is bound to a run, so the modes that use one need a run to bind to. Asking for a
 * grant with no run is refused by the daemon with "Nothing is running" — and an option that produces
 * an error the moment it is chosen is worse than an option that is visibly unavailable.
 */
export interface ModeAvailability {
  available: boolean;
  because?: string;
}

export function availabilityFor(mode: ApprovalMode, hasRunIdentity: boolean): ModeAvailability {
  if (mode === "manual" || hasRunIdentity) return { available: true };
  return {
    available: false,
    because:
      "This needs a run to attach the grant to. It will apply to the next question asked in this conversation.",
  };
}

/**
 * The `approval.stand` payload for a run, or null when this mode asks for nothing.
 *
 * Null rather than an empty payload: "grant nothing" and "do not send a command" are different, and
 * sending the command with an empty tool list is refused by the daemon with "Say which tools to stop
 * asking about."
 */
export function standPayloadFor(
  mode: ApprovalMode,
  runID: string,
  moment: "run-start" | "first-request",
): { run_id: string; tools: readonly string[] } | null {
  if (runID.trim() === "") return null;
  const behaviour = behaviourFor(mode);
  const wanted = moment === "run-start" ? behaviour.standAtStart : behaviour.standOnFirstRequest;
  return wanted ? { run_id: runID.trim(), tools: STANDABLE_TOOLS } : null;
}

/* ---------------------------------------------------------------- what an answer may draw on */

/**
 * What a conversation's messages may draw on besides themselves.
 *
 * `all`, the default, is everything the workspace can reach: its knowledge store — every kind of file
 * it has read, pictures, recordings and tables included, found by words and by meaning — and the other
 * stores connected in Resources, beside the conversation and whatever is attached. `none` is the
 * conversation and the attachments alone: the daemon adds nothing from any store and does not hand the
 * model one to search. Each reply's context receipt says what was drawn on. Choosing particular stores
 * is to come as a third kind of value, which is why this is not a switch.
 */
export type KnowledgeScope = "all" | "none";

export const DEFAULT_KNOWLEDGE_SCOPE: KnowledgeScope = "all";

export function decodeKnowledgeScope(value: unknown): KnowledgeScope {
  return value === "none" ? "none" : DEFAULT_KNOWLEDGE_SCOPE;
}

/**
 * The `problem.submit` fragment: empty for everything, which is what the daemon does unasked, and
 * `knowledge_scope: "none"` when it was narrowed. A daemon that does not know a value refuses it.
 */
export function knowledgeFor(scope: KnowledgeScope): { knowledge_scope?: "none" } {
  return scope === "none" ? { knowledge_scope: "none" } : {};
}

export function knowledgeLabel(scope: KnowledgeScope): string {
  return scope === "none" ? t("shell.noKnowledge") : t("shell.allKnowledge");
}

export function knowledgeDetail(scope: KnowledgeScope): string {
  return scope === "none" ? t("shell.noKnowledgeSays") : t("shell.allKnowledgeSays");
}

/* ------------------------------------------------------------------- resolving the two together */

export interface ChatPolicy {
  model: ModelChoice;
  approval: ApprovalMode;
  /** No settings default behind it yet: a conversation that never chose draws on everything. */
  knowledge: KnowledgeScope;
  /** True when this conversation is following the settings default rather than its own choice. */
  modelInherited: boolean;
  approvalInherited: boolean;
}

export interface PolicyDefaults {
  model: ModelChoice;
  approval: ApprovalMode;
}

/**
 * What a conversation actually uses, given its own choice and the settings default.
 *
 * Inheritance is tracked rather than collapsed so the control can say "Cheapest that works
 * (default)". A reader who cannot tell an inherited value from a chosen one cannot tell what
 * changing the default will do, which is how somebody changes a global setting and is surprised by
 * which conversations moved.
 */
export function resolvePolicy(
  conversation: { model?: unknown; approvalMode?: unknown; knowledge?: unknown } | null | undefined,
  defaults: PolicyDefaults,
): ChatPolicy {
  const hasModel = typeof conversation?.model === "string" && conversation.model !== "";
  const hasApproval =
    conversation?.approvalMode === "manual" ||
    conversation?.approvalMode === "auto" ||
    conversation?.approvalMode === "bypass";
  return {
    model: hasModel ? decodeModelChoice(conversation?.model) : defaults.model,
    approval: hasApproval ? decodeApprovalMode(conversation?.approvalMode) : defaults.approval,
    knowledge: decodeKnowledgeScope(conversation?.knowledge),
    modelInherited: !hasModel,
    approvalInherited: !hasApproval,
  };
}
