import { readResearchEvidence, type ResearchEvidence } from "./research-evidence.js";
import { t } from "./i18n.js";
import { heldFor } from "./run-control.js";
import type { ArtifactRef, EventEnvelope } from "@imbra/client-contracts";

export interface InteractionEntry {
  executionLabel?: string;
  eventID: string;
  streamId?: string;
  streamChunks?: Array<[id: string, sequence: number, text: string]>;
  sequence: number;
  revision: number;
  occurredAt: string;
  kind: string;
  summary: string;
  /** Rendered from the full submitted objective, rather than its list preview. */
  completeMessage?: boolean;
  evidenceBrief?: ResearchEvidence;
  researchCheckpoint?: string;
  researchNextAction?: string;
  /** Why the daemon asked again (`reply.corrected`): a refusal, a reply that was no answer at all, a plan that skipped stages, or figures nothing in the run held. */
  correctionKind?: "declined" | "not_an_answer" | "incomplete_plan" | "unfound_figures" | "echoed_note";
  /** The figures, as the first reply wrote them, when that is why. */
  correctionFigures?: string[];
  status: string | null;
  artifacts: ArtifactRef[];
  artifactLabels?: Record<string, string>;
  /** The files a message carried, by path, so the message can show them. */
  files?: string[];
  /** A reader the workspace was taught and that waits on the person's decision. */
  formatProposal?: { id: string; extension: string };
  /** The approval a request line asks for, so the view can tell it is the one a card is showing. */
  approvalId?: string;
  /** The run a request was made in: the request's own subject is the approval (`answeredOnce`). */
  approvalRun?: string;
  /** Where a finished reply's answer begins in its text: what came before, the model wrote before its last tool call (`worked_to`). */
  workedTo?: number;
  /** What a run that ended said it could not do, from `run.finished`'s `limitations`. */
  limitations?: string[];
  /** A streamed turn the model then followed with a tool call: its working, not its answer (`coalesceStreamed`). */
  workingNote?: true;
  /** On a reply restored from a finished run, what the model wrote before its last tool call. */
  working?: string;
  /**
   * What the event is about — the run, for a streamed reply.
   *
   * Carried so consecutive chunks of one answer can be rejoined without merging two different runs'
   * answers into one message.
   */
  subjectId: string | null;
}

const scrub = (value: string): string =>
  value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "�").slice(0, 4_000);

const safeText = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? scrub(value).trim() : null;

/**
 * A streamed chunk, with its edges left alone.
 *
 * The words of a streamed reply arrive as `"The"`, `" capital"`, `" of"` — the spaces live at the
 * *start* of each chunk. Trimming them, as every other field here is trimmed, rejoined the sentence as
 * "ThecapitalofNebraska". A chunk that is nothing but a space is real and must survive; a chunk that is
 * genuinely empty carries nothing and does not.
 */
const safeChunk = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? scrub(value) : null;

/**
 * The marker the delegation composer writes before a piece's own task.
 *
 * A piece with dependencies is handed the upstream results first and its task last, joined by this.
 * Splitting on it is reading a boundary the composer put there on purpose, not guessing at one.
 */
const OWN_TASK = "=== your task ===";

/**
 * What a delegate was actually asked to do, out of everything it was handed.
 *
 * `delegation_start` carries the *composed* prompt, so a dependent piece's task was four thousand
 * characters of upstream output with the real instruction at the end. On the handover line that reads
 * as the delegate having been asked to do whatever the previous one produced.
 *
 * Said rather than silently trimmed: a reader who cannot see that a delegate was given its
 * predecessors' results is missing the thing that makes a decomposition a decomposition.
 */
function declaredTask(task: string): string {
  const at = task.lastIndexOf(OWN_TASK);
  if (at === -1) return scrub(task);
  return `${scrub(task.slice(at + OWN_TASK.length).trim())} (with what it depends on)`;
}

/**
 * The reason for an approval, when it says something the command has not already said.
 *
 * Some requests carry the command itself as their reason, which rendered as "Asked to run: find … —
 * find …": the same sixty characters twice on one line, pushing the part a person is reading off the
 * end of it.
 */
function reasonBeyond(action: unknown, reason: unknown): string {
  if (typeof reason !== "string" || reason.trim() === "") return "";
  const command = typeof action === "string" ? action.trim() : "";
  const said = reason.trim();
  if (said === command || command.startsWith(said) || said.startsWith(command)) return "";
  return ` — ${scrub(said)}`;
}

/**
 * What the router chose, and what it cost, in one line.
 *
 * The cost is stated only when there is one. "about $0.00" beside a model that runs on this machine
 * reads as a rounded-down charge rather than as free, and free is the fact.
 */
/**
 * What the person said of a reply, as a line in the transcript.
 *
 * The daemon records the verdict on the run with the person's own words; shown here so the
 * conversation reads as it happened, and so the buttons under the reply can show which was pressed.
 */
function verdictLine(payload: Record<string, unknown>): string {
  const note = typeof payload["note"] === "string" ? payload["note"].trim() : "";
  /*
   * "You said" only for a verdict the app says was pressed in it. The daemon records `origin: null`
   * for one posted straight to its API, most of which were scripts; an event from before origins were
   * recorded has no field at all and keeps the wording it always had.
   */
  const throughApi = payload["origin"] === null;
  const said = payload["delivered"] === true
    ? t(throughApi ? "chat.verdictRecordedAnswered" : "chat.verdictSaidAnswered")
    : t(throughApi ? "chat.verdictRecordedNotAnswered" : "chat.verdictSaidNotAnswered");
  return note ? `${said} — ${note}` : said;
}

function routingLine(payload: Record<string, unknown>): string {
  const model = String(payload["model"] ?? "").trim();
  const because = typeof payload["because"] === "string" ? payload["because"].trim() : "";
  const cost = typeof payload["estimated_cost"] === "number" && Number.isFinite(payload["estimated_cost"])
    ? payload["estimated_cost"]
    : null;
  // Four decimals, because a request that costs a tenth of a cent is the ordinary case and "$0.00"
  // says nothing about whether it was a tenth or a hundredth.
  const priced = cost !== null && cost > 0 ? `, about $${cost.toFixed(4)}` : "";
  const historicalChecks = /%[^.]*\bchecks?\b/i.test(because);
  const scope = historicalChecks
    ? " Historical routing checks; dataset and evaluation split are not reported. This is not a verification of the current answer."
    : "";
  const sentence = `Using ${scrub(model)}${priced}${because ? ` — ${scrub(because)}` : ""}`;
  return `${sentence}${/[.!?。！？]$/.test(sentence) ? "" : "."}${scope}`;
}

/** Project a typed platform event without exposing provider transcripts. */
/** All three terminal event types can carry an unsuccessful outcome. */
const RUN_ENDED = new Set(["run.finished", "run.stopped", "run.failed"]);

/** Use a fallback for recognized failure states that carry no message. Leave unknown statuses to the generic event handler. */
function outcomeWords(status: string): string | null {
  switch (status) {
    case "failed":
      return "The run stopped without finishing, and did not say why.";
    case "cancelled":
      return "Stopped before it finished.";
    case "insufficient":
      return "The run finished without producing an answer.";
    case "budget_exhausted":
      // The daemon always sends a message for this one, naming the limit and where to change it, and
      // that message is far better than this. Here so that a run which somehow arrives without one
      // still ends visibly rather than leaving the conversation to stop mid-sentence.
      return "The run reached the time limit set for a request.";
    case "unsupported":
      // What the status actually means in the contract: every piece failed. It says nothing about
      // why, so neither does this -- the reasons are on the pieces, and an invented cause here ("this
      // workspace cannot do that") would be wrong every time the cause was a bad command or a model
      // error rather than a missing capability.
      return "Every piece of this failed.";
    default:
      return null;
  }
}

/**
 * Whether an event is a delegated piece that failed or never ran, told in a line of the daemon's own.
 *
 * A skipped piece was not in the conversation at all, and a failed one arrived as whatever text its
 * delegate had written before failing, read as though it were an answer, or as nothing. The daemon
 * now writes each a summary naming the piece and the reason; an older daemon's events have none and
 * read as they always did.
 */
function pieceOutcome(event: EventEnvelope): "failed" | "skipped" | "unfounded" | null {
  if (safeText(event.payload.summary) === null) return null;
  if (event.event_type === "delegation_skipped") return "skipped";
  // A reader that stated what nothing it read holds: it finished, and part of its answer is its own.
  if (event.event_type === "delegation_grounded") return event.payload.ok === false ? "unfounded" : null;
  return event.event_type === "delegation_end" && event.payload.isError === true ? "failed" : null;
}

export function projectInteraction(event: EventEnvelope): InteractionEntry {
  /*
   * A decision, said as a decision.
   *
   * `approval_decided` carries the proposed action under `summary` and the answer under `granted`, and
   * the generic path below reads the first and drops the second — so a denied command appeared in the
   * transcript as a bare command with no verb attached to it, indistinguishable from one that ran.
   * Which way it went is the entire content of the event.
   */
  const unanswered = event.event_type === "approval_unanswered"
    ? `${event.payload.reason === "expired" ? "Expired without a decision" : "Run ended before approval"}: ${scrub(String(event.payload.summary ?? ""))}`
    : null;
  const decided =
    event.event_type === "approval_decided" && typeof event.payload.summary === "string"
      ? `${event.payload.granted === true ? "Allowed" : "Denied"}: ${scrub(event.payload.summary)}`
      : null;
  /* Show the selected model and the routing decision alongside the reply. */
  const routed =
    event.event_type === "model_selected" && typeof event.payload.model === "string"
      ? routingLine(event.payload)
      : null;
  /*
   * What is being asked for, on the line that asks for it.
   *
   * `approval.requested` carries the command under `action` and why it is wanted under `reason`, and
   * none of the four fields the generic path reads. So it fell through to its own event type and was
   * dropped, and the transcript showed a decision — "Denied: find …" — with no record of anybody
   * having been asked. The request is the half a person is answering.
   */
  const asked =
    (event.event_type === "approval.requested" || event.event_type === "approval_requested") && typeof event.payload.action === "string"
      ? `Asked to run: ${scrub(event.payload.action)}${reasonBeyond(event.payload.action, event.payload.reason)}`
      : null;
  // The session already shows approval_unanswered. Keep the gateway's duplicate expiry event in the log only.
  const lapsed = event.event_type === "approval_expired" && typeof event.payload.action === "string" ? event.event_type : null;
  /*
   * Who was handed what, on the line that hands it over.
   *
   * `delegation_start` is in the conversational allow-list and carries `task`, `persona`, `model` and
   * `modelClass` — none of the four fields the generic path reads. So it fell through to its own event
   * type and was dropped, and a decomposed run showed each delegate's *answer* with nothing saying who
   * had been asked or what for. On the app's headline feature, the transcript omitted half of it.
   */
  const handed =
    event.event_type === "delegation_start" && typeof event.payload.task === "string"
      ? `Handed to ${scrub(String(event.payload.persona ?? "a delegate"))}` +
        `${typeof event.payload.model === "string" ? ` on ${scrub(event.payload.model)}` : ""}: ` +
        `${declaredTask(event.payload.task)}`
      : null;
  /* Show a reason for unsuccessful runs. Successful replies already convey the outcome. */
  /* Preserve the reason for falling back when no route satisfies the requested preference. */
  const unrouted =
    event.event_type === "routing.declined" && typeof event.payload.because === "string"
      ? `Asked for "${scrub(String(event.payload.route ?? "that route"))}": ${scrub(event.payload.because)}`
      : null;
  const ended =
    RUN_ENDED.has(event.event_type) &&
    typeof event.payload.status === "string" &&
    event.payload.status !== "satisfied"
      ? safeText(event.payload.message) ?? outcomeWords(event.payload.status)
      : null;
  const objective = event.event_type === "problem.submitted" && typeof event.payload.objective === "string"
    ? event.payload.objective.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "�").slice(0, 200_000) +
      (event.payload.objective.length > 200_000 ? "\n[Message display limit reached.]" : "")
    : null;
  /*
   * What the person said to a run while it worked, in full, as the message it is.
   *
   * It arrives as the text the model was given at that step. Read through the generic path it would
   * have been clipped at 4,000 characters like a status line, when it is a message somebody typed.
   */
  const added = event.event_type === "steered" && typeof event.payload.text === "string"
    ? event.payload.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "�").slice(0, 200_000)
    : null;
  /*
   * A run held and let go, and words that never reached it, said where each happened.
   *
   * A transcript read later otherwise shows a gap of minutes between two steps with no reason, and a
   * message that was typed and never answered with no sign it was never delivered.
   */
  const control = event.event_type === "paused" ? t("chat.runPausedLine")
    : event.event_type === "resumed" ? t("chat.runResumedLine", { held: heldFor(typeof event.payload.heldMs === "number" ? event.payload.heldMs : 0) })
    : event.event_type === "steer_undelivered" && Array.isArray(event.payload.messages) && event.payload.messages.length > 0
      ? t("chat.steerUndeliveredLine", { count: event.payload.messages.length })
      : null;
  // Its summary, which says the piece and the reason, rather than any partial text its delegate left.
  const piece = pieceOutcome(event);
  const pieceLine = piece ? safeText(event.payload.summary) : null;
  const verdict = event.event_type === "feedback.verdict" && typeof event.payload.delivered === "boolean"
    ? verdictLine(event.payload)
    : null;
  // The store's own error, said as what it meant for the answer.
  const unrecalled = event.event_type === "recall_failed" && safeText(event.payload.summary) !== null
    ? t("chat.recallFailedLine", { reason: safeText(event.payload.summary)! })
    : null;
  const summary =
    objective ??
    added ??
    lapsed ??
    verdict ??
    unrecalled ??
    control ??
    unanswered ??
    decided ??
    asked ??
    handed ??
    routed ??
    ended ??
    unrouted ??
    pieceLine ??
    safeText(event.payload.summary) ??
    // `assistant_text` carries the reply under `text`, which nothing here looked at. Every answer the
    // agent ever gave fell through to the fallback below, became the literal string "assistant_text",
    // and was then dropped by `worthShowing` — correctly, since a summary equal to its own event type
    // is the projection reporting that it found nothing. The two safeguards agreed with each other and
    // deleted one whole side of every conversation: the transcript showed the user's prompts and no
    // replies at all.
    (event.event_type === "assistant.completed" && typeof event.payload.text === "string"
      ? event.payload.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "�").slice(0, 200_100)
      : safeChunk(event.payload.text)) ??
    safeText(event.payload.message) ??
    (event.event_type === "problem.submitted" && typeof event.payload.objective === "string"
      ? event.payload.objective.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "�").slice(0, 200_000) +
        (event.payload.objective.length > 200_000 ? "\n[Message display limit reached.]" : "")
      : safeText(event.payload.objective)) ??
    event.event_type;
  const evidenceBrief = event.event_type === "evidence.brief" ? readResearchEvidence(event.payload.brief) : null;
  return {
    ...(evidenceBrief ? { evidenceBrief } : {}),
    ...(event.event_type === "goal.progress" && typeof event.payload.checkpoint === "string" ? { researchCheckpoint: event.payload.checkpoint.slice(0, 4000) } : {}),
    ...(event.event_type === "goal.progress" && typeof event.payload.next_action === "string" ? { researchNextAction: event.payload.next_action.slice(0, 1000) } : {}),
    eventID: event.event_type === "evidence.brief" && event.subject_id ? `${event.subject_id}@evidence` : event.event_id,
    streamId: event.stream_id,
    sequence: event.sequence,
    revision: event.subject_revision,
    occurredAt: event.occurred_at,
    kind: event.event_type,
    summary,
    ...(event.event_type === "reply.corrected" && (event.payload.kind === "not_an_answer" || event.payload.kind === "incomplete_plan" || event.payload.kind === "unfound_figures" || event.payload.kind === "echoed_note")
      ? { correctionKind: event.payload.kind }
      : {}),
    ...(event.event_type === "assistant.completed" && typeof event.payload.worked_to === "number" && Number.isInteger(event.payload.worked_to) && event.payload.worked_to > 0
      ? { workedTo: event.payload.worked_to }
      : {}),
    ...(RUN_ENDED.has(event.event_type) && Array.isArray(event.payload.limitations)
      ? { limitations: event.payload.limitations.filter((line): line is string => typeof line === "string" && line.trim() !== "").slice(0, 4).map((line) => line.slice(0, 600)) }
      : {}),
    ...(event.event_type === "reply.corrected" && Array.isArray(event.payload.figures)
      ? { correctionFigures: event.payload.figures.filter((figure): figure is string => typeof figure === "string").slice(0, 8) }
      : {}),
    ...(objective !== null || added !== null ? { completeMessage: true } : {}),
    // Named, so the conversation can tell a failed or skipped piece from the rest of the delegation
    // traffic it hides; see `isPieceOutcome`.
    status: pieceLine !== null ? piece : safeText(event.payload.status),
    artifacts: structuredClone(event.artifacts),
    ...(event.event_type === "problem.submitted" && event.payload.execution_environment && typeof event.payload.execution_environment === "object" && !Array.isArray(event.payload.execution_environment) && typeof event.payload.execution_environment["label"] === "string"
      ? { executionLabel: scrub(event.payload.execution_environment["label"]).slice(0, 100) } : {}),
    ...(event.event_type === "problem.submitted" && Array.isArray(event.payload.attachments)
      ? { files: event.payload.attachments.filter((path): path is string => typeof path === "string" && path.startsWith("/") && path.length <= 4096).slice(0, 32) }
      : {}),
    ...(event.event_type === "format.proposed" && typeof event.payload.proposal_id === "string" && typeof event.payload.extension === "string"
      ? { formatProposal: { id: event.payload.proposal_id, extension: event.payload.extension } }
      : {}),
    ...((event.event_type === "approval.requested" || event.event_type === "approval_requested") && typeof event.payload.approval_id === "string"
      ? { approvalId: event.payload.approval_id }
      : {}),
    ...((event.event_type === "approval.requested" || event.event_type === "approval_requested") && typeof event.payload.command_id === "string"
      ? { approvalRun: event.payload.command_id }
      : {}),
    ...(event.payload.artifact_labels && typeof event.payload.artifact_labels === "object" && !Array.isArray(event.payload.artifact_labels)
      ? { artifactLabels: Object.fromEntries(Object.entries(event.payload.artifact_labels).filter((entry): entry is [string, string] => typeof entry[1] === "string").map(([id, label]) => [id, scrub(label)])) } : {}),
    subjectId: typeof event.subject_id === "string" ? event.subject_id : null,
  };
}

/** Export only the admitted interaction projection, never raw event payloads. */
export function exportInteractions(
  entries: readonly InteractionEntry[],
  {
    maxEntries = 1_000,
    maxCharacters = 256 * 1024,
  }: { maxEntries?: number; maxCharacters?: number } = {},
): string {
  if (
    !Number.isSafeInteger(maxEntries) ||
    !Number.isSafeInteger(maxCharacters) ||
    maxEntries <= 0 ||
    maxCharacters <= 0
  ) {
    throw new RangeError("interaction export limits must be positive safe integers");
  }
  const selected = entries.slice(-maxEntries);
  const encoded = JSON.stringify({
    schema_version: "1.0.0",
    omitted_entries: entries.length - selected.length,
    entries: selected,
  });
  if (encoded.length > maxCharacters) {
    throw new RangeError(`interaction export exceeds ${maxCharacters} characters`);
  }
  return encoded;
}

/**
 * The explanation on an approval card, when there is one to give.
 *
 * The contract makes `reason` a non-nullable string, so a daemon with no detail to add has nowhere to
 * put "nothing" and sends the action again. Seen on screen: a shell approval printed the same
 * eighty-character command twice, one line under the other, and the second copy displaced the line
 * saying what the command would be allowed to do — the part somebody actually has to read before
 * answering.
 *
 * Compared after collapsing whitespace, because the two copies pass through different elements and a
 * difference in wrapping is not a difference in what it says.
 */
export function approvalReason(action: string, reason: string): string | null {
  const same = (s: string) => s.replace(/\s+/g, " ").trim();
  if (same(reason) === "" || same(reason) === same(action)) return null;
  return reason;
}

/**
 * The buttons an approval card should offer.
 *
 * An approval whose window has closed cannot authorise anything: the daemon returns "denied" whichever
 * button is pressed, and records that nothing was authorised. Offering "Approve once" there asks
 * somebody to make a decision that has already been made for them, and the app's honest answer —
 * "Approval denied." — arrives after the click, contradicting the button they just pressed.
 *
 * So a lapsed card offers the only thing that is actually available: getting rid of it. That is what
 * the daemon calls it too ("Dismissed after its run had already ended").
 *
 * `now` is passed in rather than read here so this can be tested at a fixed instant.
 */
/**
 * Which tool, if any, this request may be granted standing permission for.
 *
 * Derived from the effects the request asks for rather than from its wording, because the wording is
 * a sentence for a person and the effects are what would actually be allowed. A request that reaches
 * outside the workspace -- a subprocess, whose blast radius is the machine rather than the folder --
 * is never offered one, however many times in a row it is asked. The daemon refuses those too; this
 * is so the button is not offered and then rejected.
 */
export function standingTool(effects: readonly string[]): string | null {
  if (effects.includes("external")) return null;
  return effects.includes("write") ? "write" : null;
}

export function approvalChoices(expiresAt: string, now: number = Date.now()): readonly {
  label: string;
  state: "approved" | "denied" | "narrowed";
  kind: "primary" | "secondary";
}[] {
  const when = new Date(expiresAt).getTime();
  // An unparseable expiry is not evidence that the window has closed. Treated as open, because
  // refusing a live approval on a malformed timestamp is the more expensive mistake.
  if (!Number.isNaN(when) && when <= now) {
    return [{ label: "Dismiss", state: "denied", kind: "secondary" }];
  }
  return [
    { label: "Deny", state: "denied", kind: "secondary" },
    { label: "Narrow", state: "narrowed", kind: "secondary" },
    { label: "Approve once", state: "approved", kind: "primary" },
  ];
}
