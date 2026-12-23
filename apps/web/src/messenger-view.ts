import { renderWorkers, type Worker } from "./worker-view.js";
import { renderCodingActivity } from "./coding-work-view.js";
import { renderTeamReceipt } from "./team-execution-receipt.js";
import { renderTokenUsage } from "./token-usage-view.js";
import { renderResearchEvidence } from "./research-evidence-view.js";
import { groupModelResponses } from "./model-comparison.js";
import { renderModelResponses } from "./model-comparison-view.js";
import { renderModelConnectionReceipt } from "./model-connection-receipt.js";
import { requestResourcePreview, type PreviewSource } from "./resource-preview-events.js";
import { citesIds, linkSourceFiles, quietItemIds } from "./source-files.js";
import { dataKind } from "./data-kinds.js";
import { renderConfigurationReceipt } from "./team-skills.js";
import { patchChildren, elementSignature } from "./dom-patch.js";
import { count } from "./presentation.js";
import { renderContextReceipt } from "./context-view.js";
import { activitySummary, firstLine, sizeOf, type Activity } from "./activity.js";
import { boundedLineDiff } from "./diff.js";
import { renderDiff } from "./diff-view.js";
import { approvalChoices } from "./interaction-model.js";
import { refusalNote, refusedBefore, type Conclusion } from "./learning.js";
import { isBetweenAgents, isPieceOutcome, needsYou, type Participant, type Post, type Thread } from "./space-model.js";
import type { ChatDetail } from "./experience.js";
import { renderTaskStarters, type TaskStarter } from "./task-starters.js";
import { renderScientificAnswer } from "./scientific-answer-view.js";
import { artifactCard } from "./artifact-card.js";
import { drawnByAdapter } from "./data-view.js";
import { artifactPicture } from "./artifact-picture.js";
import { dateIn, t as tt } from "./i18n.js";
import { planFromReply } from "./plan-from-reply.js";

/**
 * The same conversation as Space, laid out the way a messenger is.
 *
 * Space is the structured reading: threads nested to match the decomposition, every field on the face
 * of it, built to be studied. That is the right shape for reviewing what happened and the wrong one for
 * saying something — a labelled form above a transcript reads as "fill this in", which is a different
 * act from replying to what someone just said.
 *
 * So this is a second view over identical data, not a second source of it. Both project the same
 * `Post`/`Thread` values out of the same events; nothing here reaches for anything Space cannot see, and
 * neither can show what the other cannot.
 */

export interface DelegationDepth {
  maxDepth: number;
  summary: string;
  setBy: string;
}

export class MessengerViewError extends Error {}

export interface MessengerViewOptions {
  draftEvidenceReview?: (text: string) => void;
  startTask?: (starter: TaskStarter) => void;
  localResearch?: TaskStarter | undefined;
  /** Simple view projects one participant without changing stored authors or execution. */
  experience: "simple" | "expert";
  /**
   * Where an artifact's bytes can be fetched, given its id.
   *
   * Injected rather than assumed, because the daemon's address is the host's business and this module
   * has no opinion about it. Absent means media is named but not shown, which is the right behaviour
   * for a deployment that cannot serve it rather than a broken image icon.
   */
  artifactUrl: ((id: string) => string) | null;
  /** How much of each run the transcript shows around the messages; see `ChatDetail`. */
  detail: ChatDetail;
  /** Record the person's own word on a reply: it answered, or it did not. Absent, no buttons are shown. */
  /** Resolves to whether the verdict was recorded, where the caller can say; false puts the row back. */
  judgeReply?: (runID: string, delivered: boolean) => Promise<boolean | void> | void;
  /**
   * A file the person sent, as the source a preview reads -- its kind, and where its bytes are when the
   * daemon serves them. Absent, the files a message carried are not shown under it.
   */
  fileSource?: (path: string) => PreviewSource;
  /** Teach the workspace a format nothing here reads, from a file the person sent. Absent, not offered. */
  teachFormat?: (path: string) => void;
  /** Use a reader the workspace was taught, or throw it away. Absent, no buttons are shown. */
  decideFormat?: (proposalId: string, use: boolean) => void;
  /** Proposals still waiting on a decision, from the daemon's current record, so decided ones lose their buttons. */
  openProposals?: ReadonlySet<string>;
  /**
   * Open a reply's plan as tracked tasks beside the chat. Offered under a reply whose steps can be
   * read as a plan (see `plan-from-reply.ts`); absent, nothing is offered.
   */
  trackPlan?: (runID: string, objective: string, text: string) => void;
  /**
   * Pick a run up where its time limit ended it, by sending the given message as the next turn.
   * Offered under the note that says the limit was reached; absent, only the note is shown.
   */
  continueRun?: (text: string) => void;
  /**
   * Put a question back in the composer, under a run that failed before its model said anything, so the
   * model can be changed and it sent again. Absent, only the failure is shown.
   */
  askAgain?: (text: string) => void;
  /** Newest N messages. A transcript is read from the bottom, so the cut is taken from the top. */
  maxPosts: number;
  /** Whose messages are the reader's own, so they can be told apart at a glance. */
  me: string | null;
  /**
   * Messages that happened before this window and are not in it.
   *
   * The transcript is built from a recent slice of the event log, so a long streamed reply can begin
   * outside it — the first message then opens mid-sentence, sometimes on a bare `**`, which reads as
   * the app having mangled it. Counted here and reported, rather than shown as half a sentence.
   */
  omittedBefore: number;
  /**
   * Whether to show what the agents said to each other.
   *
   * Off by default. Most of the time a person opens this to see what was said *to them*, and agent
   * traffic outnumbers that by a wide margin once work is being delegated.
   */
  showAgentTraffic: boolean;
  /**
   * How far work may be handed on, when the daemon says.
   *
   * Null for a daemon that does not publish it, which is not the same as a limit of zero.
   */
  delegationDepth: DelegationDepth | null;
  /**
   * What the agent did during each run, keyed by run id.
   *
   * Kept out of the post list and out of the archive on purpose. Tool output is working detail — a
   * single `read` returns thousands of lines — and putting it through the transcript archive would
   * blow the browser storage budget that the conversation itself lives in. What persists is what was
   * said; what happened in between is live, which is when it matters.
   */
  activity?: ReadonlyMap<string, readonly Activity[]>;
  workers?: ReadonlyMap<string, readonly Worker[]>;
  /**
   * The run working in this conversation now, if one is.
   *
   * A run that called no tool had no activity, so nothing under the question said it was working: a
   * picture described for twenty seconds before a model was chosen showed the question and nothing
   * else, and the model's line read "Answered by" from the moment it was chosen.
   */
  liveRun?: string | null;
  /** Whether the transcript was narrowed to one conversation, so an empty result can be explained. */
  scoped: boolean;
  /**
   * Whether something was sent from this conversation that the workbench has not yet connected to a
   * run. Such a conversation is not an old one whose messages have rolled away, and saying it was
   * described a message that was just typed as history from before the app kept any.
   */
  unconfirmed?: boolean;
  /**
   * Approvals the daemon still says are pending.
   *
   * An archived post keeps whatever status it had when it was stored, so an approval answered ten
   * minutes ago went on announcing "1 decision waiting" for ever — beside an Activity tab correctly
   * reporting none. The live list is the authority; the transcript is a record of what was said.
   */
  pendingApprovals: readonly string[];
  /**
   * The decisions the daemon is actually waiting on, as it reports them.
   *
   * Read from the daemon rather than looked for in the transcript. An approval only became a post if
   * its event was still inside the rolling window *and* its post id matched an approval id — which it
   * never does, one being an event id and the other an approval id. So a blocked run showed nothing at
   * all in the conversation: the message sat on "Sending…" while four decisions waited behind a badge
   * on another tab, three of them expiring unanswered.
   */
  waitingOn: ReadonlyArray<{
    id: string;
    action: string;
    reason: string;
    expires: string | null;
    /** What allowing it would permit, in words. */
    effects?: string;
    /** Whether it can be undone, which is the sentence this card used to omit. */
    rollback?: string;
    /** The tool a standing grant would cover, when one is offered. */
    standing?: string | null;
  }>;
  /**
   * What this workspace has concluded you avoid, for the decisions below.
   *
   * Carried here so a proposal you have refused before says so at the moment you are deciding, rather
   * than only in a panel under Settings that nobody visits mid-run. It changes nothing about what is
   * offered or what happens -- both buttons still do exactly what they say.
   */
  refusedBefore: readonly Conclusion[];
}

const defaultOptions: MessengerViewOptions = {
  experience: "expert",
  detail: "full",
  pendingApprovals: [],
  waitingOn: [],
  refusedBefore: [],
  scoped: false,
  artifactUrl: null,
  maxPosts: 200,
  me: null,
  showAgentTraffic: false,
  delegationDepth: null,
  omittedBefore: 0,
};

/**
 * The initials in a message's avatar.
 *
 * Derived rather than stored, because a participant nobody gave an avatar should still be
 * distinguishable at a glance, and an identical blank circle beside every message tells a reader
 * nothing at all.
 */
export function initialsOf(name: string): string {
  const words = name.replace(/^@/, "").split(/[\s._:-]+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 1).toUpperCase();
  return (words[0]!.slice(0, 1) + words[words.length - 1]!.slice(0, 1)).toUpperCase();
}

/**
 * A timestamp as a reader wants it inside a conversation.
 *
 * Clock time, because "what time did this happen" is the question a transcript raises, and a full ISO
 * stamp against every line is noise that shoulders the message itself sideways. The exact value stays on
 * the element, so precision is one hover away rather than gone.
 */
export function clockTime(occurredAt: string): string {
  const at = new Date(occurredAt);
  if (Number.isNaN(at.getTime())) return occurredAt;
  return dateIn(at, { hour: "2-digit", minute: "2-digit" });
}

/**
 * Event types that are machinery rather than conversation.
 *
 * The projection falls back to the raw event type when a payload carries no summary, so a `usage` or
 * `step` event arrives as a post whose entire text is the word "usage". Rendered, the transcript reads
 * as an event log with the conversation buried in it.
 *
 * Filtered by an allow-list of what is worth showing rather than a deny-list of what is not: a new
 * event type added upstream should be silently absent from the conversation until somebody decides it
 * belongs, not silently present as its own name.
 */
/**
 * A run's steps, rendered as one foldable block.
 *
 * Open while anything is still running and folded once everything has finished, because those are two
 * different moments: mid-run the steps are the only sign of life, and afterwards they are working the
 * reader has already got the answer to and will open only if the answer looks wrong.
 */
/** One folded audit trail in the simple chat; actual operations, not model-authored progress. */
const activityHydrators = new WeakMap<HTMLDetailsElement, () => void>();
function renderCompactActivity(work: readonly Activity[], live: boolean, run: string): HTMLElement {
  const row = document.createElement("li");
  const fold = document.createElement("details");
  const head = document.createElement("summary");
  fold.append(head); row.append(fold);
  let loaded = false;
  const hydrate = (): void => {
    if (!fold.open || loaded) return;
    loaded = true;
    const body = renderActivity(work, false).querySelector("details");
    if (body) for (const child of [...body.children].slice(1)) fold.append(child);
  };
  activityHydrators.set(fold, hydrate);
  fold.addEventListener("toggle", hydrate);
  row.className = "activity compact-research-activity";
  row.dataset.subjectId = run;
  row.dataset.activityRun = run;
  const details = row.querySelector("details");
  if (details) { details.open = false; details.dataset.disclosureKey = "activity"; }
  const summary = row.querySelector("summary");
  const current = [...work].reverse().find(step => step.outcome === "running") ?? work.at(-1);
  if (summary) {
    const failed = work.filter(step => step.outcome === "failed").length;
    summary.textContent = [
      live ? tt("actions.working") : tt("actions.recorded"),
      tt("actions.calls", { count: work.length }),
      ...(failed ? [tt("actions.attempts", { count: failed })] : []),
    ].join(" · ");
    if (live && current) summary.textContent += ` · ${current.outcome === "running" ? "Running" : "Last"}: ${current.tool}${current.by ? ` (${current.by})` : ""}`;
  }
  return row;
}

export function renderActivity(work: readonly Activity[], live = false): HTMLElement {
  const row = document.createElement("li");
  row.className = "activity";
  const box = document.createElement("details");
  /*
   * Open while the *run* is going, not while a *step* is.
   *
   * Keyed on the step at first, and that folded the block the instant a step finished — so a question
   * that runs for half a minute showed "1 step · glob", collapsed, for the other twenty-eight seconds.
   * The reader is waiting on the answer, not on the step, and what they need is to see the work
   * accumulate.
   */
  box.open = live || work.some((a) => a.outcome === "running");
  const head = document.createElement("summary");
  head.textContent = activitySummary(work);
  box.append(head);

  const steps = document.createElement("ol");
  steps.className = "activity-steps";
  for (const step of work) {
    const item = document.createElement("li");
    item.dataset.outcome = step.outcome;
    item.dataset.tool = step.tool;
    if (step.by) item.dataset.by = step.by;

    const line = document.createElement("p");
    line.className = "activity-line";
    /*
     * Who ran it, when it was not the agent you are talking to.
     *
     * Before the tool name, because it changes what the row means: a `bash` the lead ran is the model
     * you asked doing the work, and a `bash` a runner ran is a piece of a decomposition you did not
     * see handed over. Omitted for the lead's own calls, which is nearly all of them -- an attribution
     * on every row is a column of the same word.
     */
    if (step.by) {
      const who = document.createElement("span");
      who.className = "activity-by";
      who.textContent = step.model ? `${step.by} · ${step.model}` : step.by;
      line.append(who, document.createTextNode(" "));
    }
    const name = document.createElement("strong");
    name.textContent = step.tool || tt("chat.unnamedTool");
    line.append(name);
    if (step.detail !== "") {
      const detail = document.createElement("code");
      // A text node, never markup: this is a command line or a search pattern, which is to say
      // somebody else's text arriving in a window with host bindings behind it.
      detail.textContent = step.detail;
      line.append(document.createTextNode(" "), detail);
    }
    item.append(line);

    /*
     * What an edit changed, as a diff.
     *
     * Shown whether or not the edit has finished, and before the result: the two sides are both in the
     * call itself, so the change is knowable the moment it is proposed. That is also the moment
     * somebody watching most wants to see it — an edit already applied is a thing to review, and an
     * edit about to be applied is a thing to stop.
     */
    if (step.change) {
      const changed = document.createElement("details");
      const what = document.createElement("summary");
      what.textContent =
        `${step.change.path || tt("chat.aFile")}` +
        (step.change.everywhere ? tt("chat.everyOccurrence") : "");
      changed.dataset.disclosureKey = `tool-change:${step.id}`;
      changed.append(what);
      const where = document.createElement("div");
      where.className = "activity-diff";
      try {
        renderDiff(where, boundedLineDiff(step.change.before, step.change.after));
        changed.append(where);
        // Open while it is still happening, for the same reason the block around it is: a change
        // somebody could still stop is worth more than one they can only read about.
        changed.open = step.outcome === "running";
        item.append(changed);
      } catch {
        // A diff too large or too slow to compute is not a reason to lose the row it belongs to. The
        // limits exist because a pathological input can hang a render, and hitting one is a fact about
        // the edit rather than a failure of the transcript.
        item.append(muted(tt("chat.changedTooLargeToShow", { value: step.change.path || tt("chat.aFile") })));
      }
    }

    if (step.outcome === "running") {
      // Said, not spun. "Running" beside the command is what distinguishes a slow step from a stuck
      // one, which a spinner over the whole window cannot do.
      item.append(muted(tt("chat.running")));
    } else {
      const result = document.createElement("details");
      const what = document.createElement("summary");
      const head = firstLine(step.output);
      what.textContent =
        step.outcome === "failed"
          ? tt("chat.failed", { value: head || sizeOf(step.output) })
          : head || sizeOf(step.output);
      result.dataset.disclosureKey = `tool-result:${step.id}`;
      result.append(what);
      if (step.outputExcerpt) result.append(muted(tt("actions.excerpt")));
      const full = document.createElement("pre");
      full.className = "activity-output";
      full.textContent = step.output;
      result.append(full);
      item.append(result);
      if (step.output.split("\n").length > 1) item.append(muted(sizeOf(step.output)));
    }
    steps.append(item);
  }
  box.append(steps);
  row.append(box);
  return row;
}

function muted(content: string): HTMLElement {
  const el = document.createElement("p");
  el.className = "muted";
  el.textContent = content;
  return el;
}

/**
 * Whether a post's content is a command rather than something somebody wrote.
 *
 * Rendered as the exact characters, because an approval is answered on what it displays. A renderer
 * that eats a character here is a renderer that misreports the action being approved.
 *
 * A rule rather than a list of names, because the names are not stable: the daemon emits both
 * `approval.requested` and `approval_decided`, and a list keyed on one spelling silently misses the
 * other — which is how a wrong list looks exactly like a right one.
 *
 * Keyed on the event type rather than `PostKind`, which is a coarse category whose `system` catch-all
 * holds both prose and commands.
 */
function isCommandPost(eventType: string): boolean {
  // Approvals only. Tool calls reach the screen through the activity lines below, which set
  // `textContent` directly and were never affected; naming them here would be configuration that
  // looks live and is not.
  return eventType.startsWith("approval");
}

/** The names a run can end under. Kept beside the allow-list that admits them. */
export const RUN_ENDED = new Set(["run.finished", "run.stopped", "run.failed"]);

const CONVERSATIONAL = new Set([
  "goal.progress",
  "run.approval_changed",
  "evidence.brief",
  "evidence.review",
  "attachment.described",
  "attachment.unread",
  // A tool server added in Resources that did not start for this run, and why: otherwise its tools are
  // just missing, and the person who added it has no way to tell.
  "tools.unavailable",
  /*
   * What the answer could not draw on, and why. The daemon said each in the run's record and nothing
   * showed it: a store that could not be read left an answer made without it looking like any other,
   * a file of the store that did not read was simply absent, and a small model sent the message
   * without tools answered without searching and nobody could see why.
   */
  "recall_failed",
  "recall_left_out",
  "session.toolless",
  // Why a message with files of several kinds is being split among specialists, said before the plan
  // asks to be approved, so the approval that follows is not a surprise.
  "run.decomposing",
  "approval_unanswered",
  "approval_expired",
  "seismic.progress",
  "seismic.result",
  // What a picture model was asked to draw and how, which is the only word said while it draws: the
  // picture itself arrives as the reply.
  "image.progress",
  "image.generated",
  "problem.submitted",
  "model_selected",
  "feedback.verdict",
  // Teaching the workspace a format: the run that writes the reader, the reader waiting on a decision
  // with the picture it drew, and what came of it.
  "format.teaching",
  "format.proposed",
  "format.failed",
  "format.approved",
  "format.discarded",
  // The daemon asked the model again because its first reply declined the objective; one line says so.
  "reply.corrected",
  "model_group.updated",
  "assistant_text",
  /*
   * Both spellings, because the daemon emits both.
   *
   * It writes `approval.requested`, `approval.decided` and `approval_decided`. This set listed
   * `approval_requested`, which it has never emitted once — so a request to approve a command was
   * filtered out of the transcript and only the decision afterwards appeared. A person saw "Denied:
   * find …" with no record of having been asked.
   *
   * A list keyed on one spelling of a two-spelling name looks exactly like a correct list, which is
   * why `isCommandPost` above is a rule rather than a list. The names here are kept explicit because
   * this set is a deliberate allow-list of what belongs in a conversation, and a prefix rule would
   * quietly admit whatever gets named next.
   */
  "approval.requested",
  "approval.decided",
  "approval_requested",
  "approval_decided",
  "delegation_start",
  "delegation_end",
  "delegation_verified",
  // A reader's answer checked against what it read; shown whole only when something was not there.
  "delegation_grounded",
  // A piece held back because something it needed failed. Shown only with the daemon's line saying
  // which and why; an older daemon's bare event has nothing to say and is dropped as before.
  "delegation_skipped",
  /* A failed run may use any terminal event type. Preserve stopped and finished events for their status and message. */
  "run.finished",
  "run.stopped",
  "run.failed",
  /*
   * The routing preference the person typed, when it could not be honoured. Not `model_selected`'s
   * job: that says why the model that ran was picked, which is a different sentence and was the only
   * one ever shown.
   */
  "routing.declined",
  /*
   * What happened to a run between its steps: a line the person added while it worked, a pause and
   * its end, and words that never reached the model because the run ended first.
   */
  "steered",
  "paused",
  "resumed",
  "steer_undelivered",
  "error",
]);

/**
 * Whether a post is something a person said or a result they should see.
 *
 * A post whose summary is only its own event type is dropped even if the type is allowed, because that
 * is the projection saying it found nothing to report.
 */
/**
 * What the transcript carries besides the messages, per detail level.
 *
 * Progress lines, evidence reviews and the routing note are the runtime talking about its work.
 * They were shown under every message whatever the view, and a reply had to be read past them. At
 * `minimal` only the messages, the approvals and an attachment that could not be read remain — the
 * things a person must act on. `standard` adds one line saying who answered. `full` is everything.
 */
const RUNTIME_NOTES = new Set([
  "delegation_start", "delegation_end", "delegation_verified", "delegation_grounded", "model_group.updated",
  "attachment.described", "evidence.brief", "evidence.review",
]);
/** Progress lines: a picture being drawn, a survey being read. Worth one line while it happens, not at minimal. */
const PROGRESS = new Set(["seismic.progress", "seismic.result", "image.progress"]);

export function showsAt(post: Post, detail: ChatDetail): boolean {
  if (detail === "full") return true;
  if (post.eventType === "model_selected") return detail === "standard";
  /*
   * A routing mode that found nothing to prefer is the runtime's arithmetic, not a message.
   *
   * "Auto · lowest cost" is the composer's default, so every question that carried a file opened with
   * Imbra saying 'Asked for "cheap": none of 7 candidates qualified — remote:remote-flash nothing
   * checked on record…' — to somebody who had asked for nothing, above an answer from the model they
   * configured. "Answered by" still says who answered; the reason is at full.
   */
  if (post.eventType === "routing.declined") return false;
  // The verdict row under the reply already shows what was pressed, read from this same event; a second
  // line under it — "You said this answered." below "Answered · Your verdict is recorded." — says it twice.
  if (post.eventType === "feedback.verdict") return false;
  // Why the reply is a plan and not the refusal that streamed first: worth a line, but not at minimal.
  if (post.eventType === "reply.corrected") return detail !== "minimal";
  // Part of the work did not happen, which changes how the answer reads: said at every level, as an
  // attachment that could not be read is, though the rest of the delegation's traffic is not.
  if (isPieceOutcome(post)) return true;
  // So does an answer made without the store it would have drawn on; a file of it left out, or tools not
  // sent, is worth its line but not at minimal.
  if (post.eventType === "recall_failed") return true;
  if (post.eventType === "recall_left_out" || post.eventType === "session.toolless") return detail !== "minimal";
  /*
   * The comparison itself, which travels as a `model_group.updated` post: the answer of every model
   * asked. Dropped with the runtime's notes below it, the answers were never grouped under it — each
   * stood alone with its own verdict row, beneath "All selected models finished." — at every level but full.
   */
  if (post.modelResponses) return true;
  if (RUNTIME_NOTES.has(post.eventType)) return false;
  if (PROGRESS.has(post.eventType)) return detail === "standard";
  return true;
}

export function worthShowing(post: Post): boolean {
  if (!CONVERSATIONAL.has(post.eventType)) return false;
  // The projection sets the summary to the event type when the payload carried nothing. That is it
  // saying it found nothing to report, which is not a message however the type is classified.
  if (post.summary.trim() === "" || post.summary === post.eventType) return false;
  // A reply that is only an opening bracket or a bare asterisk is a model stopped mid-token, not a
  // message: one such "\\[" sat under a stopped run as an answer of its own.
  if (post.eventType === "assistant_text" && post.summary.trim().length <= 3 && !/[\p{L}\p{N}]/u.test(post.summary)) return false;
  return true;
}

/**
 * A reply the runtime asked again for is shown once, as the second reply.
 *
 * The first reply streamed into the transcript before the daemon read it and declined it; left there,
 * the refusal and the plan would read as one answer that changed its mind halfway. The
 * `reply.corrected` note says what happened, and the model's text before it goes. Applied before
 * the detail filter, so the first reply is gone at every level whether or not the note is shown.
 */
export function withoutSupersededReplies(posts: readonly Post[]): Post[] {
  const correctedAt = new Map<string, number>();
  posts.forEach((post, index) => {
    if (post.eventType === "reply.corrected" && post.subjectId) correctedAt.set(post.subjectId, index);
  });
  if (correctedAt.size === 0) return [...posts];
  return posts.filter((post, index) => {
    const at = post.subjectId ? correctedAt.get(post.subjectId) : undefined;
    return !(at !== undefined && index < at && post.author === "assistant" && post.eventType === "assistant_text");
  });
}

/** Depth-first, which is the order the messages happened in. */
function flatten(threads: readonly Thread[]): Post[] {
  return threads.flatMap((t) => [...t.posts, ...flatten(t.replies)]);
}

/**
 * Model prose as formatted text, built as DOM nodes rather than markup.
 *
 * Answers arrive as markdown whether or not anyone asked for it, so `**Lincoln**` was reaching the
 * screen with its asterisks intact — which reads as the app having failed at something.
 *
 * Never `innerHTML`. This text came from a model, which took it from a web page, a file, or whatever a
 * tool returned; treating it as markup would make every one of those an injection route into this
 * window — and this window is a desktop shell with host bindings behind it. Every piece of the input
 * becomes a text node, and the only elements that can ever appear are the three created below.
 *
 * Inline only, plus fenced code. Headings, lists and tables in a chat bubble are a different feature
 * with different layout, and half-supporting them looks worse than not supporting them. A fence is not
 * in that category: this is a coding harness, models answer coding questions with fenced blocks
 * constantly, and leaving them to the inline rules produced the worst of both. ```json\n{…}\n``` came
 * out as `` <code>json\n{…}\n</code> `` — four stray backticks around a code span holding its own
 * language tag — because the inline rule matched the third backtick to the fourth.
 */
export function renderInline(target: HTMLElement, text: string): void {
  /*
   * Fences first, because they are the outermost thing and everything inside one is literal.
   *
   * The fence is `pre > code` and its content is one text node, so a model that emits markdown inside
   * a code block gets a code block rather than emphasis. Nothing here is ever markup: the same
   * absolute rule as below, for the same reason.
   */
  if (FENCE.test(text)) {
    FENCE.lastIndex = 0;
    target.replaceChildren();
    let at = 0;
    for (const match of text.matchAll(FENCE)) {
      const start = match.index ?? 0;
      // Between the fences is ordinary prose and gets the ordinary rules.
      if (start > at) {
        const between = document.createElement("span");
        renderInline(between, text.slice(at, start));
        target.append(between);
      }
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      // The language tag names the block; it is not a line of it, and it was being shown as one.
      if (match[1]) code.dataset["language"] = match[1];
      code.textContent = match[2] ?? "";
      pre.append(code);
      target.append(pre);
      at = start + match[0].length;
    }
    if (at < text.length) {
      const rest = document.createElement("span");
      renderInline(rest, text.slice(at));
      target.append(rest);
    }
    return;
  }
  /*
   * Order matters: code first, so `**` inside a code span stays literal.
   *
   * The underscore rule is the one with a boundary on it, and that asymmetry is the whole point.
   * CommonMark allows `foo*bar*baz` and refuses `foo_bar_baz`, because `_` is what identifiers are
   * made of — and this app writes identifiers into chat constantly. The rule without the boundary
   * turned the platform's own error message into "Export REMOTEAPIKEY, or put it in a .env file",
   * which is a sentence whose entire purpose is to name a variable, naming one that does not exist.
   * Anybody following it exactly would fail again and have no way to tell why.
   */
  /*
   * The single-star rule carries flanking guards for the same reason the underscore rule carries a
   * boundary: this app writes globs and shell commands into chat constantly.
   *
   * A glob of the form star-star-slash-star-dot-ts lost half its punctuation. The `**` alternative
   * cannot match it -- there is no closing `**` --
   * so the single-star rule took over, opened emphasis on the second star, closed it on the third, and
   * ate a glob that somebody had typed in order to be run. A pattern is not decoration, and one
   * silently altered is worse than one shown with its punctuation.
   *
   * Two guards, both from CommonMark's own flanking rules. A star adjacent to another star is part of
   * a run, not a delimiter -- which is what settles the glob. And a delimiter is not separated from
   * its content by whitespace, which is what stops `2 * 3 * 4` from italicising the 3.
   */
  /*
   * Bold may hold an italic span, and nothing else with a star: "**no measurement of *why* it went
   * dry**" refused the bold, and the reader saw its four stars around an italic "why". The span inside
   * is read again below, as a bold's text always is.
   */
  const pattern = /`([^`]+)`|\*\*((?:[^*]|\*[^*\s](?:[^*]*[^*\s])?\*(?!\*))+)\*\*|(?<!\*)\*(?!\s)([^*]+?)(?<!\s)\*(?!\*)|(?<![\p{L}\p{N}])_([^_]+)_(?![\p{L}\p{N}])/gu;
  // Most messages carry no formatting at all. Setting the text directly keeps them a single text node
  // rather than a pile of fragments, and keeps the plain case identical to what it was before.
  if (!pattern.test(text) && !text.includes("\n")) {
    target.textContent = text;
    return;
  }
  pattern.lastIndex = 0;
  target.replaceChildren();
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > at) appendWithBreaks(target, text.slice(at, start));
    const [, code, bold, italic, underscored] = match;
    const element =
      code !== undefined
        ? document.createElement("code")
        : bold !== undefined
          ? document.createElement("strong")
          : document.createElement("em");
    /*
     * A code span stays literal; emphasis is read again, because a model writes `**\`porosity.csv\`**`
     * to put a file name in bold, and printing the inner text as it stood showed the reader the
     * backticks. The inner text holds no star run of its own, only an italic span at most, so this goes
     * one level down and stops.
     */
    if (code !== undefined) element.textContent = code;
    else renderInline(element, bold ?? italic ?? underscored ?? "");
    target.append(element);
    at = start + match[0].length;
  }
  if (at < text.length) appendWithBreaks(target, text.slice(at));
}

/** Newlines are structure in a reply, and a `<p>` would otherwise collapse them into one line. */
/**
 * A fenced block: three or more backticks, an optional language tag, and everything to the closing run.
 *
 * An unterminated fence is left to the inline rules rather than swallowing the rest of the message,
 * because a model that opens a fence and stops mid-stream is the ordinary case while an answer is
 * still arriving, and turning the remainder of a streaming reply into one grey box on every frame is
 * worse than a few visible backticks for a moment.
 */
const FENCE = /```+[ \t]*([A-Za-z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)\r?\n?```+/g;

function appendWithBreaks(target: HTMLElement, text: string): void {
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    if (index > 0) target.append(document.createElement("br"));
    if (line !== "") target.append(document.createTextNode(line));
  });
}


/**
 * A message's files, shown rather than named.
 *
 * Images are displayed and documents have a lazy inline preview. Nothing is shown
 * at all without an `artifactUrl`: a deployment that cannot serve the bytes should say a file exists,
 * not draw a broken image.
 */
/**
 * Image markdown for a figure that is shown under the message.
 *
 * A model that has just saved a figure writes `![synthetic_and_impedance.png](attachment)` into its
 * reply, and the prose renderer has no pictures, so the line reached the screen as itself. The file
 * is under the message with its name; the reference goes, and a picture that is not here is left as
 * its caption rather than as markup.
 */
export function withoutShownFigures(post: Pick<Post, "summary" | "artifacts">): string {
  const shown = new Set((post.artifacts ?? []).map((file) => (file.label ?? "").trim().toLowerCase()).filter(Boolean));
  return post.summary.replace(/!\[([^\]]*)\]\(([^)\s]*)\)/g, (_whole, alt: string, target: string) => {
    const caption = alt.trim();
    const named = (caption || target.split("/").pop() || "").trim().toLowerCase();
    if (named && shown.has(named)) return "";
    return caption;
  });
}

/** Formats the daemon reads itself that no extension rule in `data-kinds.ts` names. */
const DAEMON_READ = /\.(las|laz|lsx|lis|hdr|bip|bil|bsq|img|gpml|gpmlz)$/i;

/** Whether anything here can draw a file: this client, the daemon, or a format adapter it was taught. */
function showable(source: PreviewSource, path: string): boolean {
  return source.kind !== null || source.adapted === true || drawnByAdapter(path) || DAEMON_READ.test(path);
}

function renderMedia(post: Post, policy: MessengerViewOptions): HTMLElement | null {
  const files = post.artifacts ?? [];
  const sent = policy.fileSource ? post.files ?? [] : [];
  const deciding = post.formatProposal && policy.decideFormat && (policy.openProposals?.has(post.formatProposal.id) ?? true);
  if (sent.length === 0 && !deciding && (files.length === 0 || !policy.artifactUrl)) return null;

  const wrap = document.createElement("div");
  wrap.className = "post-media";
  /*
   * The files the person sent, under the message that sent them.
   *
   * They were listed only in the strip above the conversation, as names, so a question about a seismic
   * line or a spreadsheet showed the words and never the thing asked about. Each is drawn where it was
   * sent, opening as it scrolls into view; a format nothing here reads offers to be taught instead.
   */
  for (const path of sent) {
    const source = policy.fileSource!(path);
    const readable = showable(source, path);
    const extension = /\.[^./]+$/.exec(path)?.[0]?.toLowerCase() ?? "";
    wrap.append(artifactCard(source, {
      open: readable,
      ...(!readable && extension && policy.teachFormat
        ? { teach: { label: tt("chat.teachFormat", { extension }), run: () => policy.teachFormat!(path) } }
        : {}),
    }));
  }
  if (deciding) {
    const row = document.createElement("div");
    row.className = "format-decision";
    const use = document.createElement("button");
    use.type = "button";
    use.textContent = tt("chat.useReader", { extension: post.formatProposal!.extension });
    const discard = document.createElement("button");
    discard.type = "button";
    discard.className = "secondary";
    discard.textContent = tt("chat.discardReader");
    const decide = (choice: boolean): void => {
      use.disabled = true;
      discard.disabled = true;
      policy.decideFormat!(post.formatProposal!.id, choice);
    };
    use.addEventListener("click", () => decide(true));
    discard.addEventListener("click", () => decide(false));
    row.append(use, discard);
    wrap.append(row);
  }
  const seenArtifacts = new Set<string>();
  const unique = files.filter(file => { if (!file.id || seenArtifacts.has(file.id)) return false; seenArtifacts.add(file.id); return true; });
  const latestNamed = new Map(unique.filter(file => file.label).map(file => [file.label!, file.id]));
  const older = unique.filter(file => file.label && latestNamed.get(file.label) !== file.id);
  const earlier = document.createElement("details"); earlier.className = "earlier-artifacts";
  earlier.dataset["disclosureKey"] = `earlier-artifacts:${post.postId}`;
  const earlierLabel = document.createElement("summary"); earlierLabel.textContent = tt("actions.earlier", { count: older.length });
  earlier.append(earlierLabel);
  for (const file of policy.artifactUrl ? unique : []) {
    const destination = older.includes(file) ? earlier : wrap;
    const href = policy.artifactUrl!(file.id);
    if ((file.mediaType ?? "").startsWith("image/")) {
      const label = file.label ?? tt("chat.imageProducedByThisMessage");
      destination.append(artifactPicture(href, label, () => requestResourcePreview(wrap, {
        artifactId: file.id, label, href, kind: "image", mediaType: file.mediaType, sizeBytes: null,
      })));
      continue;
    }
    destination.append(artifactCard({ artifactId: file.id, label: file.label ?? file.id, href,
      kind: dataKind(file.mediaType, null, file.label ?? file.id), mediaType: file.mediaType, sizeBytes: null }));
  }
  if (policy.artifactUrl && older.length) wrap.append(earlier);
  return wrap.children.length > 0 ? wrap : null;
}

/**
 * The same ending, told twice.
 *
 * A failing run emits `error` carrying the reason and then `run.finished` carrying the same reason,
 * so admitting both to the conversation -- which is what makes a stopped or unsatisfied run visible
 * at all -- put the remote key message on screen twice in a row, one post under the other.
 *
 * Matched on the run and the words rather than on the pair of type names: `run.stopped` and `error`
 * do it too, and the daemon may pair others. Two identical sentences about one run is one sentence
 * however they were spelled. Different runs keep both copies, because two runs failing the same way
 * is two facts -- which is exactly what a fresh workspace with no API key looks like.
 */
export function onlyOnce(posts: readonly Post[]): Post[] {
  /*
   * A run ends once, whatever the daemon calls it on the way out.
   *
   * Matching on the words alone was too literal. Pressing Stop produced "Stopped. What it had already
   * done is kept; it was not asked to undo anything." from `run.stopped`, and then "Stopped before it
   * finished. What it had already done is kept." from `run.finished` — the same fact in two
   * wordings, one under the other, which reads as a stutter rather than as an ending.
   *
   * So an ending is deduplicated by the run, not by its phrasing, and the first one wins: it is the
   * one that arrived from whichever part of the runtime actually knew, and on both shapes seen here
   * it is also the fuller sentence.
   */
  const ended = new Set<string>();
  const said = new Set<string>();
  const latestSeismic = new Map<string, string>();
  for (const post of posts) if (post.eventType === "seismic.progress" || post.eventType === "seismic.result") latestSeismic.set(post.subjectId ?? post.problemId ?? "", post.postId);
  return posts.filter((post) => {
    if (post.eventType === "seismic.progress" && latestSeismic.get(post.subjectId ?? post.problemId ?? "") !== post.postId) return false;
    if (RUN_ENDED.has(post.eventType)) {
      const run = post.problemId ?? "";
      // Both rules, because they catch different repeats: the run has already ended under another
      // name, or an `error` has already said these exact words and the ending is echoing it.
      if (ended.has(run) || said.has(`${run}\u0000${post.summary}`)) return false;
      ended.add(run);
      said.add(`${run}\u0000${post.summary}`);
      return true;
    }
    /*
     * An error is deduplicated on its words, not on the run, because a run can report more than one
     * and they are not all the same fact. What it must not do is repeat the ending it shares wording
     * with -- a failure emits `error` and then `run.finished` carrying the identical message.
     */
    if (post.eventType !== "error") return true;
    /*
     * "Aborted." after a stop is the session noticing the stop, not a second thing that went wrong.
     *
     * It stays in the record — the learning signals read it as the person interrupting — but under a
     * run that has already said "Stopped" it is a bare echo, and stopping a paused run always takes the
     * path that emits it. A run aborted with no stop of its own keeps it, because then it is the only
     * word on why the run ended.
     */
    if (post.summary === "Aborted." && ended.has(post.problemId ?? "")) return false;
    const key = `${post.problemId ?? ""}\u0000${post.summary}`;
    if (said.has(key)) return false;
    said.add(key);
    return true;
  });
}

/**
 * A request that was answered, said once, as its answer.
 *
 * Every step of a run printed "Asked to run: <command>" and then "Allowed: <command>": the command
 * twice, and a run of eight steps sixteen such lines between the question and the reply. The request
 * keeps its place and its folded code and takes the answer as its verb; the separate line saying the
 * answer goes. A request with no answer yet reads as it did.
 *
 * Paired by run and by the command the answer names, which is the request's own action: the session's
 * `approval_decided` carries no approval id to pair by. Each answer takes the latest request before it
 * that is still unanswered, so a command asked twice is answered twice.
 */
export function answeredOnce(posts: readonly Post[]): Post[] {
  const out: Post[] = [];
  const answered = new Set<number>();
  /*
   * The run a request belongs to. Its subject is the approval it asks for, not the run, so no request
   * the daemon wrote ever met its answer here: each call showed as "Asked to run: …" and "Allowed: …",
   * four lines for two calls above the answer (2026-09-30). A request saved before it carried its run
   * says only its approval, and is paired by its words.
   */
  const sameRun = (request: Post, answer: Post): boolean =>
    (request.approvalRun ?? request.subjectId) === answer.subjectId || (request.approvalRun === undefined && request.subjectId?.startsWith("approval-") === true);
  for (const post of posts) {
    const verb = post.eventType === "approval_decided" ? /^(Allowed|Denied): /.exec(post.summary) : null;
    if (verb) {
      const asked = `Asked to run: ${post.summary.slice(verb[0].length)}`;
      let at = -1;
      for (let i = out.length - 1; i >= 0; i -= 1) {
        const candidate = out[i]!;
        if (answered.has(i) || !sameRun(candidate, post)) continue;
        if ((candidate.eventType === "approval.requested" || candidate.eventType === "approval_requested") && candidate.summary.startsWith(asked)) { at = i; break; }
      }
      if (at >= 0) {
        const request = out[at]!;
        out[at] = { ...request, summary: `${verb[1]}: ${request.summary.slice("Asked to run: ".length)}` };
        answered.add(at);
        continue;
      }
    }
    out.push(post);
  }
  return out;
}

export function renderMessengerView(
  container: HTMLElement,
  threads: readonly Thread[],
  roster: readonly Participant[],
  options: Partial<MessengerViewOptions> = {},
): void {
  const policy = { ...defaultOptions, ...options };
  // A caller that names no level, or names it undefined, gets everything: the level is a way to see less.
  if (!policy.detail) policy.detail = "full";
  if (policy.experience === "simple") policy.showAgentTraffic = false;
  if (!Number.isSafeInteger(policy.maxPosts) || policy.maxPosts <= 0) {
    throw new MessengerViewError("messenger maxPosts must be a positive safe integer");
  }

  const sections: HTMLElement[] = [];
  if (roster.length > 0 && policy.experience === "expert") sections.push(renderRoster(roster, policy.delegationDepth));

  const everything = flatten(threads);
  // Runs the daemon has closed, read before `worthShowing` drops a bare "run.finished" from view.
  const ended = new Set(everything.filter((post) => RUN_ENDED.has(post.eventType)).map((post) => post.subjectId).filter((id): id is string => typeof id === "string"));
  const conversation = groupModelResponses(answeredOnce(onlyOnce(withoutSupersededReplies(everything).filter(worthShowing).filter((post) => showsAt(post, policy.detail)))), everything);
  // Partitioned rather than filtered, because the count of what is hidden has to be shown. Silently
  // dropping messages would present an edited conversation as the whole of it.
  const betweenAgents = conversation.filter(isBetweenAgents);
  const all = policy.showAgentTraffic
    ? conversation
    : conversation.filter((post) => !isBetweenAgents(post));
  // From the top, because the newest messages are the ones a reader came for. Space keeps the nesting;
  // this view flattens it, since a messenger's unit is the message and its order is time.
  const shown = all.slice(Math.max(0, all.length - policy.maxPosts));
  const missing = (all.length - shown.length) + policy.omittedBefore;
  if (missing > 0 && shown.length > 0) {

    const omitted = document.createElement("p");
    omitted.className = "muted";
    omitted.dataset.omitted = String(missing);
    // Stated rather than silent: a reader who cannot see that messages were dropped reads the
    // remainder as the whole conversation.
    omitted.textContent = tt("chat.notShown", { count: count(missing, tt("chat.earlierMessage")) });
    sections.push(omitted);
  }

  // Said when there is none, because a checkbox that changes nothing reads as a broken checkbox. There
  // is no agent traffic in a workspace where nothing has been delegated, and that is worth stating once
  // rather than leaving somebody to toggle it and wonder.
  if (policy.showAgentTraffic && betweenAgents.length === 0 && conversation.length > 0) {
    const none = document.createElement("p");
    none.className = "muted";
    none.dataset.noAgentTraffic = "true";
    none.textContent = tt("chat.theAgentsHaveNotSaid");
    sections.push(none);
  }

  /*
   * Said in both views. Hidden is never discarded: the count is always shown, and a reader in the
   * Simple view — where the toggle is not offered — is told where the messages can be read instead
   * of being shown an edited conversation with nothing saying so. A delegated run over a fact sheet
   * ran three specialists for four minutes with the Simple view showing only the lead's narration.
   */
  if (!policy.showAgentTraffic && betweenAgents.length > 0) {
    const note = document.createElement("p");
    note.className = "muted agent-traffic-note";
    note.dataset.agentTrafficHidden = String(betweenAgents.length);
    note.textContent = policy.experience === "expert"
      ? tt("chat.betweenAgentsHiddenTickThe", { count: count(betweenAgents.length, tt("chat.message")) })
      : tt("chat.betweenAgentsHiddenExpertView", { count: count(betweenAgents.length, tt("chat.message")) });
    sections.push(note);
  }

  // Checked against what the daemon currently holds, not against the status frozen into the archive.
  const stillPending = new Set(policy.pendingApprovals);
  // By the approval it asks for: a projected post's own id is its event's, and matching that against
  // approval ids found nothing, so none of this ever applied to a real request.
  const decision = (post: Post): string => post.approvalId ?? post.postId;
  const waiting = shown.filter(
    (post) => needsYou(post) && (stillPending.size === 0 ? false : stillPending.has(decision(post))),
  );
  /*
   * A decision with its card at the end of the conversation (see `renderBlocking`) is asked there once.
   * It was also lifted to the top as "1 decision waiting · Answer these under Activity", a view this
   * release does not show, and printed again in the transcript as "Asked to run: …" right above the
   * card: the same request three times, two of them with nothing to press.
   */
  const carded = new Set((policy.waitingOn ?? []).map((item) => item.id));
  const uncarded = waiting.filter((post) => !carded.has(decision(post)));
  if (uncarded.length > 0) sections.push(renderWaiting(uncarded, policy));

  const list = document.createElement("ol");
  list.className = "space-threads";
  list.setAttribute("aria-label", tt("chat.messages"));
  let previous: Post | undefined;
  // The runtime remains authoritative while a run is active, even after an interim response.
  // Live by the composer's account, or by live activity this window saw: a window that did not start
  // the run (a second one, a reload) has no live run of its own and still sees the run's steps.
  const stillAnswering = (run: string | null | undefined): boolean => typeof run === "string"
    && !ended.has(run)
    && (run === policy.liveRun || ((policy.activity?.has(run) ?? false)
      && !shown.some((p) => p.subjectId === run && p.author === "assistant" && !p.workingNote)));
  // A run that ended failing before its model said anything: its model line says so (`renderPost`).
  const failedUnanswered = (run: string | null | undefined): boolean => typeof run === "string" && ended.has(run)
    && everything.some((p) => (p.subjectId === run || p.problemId === run) && (p.eventType === "error" || (RUN_ENDED.has(p.eventType ?? "") && p.status === "failed")))
    && !everything.some((p) => p.subjectId === run && p.author === "assistant" && !p.workingNote && p.eventType !== "error" && !RUN_ENDED.has(p.eventType ?? ""));
  // Runs whose model line is drawn, which then says who is working; see `renderPost`.
  const named = new Set(policy.detail === "full" || policy.detail === "minimal" ? [] : shown
    .filter((p) => p.eventType === "model_selected" && typeof p.subjectId === "string").map((p) => p.subjectId!));
  // A chat sends every file it holds with each message, so a file is shown under the message that
  // first carried it and not again under every message after.
  const carried = new Set<string>();
  /** Runs already offered "Ask again", so a run that ended under two names offers it once. */
  const offeredAgain = new Set<string>();
  const shownActivity = new Set<string>();
  /** The working notes last drawn, and how long the list was then, so a run's next note joins them. */
  let openNotes: { run: string; details: HTMLElement; after: number } | null = null;
  for (const post of shown) {
    if (carded.has(decision(post)) && stillPending.has(decision(post))) continue;
    const fresh = post.files?.filter((path) => !carried.has(path));
    for (const path of post.files ?? []) carried.add(path);
    // Drawn from a copy, so every comparison below still meets the post it was handed.
    let drawn = fresh && fresh.length !== post.files!.length ? { ...post, files: fresh } : post;
    // Each answer of a comparison is judged on its own, from every post as the reply row is.
    if (post.modelResponses && policy.judgeReply) {
      drawn = { ...drawn, modelVerdicts: Object.fromEntries(post.modelResponses.targets.map((target) => [target.run_id, verdictOf(everything, target.run_id)])) };
    }
    /*
     * What the model wrote before its tool calls, folded into one line above its answer. It read as the
     * answer's opening -- "Let me read the table directly" over a depth worked out from a seismic section
     * (2026-09-30) -- and a turn of it streamed as a reply of its own. Nothing at the minimal detail.
     */
    // Completed permissions are audit detail. Pending requests and denials stay prominent.
    const allowedStep = policy.experience === "simple" && isCommandPost(post.eventType ?? "") && post.summary.startsWith("Allowed: ");
    if (post.workingNote || post.working || allowedStep) {
      const notes = post.workingNote || allowedStep ? [post.summary] : [post.working!];
      if (policy.detail !== "minimal") {
        // Into the notes just drawn, when nothing else has been drawn since and they are this run's.
        const run = post.approvalRun ?? post.subjectId ?? "";
        if (openNotes && openNotes.run === run && openNotes.after === list.children.length) openNotes.details.append(...notes.map((note) => workingNoteText(note)));
        else {
          const row = renderWorkingNotes(notes, run);
          list.append(row);
          openNotes = { run, details: row.querySelector("details") ?? row, after: list.children.length };
        }
      }
      if (post.workingNote || allowedStep) continue;
    }
    list.append(renderPost(drawn, policy, previous, stillAnswering(post.subjectId), post.eventType === "model_selected" && failedUnanswered(post.subjectId)));
    if (policy.judgeReply && closesTheReply(shown, post, ended)) {
      // From every post, not the ones shown: the verdict's own line is hidden (`showsAt`), and read from
      // what is shown the row never found it, asking "Did this answer you?" over a verdict on record.
      list.append(renderVerdictRow(post.subjectId!, verdictOf(everything, post.subjectId!), policy.judgeReply));
    }
    if (policy.trackPlan && closesTheReply(shown, post, ended)) {
      const text = replyTextOf(shown, post.subjectId!);
      if (planFromReply(text) !== null) list.append(renderTrackPlanRow(post, objectiveOf(shown, post.subjectId!), text, policy.trackPlan));
    }
    if (policy.continueRun && post.eventType === "run.finished" && post.status === "budget_exhausted" && post.subjectId) {
      list.append(renderContinueRow(post, policy.continueRun));
    }
    /*
     * A run that failed before its model said anything is asked again from its question, not retyped:
     * "ghost-three did not answer" left the person to copy their own message back (2026-09-30).
     */
    const failedRun = post.subjectId ?? "";
    if (policy.askAgain && failedRun && !offeredAgain.has(failedRun) && (RUN_ENDED.has(post.eventType ?? "") || post.eventType === "error")
      && failedUnanswered(failedRun)
      && !shown.slice(shown.indexOf(post) + 1).some((p) => p.subjectId === failedRun && (RUN_ENDED.has(p.eventType ?? "") || p.eventType === "error"))) {
      const asked = shown.find((p) => p.subjectId === failedRun && p.eventType === "problem.submitted")?.summary;
      if (asked) { offeredAgain.add(failedRun); list.append(renderAskAgainRow(failedRun, asked, policy.askAgain)); }
    }
    /*
     * What the agent did, under the message that asked for it.
     *
     * Attached to the person's message rather than to the answer, because it happens between the two:
     * a reader watching a run in progress has the question on screen and no answer yet, and the steps
     * are the only thing telling them it is working rather than stuck. Positioned by run id, so a
     * conversation with several runs in it does not show one run's work under another's question.
     */
    const work = post.subjectId ? (policy.activity?.get(post.subjectId) ?? []) : [];
    // Still going when nothing has answered this run yet. The reader is waiting on the answer, so that
    // is what decides whether the working is worth having open.
    const answered = shown.some((p) => p.subjectId === post.subjectId && p.author === "assistant" && !p.workingNote);
    // Nor when the run has ended without an answer: a stopped run said "Working on your request…"
    // under its question for good, beneath the line saying it had been stopped.
    const live = stillAnswering(post.subjectId);
    const working = live || (!answered && !(post.subjectId && ended.has(post.subjectId)));
    const workers = policy.workers?.get(post.subjectId ?? "") ?? [];
    if (workers.length && !live && post.author === "you" && !shownActivity.has(post.subjectId ?? "")) list.append(renderWorkers(workers, post.subjectId ?? "", false));
    if ((work.length > 0 || workers.length > 0 || live) && post.author === "you" && !shownActivity.has(post.subjectId ?? "")) {
      shownActivity.add(post.subjectId ?? "");
      if (policy.experience === "expert" && work.length > 0) list.append(renderActivity(work, working));
      // Once a model is named, its line says who is working, and one working line is enough.
      else if (policy.experience === "simple" && work.length > 0 && !live) list.append(renderCompactActivity(work, false, post.subjectId ?? ""));
      else if (working && work.length === 0 && !(live && named.has(post.subjectId ?? ""))) {
        const progress = document.createElement("li");
        progress.className = "simple-work-progress";
        progress.setAttribute("role", "status");
        progress.textContent = tt("chat.workingOnYourRequest");
        list.append(progress);
      }
    }
    previous = post;
  }
  for (const [run, workers] of policy.workers ?? []) {
    if (workers.length && stillAnswering(run) && shown.some(post => post.subjectId === run)) list.append(renderWorkers(workers, run, true));
  }
  // Keep active research visible at the bottom, beside steering and approval controls.
  if (policy.experience === "simple") {
    for (const [run, work] of policy.activity ?? []) {
      if (work.length && stillAnswering(run) && shown.some(post => post.subjectId === run)) list.append(renderCompactActivity(work, true, run));
    }
  }
  sections.push(list);

  /*
   * What the run is blocked on, at the end rather than the beginning.
   *
   * Rendered above the messages it was blocking, which is fine on a short conversation and useless on
   * a real one: somebody watching a run is scrolled to the bottom, and the decision holding it up was
   * several hundred pixels above the last thing they could see. On a conversation of any length the
   * effect is a run that appears to hang while the thing that would unblock it sits off-screen.
   *
   * After the transcript and directly above the composer, which is where the person's attention
   * already is — and it is the last message chronologically, so it is also where it belongs.
   */
  if (policy.waitingOn.length > 0) {
    // Every step of every run in view, so an approval can find the call that proposed it. Cheap: this
    // is a handful of rows and it only runs when something is actually blocked.
    const proposed = [...(policy.activity?.values() ?? [])].flat();
    sections.push(renderBlocking(policy.waitingOn, policy.refusedBefore, proposed));
  }

  if (shown.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.dataset.empty = "true";
    // A blank panel cannot be told from one that failed to load, and a reader will assume the second.
    //
    // Which sentence is true matters. This was printed unconditionally, so it appeared directly beneath
    // "1 earlier message not shown" — the app contradicting itself in adjacent lines — and it appeared
    // on conversations where plenty had been said, just not by a person. Each case now says what is
    // actually so, and the two that can be acted on say how.
    if (!policy.showAgentTraffic && betweenAgents.length > 0) {
      empty.textContent = policy.experience === "simple" ? tt("chat.noReplyIsAvailableYet") :
        tt("chat.onlyTheAgentsHaveSpoken", { count: count(betweenAgents.length, tt("chat.message")) }) +
        tt("chat.tickTheBoxBelowTo");
    } else if (policy.scoped && policy.unconfirmed) {
      empty.textContent =
        tt("chat.nothingSentFromThisConversation") +
        tt("chat.anythingThatArrivesForIt");
    } else if (policy.scoped) {
      // The honest account of a conversation whose messages have scrolled out of the window this client
      // reads. Showing the global transcript instead made every such conversation render the same blob.
      empty.textContent =
        tt("chat.thisConversationHappenedBeforeThe2") +
        tt("chat.longerHoldsItAnythingSaid");
    } else if (missing > 0) {
      /*
       * No starters here: this conversation is not empty, it is paged.
       *
       * The sentence directly above says "N earlier messages sit above this point", and the starters
       * beneath it asked "what would you like to work on?" — offering to begin something in a
       * conversation that has already been had, and inviting somebody to restate a request that is
       * sitting just out of view. Genuinely empty is the only place they belong, which is what the
       * branch below is.
       */
      empty.textContent =
        tt("chat.theMessagesHereAreOlder") +
        tt("chat.sitsAboveThisPoint", { count: count(missing, tt("chat.earlierMessage")) });
    } else {
      if (policy.experience === "simple" && policy.startTask && !policy.waitingOn.length) {
        sections.push(renderTaskStarters(policy.startTask, policy.localResearch));
        patchMessengerChildren(container, sections);
        return;
      }
      empty.textContent = tt("chat.nothingHasBeenSaidYet");
    }
    sections.push(empty);
  }

  patchMessengerChildren(container, sections);
}

/**
 * Presence, as a rail rather than a table.
 *
 * The description and concurrency are kept but move off the face of it — on hover for a sighted reader,
 * in the accessibility tree always. Printed against every name at all times they crowd out the
 * conversation the panel exists to show, and the live answer to "why did it go there" belongs in the
 * composer hint, which names the participant *this* message will actually reach.
 */
function renderRoster(roster: readonly Participant[], depth: DelegationDepth | null): HTMLElement {
  const list = document.createElement("ul");
  list.className = "space-roster";
  list.setAttribute("aria-label", tt("chat.participants"));
  for (const p of roster) {
    const row = document.createElement("li");
    row.dataset.agentId = p.agentId;
    row.dataset.kind = "agent";
    row.setAttribute("title", tt("chat.upToAtOnce2", { description: p.description, maxConcurrency: p.maxConcurrency }));
    const name = document.createElement("strong");
    name.textContent = p.displayName;
    const description = document.createElement("span");
    description.className = "visually-hidden";
    description.textContent = p.description;
    const capacity = document.createElement("span");
    capacity.className = "visually-hidden";
    capacity.textContent = tt("chat.upToAtOnce", { maxConcurrency: p.maxConcurrency });
    row.append(name, description, capacity);
    list.append(row);
  }
  /*
   * How far these can hand work to each other, said beside them.
   *
   * R8 asks that no behaviour depend on a value a person cannot see, and this one decided whether a
   * delegate may delegate while appearing nowhere: a run at the limit got "Delegation depth limit
   * reached" addressed to the *model*, and the only trace a reader saw was a delegate explaining in
   * its own words that it could not pass the piece on.
   *
   * Omitted when the daemon does not publish it, rather than assuming a number — an older daemon
   * saying nothing is not a daemon that hands work on zero times.
   */
  if (depth) {
    const note = document.createElement("li");
    note.className = "space-roster-depth muted";
    note.dataset.delegationDepth = String(depth.maxDepth);
    note.textContent = depth.summary;
    note.setAttribute("title", tt("chat.setBy", { setBy: depth.setBy }));
    list.append(note);
  }
  return list;
}

/** How long is left, in the words the other card uses, so the two cannot drift apart in tone. */
function lapseIn(expires: string): string | null {
  const left = Date.parse(expires) - Date.now();
  if (!Number.isFinite(left)) return null;
  if (left <= 0) return tt("chat.hasLapsed");
  const minutes = Math.round(left / 60_000);
  // A question now waits most of a day; "lapses in 719 minutes" is not something to decide by.
  if (minutes > 60) return null;
  return minutes < 1 ? tt("chat.lapsesInUnderAMinute") : (minutes === 1 ? tt("chat.lapsesInMinute", { minutes }) : tt("chat.lapsesInMinutes", { minutes }));
}

/** What is waiting on a person, lifted out of time order. */
/**
 * The decisions holding this conversation up, in the conversation.
 *
 * Somebody who has asked a question and is watching "Sending…" is looking here, not at a badge on a tab
 * they have no reason to open. The run cannot continue until one of these is answered, so this *is* the
 * message: what was asked for, and the buttons that unblock it.
 */
function renderBlocking(
  waiting: ReadonlyArray<{
    id: string;
    action: string;
    reason: string;
    expires: string | null;
    effects?: string;
    rollback?: string;
    standing?: string | null;
  }>,
  concluded: readonly Conclusion[] = [],
  /**
   * The changes this run has proposed, so a decision about an edit can show the edit.
   *
   * Matched by the file the approval names, because that is all the approval carries — its action is
   * "Edit scratch-edit-demo.ts" and its reason is "1 replacement(s)", neither of which says what the
   * replacement *is*. Being asked to allow a change without being shown it is being asked to approve
   * a description, and a description of an edit is exactly the thing that cannot be checked.
   */
  proposed: readonly Activity[] = [],
): HTMLElement {
  const section = document.createElement("section");
  section.className = "space-blocking";
  section.setAttribute("aria-label", tt("chat.waitingForYourDecision"));
  const heading = document.createElement("h3");
  heading.textContent =
    waiting.length === 1
      ? tt("chat.thisIsWaitingForYou")
      : tt("chat.decisionsAreWaitingBeforeThis", { length: waiting.length });
  section.append(heading);

  for (const item of waiting) {
    const card = document.createElement("article");
    card.className = "blocking-card";
    card.dataset["approvalId"] = item.id;

    const what = document.createElement("p");
    what.className = "blocking-action";
    // The command itself, not a paraphrase: this is what would run, and somebody deciding needs to see
    // it rather than a description of it.
    what.textContent = item.action;
    card.append(what);

    if (item.reason && item.reason !== item.action) {
      const why = document.createElement(item.reason.includes("\n") ? "pre" : "p");
      why.className = "muted approval-detail";
      why.textContent = item.reason;
      card.append(why);
    }

    /*
     * What the change actually is, beside the button that would allow it.
     *
     * The approval says "Edit a.ts — 1 replacement(s)", which names the file and the count and not the
     * change. Somebody deciding on that is deciding on a description; the two sides of the edit are in
     * the call that proposed it, so they can be shown, and a decision made while looking at the diff
     * is a different decision from one made without it.
     */
    /*
     * This approval's own edit, not any edit to the same file.
     *
     * Matched on the path alone at first, and the first live test caught it doing real harm: an edit
     * from an earlier run to the same file was still in view, so the window asked "allow this change
     * to scratch-edit-demo.ts?" above a diff of a completely different change. Showing somebody the
     * wrong diff beside an Allow button is worse than showing none.
     *
     * A call still awaiting its result is the one being approved, and that is not a heuristic: tools
     * run one at a time, so at most one call can ever be blocked on a decision. A decided edit has a
     * result — allowed or denied — and is therefore excluded. The path is kept as corroboration, and
     * the last match wins because that is the most recent proposal.
     */
    const change = [...proposed]
      .reverse()
      .find(
        (a) =>
          a.outcome === "running" &&
          a.change !== undefined &&
          a.change.path !== "" &&
          item.action.includes(a.change.path),
      )?.change;
    if (change) {
      const where = document.createElement("div");
      where.className = "activity-diff";
      try {
        renderDiff(where, boundedLineDiff(change.before, change.after));
        card.append(where);
      } catch {
        // A diff past its limits is not a reason to lose the decision it belongs to; the action and
        // the reason above still say which file and how many replacements.
      }
    }

    /*
     * Your own history, at the moment it is useful.
     *
     * The workspace has been recording refusals all along and doing nothing with them. This is the
     * smallest honest use: it does not decide, does not hide the Allow button, and does not change
     * what the proposal is. It says what you did last time and leaves the decision exactly where it
     * was. The matcher is strict on purpose -- a false alarm here teaches somebody to ignore the line.
     */
    const before = refusedBefore(item.action, concluded);
    if (before) {
      const seen = document.createElement("p");
      seen.className = "blocking-history";
      seen.dataset["refusedBefore"] = before.key;
      seen.textContent = refusalNote(before);
      card.append(seen);
    }

    /*
     * What allowing it would permit, when it lapses, and whether it can be undone.
     *
     * All three were on the Activity card and none on this one, and this is the card most people
     * decide from -- somebody watching "Sending…" is looking at the conversation, not at a tab they
     * have no reason to open. The one it dropped that matters most is the last: being asked to allow
     * something is different from being asked to allow something irreversible.
     */
    if (item.effects || item.expires) {
      const scope = document.createElement("p");
      scope.className = "blocking-scope muted";
      const lapses = item.expires ? lapseIn(item.expires) : null;
      scope.textContent = [
        item.effects ? tt("chat.wouldBeAllowedTo", { effects: item.effects }) : "",
        lapses,
      ].filter(Boolean).join(" · ");
      if (scope.textContent !== "") card.append(scope);
    }
    if (item.rollback) {
      const undo = document.createElement("p");
      undo.className = "blocking-rollback";
      undo.textContent = item.rollback;
      card.append(undo);
    }

    const row = document.createElement("div");
    row.className = "button-row";
    /*
     * The answers Activity offers for the same approval, from the same function.
     *
     * These were written out here as Deny and Allow once. So an approval whose window had closed —
     * which Activity shows with Dismiss alone, because the daemon denies it whatever is pressed —
     * still offered Allow once in the conversation, beside a line saying it had lapsed.
     */
    const choices = approvalChoices(item.expires ?? "");
    for (const { label, state, kind } of choices) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = kind;
      // Named for what it decides, so a screen reader hears which of several this belongs to.
      button.setAttribute("aria-label", `${label}: ${item.action.slice(0, 60)}`);
      button.dataset["decide"] = state;
      button.dataset["approvalId"] = item.id;
      button.textContent = label;
      row.append(button);
    }
    // And the standing grant, where Activity offers one — and only while allowing is still possible,
    // as there. The same decision should not depend on which screen it is read from.
    if (item.standing && choices.some((choice) => choice.state === "approved")) {
      const always = document.createElement("button");
      always.type = "button";
      always.className = "secondary";
      always.dataset["stand"] = item.standing;
      always.dataset["approvalId"] = item.id;
      always.title = tt("chat.recordedAndItEndsWhen");
      always.textContent = tt("chat.allowSForTheRest", { standing: item.standing });
      always.setAttribute("aria-label", tt("chat.allowEveryForTheRest", { standing: item.standing }));
      row.append(always);
    }
    card.append(row);
    section.append(card);
  }
  return section;
}

function renderWaiting(posts: readonly Post[], policy: MessengerViewOptions): HTMLElement {
  const section = document.createElement("section");
  section.className = "space-waiting";
  section.setAttribute("aria-label", tt("chat.waitingForYou"));
  const heading = document.createElement("h3");
  heading.textContent = posts.length === 1 ? tt("chat.text1DecisionWaiting") : tt("chat.decisionsWaiting", { length: posts.length });
  const list = document.createElement("ul");
  // No grouping here. This list is assembled out of time order from across the conversation, so two
  // adjacent entries by one author are not a run, and collapsing their headers would imply they were.
  for (const post of posts) list.append(renderPost(post, policy));
  // The controls live on Activity, so say so. A panel headed "1 decision waiting" containing nothing
  // clickable tells somebody they are blocking something and gives them no way to stop.
  const where = document.createElement("p");
  where.className = "muted";
  where.textContent = tt("chat.answerTheseUnderActivity");
  section.append(heading, list, where);
  return section;
}

/** Keep user-opened message disclosures stable when a heartbeat rebuilds the transcript. */
// Compare pristine renderings, before copy controls and lazy readers add their local UI state.
// Comparing the decorated live DOM made an unchanged heartbeat replace every message.
const messengerRenderings = new WeakMap<HTMLElement, string[]>();
function patchMessengerChildren(container: HTMLElement, next: readonly HTMLElement[]): void {
  const previous = messengerRenderings.get(container);
  const signatures = next.map(elementSignature);
  if (previous?.length === next.length && signatures.every((signature, index) => previous[index] === signature)) return;
  messengerRenderings.set(container, signatures);
  const key = (details: HTMLDetailsElement): string | null => {
    let post: HTMLElement | null = details;
    while (post && !post.dataset["postId"] && !post.dataset["activityRun"]) post = post.parentElement;
    const disclosure = details.dataset["disclosureKey"];
    return post && disclosure ? JSON.stringify([post.dataset["postId"] ?? `activity:${post.dataset["activityRun"]}`, post.dataset["subjectId"] ?? "", disclosure]) : null;
  };
  const held = new Map<string, boolean>();
  for (const details of container.querySelectorAll<HTMLDetailsElement>("details")) {
    const id = key(details); if (id) held.set(id, details.open);
  }
  for (const section of next) for (const details of section.querySelectorAll<HTMLDetailsElement>("details")) {
    const id = key(details); if (!id || !held.has(id)) continue;
    details.open = held.get(id)!;
    activityHydrators.get(details)?.();
  }
  for (const section of next) for (const details of section.querySelectorAll<HTMLDetailsElement>("details")) {
    const id = key(details); if (id && held.has(id)) details.open = held.get(id)!;
  }
  // Reuse mounted readers across a transcript refresh: keep the selected page, scroll and byte fetch.
  const cardKey = (card: HTMLElement): string => {
    let post: HTMLElement | null = card;
    while (post && !post.dataset["postId"]) post = post.parentElement;
    return JSON.stringify([post?.dataset["postId"], post?.dataset["subjectId"], card.dataset["previewKey"]]);
  };
  const readers = new Map([...container.querySelectorAll<HTMLElement>(".artifact-file")].map(card => [cardKey(card), card]));
  for (const section of next) for (const card of section.querySelectorAll<HTMLElement>(".artifact-file")) {
    const old = readers.get(cardKey(card)); if (!old) continue;
    readers.delete(cardKey(card)); card.before(old); card.remove();
  }
  patchChildren(container, next);
}

/**
 * The person's verdict on a reply, under the reply itself.
 *
 * The research card had these buttons and the transcript did not, and the transcript is where a
 * reply is read; a control on the one surface most people never open is a control nobody presses.
 * The pressed state comes from the run's own `feedback.verdict` event, so what is shown was recorded.
 */
function renderVerdictRow(subjectId: string, said: boolean | null, judge: NonNullable<MessengerViewOptions["judgeReply"]>, tag: "li" | "div" = "li"): HTMLElement {
  const row = document.createElement(tag);
  row.className = "space-post-verdict";
  row.dataset.subjectId = subjectId;
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", tt("journey.verdictAsk"));
  const state = document.createElement("span");
  state.className = "muted space-post-verdict-state";
  state.textContent = said === null ? tt("journey.verdictAsk") : `${tt(said ? "journey.verdictAnswered" : "journey.verdictNotAnswered")} · ${tt("journey.verdictRecorded")}`;
  const buttons: HTMLButtonElement[] = [];
  const make = (delivered: boolean): HTMLButtonElement => {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "space-post-verdict-button";
    control.dataset.verdict = String(delivered);
    control.textContent = tt(delivered ? "journey.verdictAnswered" : "journey.verdictNotAnswered");
    control.setAttribute("aria-pressed", String(said === delivered));
    control.addEventListener("click", () => {
      for (const other of buttons) other.disabled = true;
      state.textContent = tt("journey.verdictRecording");
      // A refusal is announced by whoever sent it; the row goes back to asking rather than saying
      // "Recording" until the next redraw.
      const reset = (): void => {
        for (const other of buttons) other.disabled = false;
        state.textContent = tt("journey.verdictAsk");
      };
      void Promise.resolve(judge(subjectId, delivered)).then((recorded) => { if (recorded === false) reset(); }, reset);
    });
    buttons.push(control);
    return control;
  };
  row.append(state, make(true), make(false));
  return row;
}

/**
 * One press to keep a plan.
 *
 * The daemon answers a research objective with gaps, an approach per gap and an estimate; read once
 * in a chat bubble, that plan is gone by the next question. The plan editor beside the chat keeps
 * tasks with estimates and a done state, and `plan: …` in the composer already opens one by hand.
 * This is the same thing from the reply that proposed it.
 */
function renderTrackPlanRow(post: Post, objective: string, text: string, track: NonNullable<MessengerViewOptions["trackPlan"]>): HTMLElement {
  const row = document.createElement("li");
  row.className = "space-post-plan";
  row.dataset.subjectId = post.subjectId ?? "";
  const control = document.createElement("button");
  control.type = "button";
  control.className = "space-post-plan-button";
  control.dataset.trackPlan = post.subjectId ?? "";
  control.textContent = tt("chat.trackThisPlan");
  control.setAttribute("aria-label", tt("chat.trackThisPlanLabel"));
  control.addEventListener("click", () => {
    control.disabled = true;
    track(post.subjectId ?? "", objective, text);
  });
  row.append(control);
  return row;
}

/** Everything the model said in a run, in order, which is the reply a plan is read from. */
function replyTextOf(posts: readonly Post[], subjectId: string): string {
  return posts
    .filter((p) => p.subjectId === subjectId && p.author === "assistant" && p.eventType === "assistant_text")
    .map((p) => p.summary)
    .join("\n");
}

/** What the person asked in a run, for naming the plan its reply proposes. */
function objectiveOf(posts: readonly Post[], subjectId: string): string {
  return posts.find((p) => p.subjectId === subjectId && p.eventType === "problem.submitted")?.summary ?? "";
}

/** What the person last said of a run's reply, read off the verdict notes in the transcript. */
function verdictOf(posts: readonly Post[], subjectId: string): boolean | null {
  for (let index = posts.length - 1; index >= 0; index -= 1) {
    const post = posts[index]!;
    if (post.eventType !== "feedback.verdict" || post.subjectId !== subjectId) continue;
    return post.summary.startsWith(tt("chat.verdictSaidAnswered"));
  }
  return null;
}

/**
 * The one line that stands for a folded command.
 *
 * The first line alone was `python3 -c "` three times in a row for three different scripts, because
 * an interpreter's launcher is all a script's first line holds. When the first line only opens the
 * script, the first line that says something — a comment if there is one, the first statement if
 * not — is set beside it, so the reader can tell the three apart without unfolding each.
 */
export function commandHeadline(lines: readonly string[]): string {
  const first = (lines[0] ?? "").trim();
  const opens = /(?:-c\s*["']?|["'`]|\\)$/.test(first) || /<<\s*-?\s*["']?\w+["']?/.test(first) || first.length < 12;
  let headline = first;
  if (opens) {
    const rest = lines.slice(1).map((line) => line.trim()).filter((line) => line !== "" && !/^["'`]$/.test(line));
    const said = rest.find((line) => /^(#|\/\/|--)\s*\S/.test(line)) ?? rest.find((line) => !/^(import|from|require|use|set)\b/.test(line)) ?? rest[0];
    if (said !== undefined) headline = `${first} … ${said.replace(/^(#|\/\/|--)\s*/, "")}`;
  }
  return headline.length > 240 ? `${headline.slice(0, 239)}…` : headline;
}

/**
 * Whether this post is the last thing said in its run, which is where a verdict belongs.
 *
 * The run's own ending counts: a verdict row drawn under the reply and above "Stopped after the
 * 5 minutes allowed" asked about a reply the note had not finished describing. Only a run that
 * replied at all gets a row; a run that ended with nothing said has nothing to judge.
 */
function closesTheReply(posts: readonly Post[], post: Post, ended: ReadonlySet<string>): boolean {
  if (!post.subjectId) return false;
  const closes = (p: Post): boolean => (p.author === "assistant" && p.eventType === "assistant_text") || RUN_ENDED.has(p.eventType);
  if (!closes(post)) return false;
  const mine = posts.filter((p) => p.subjectId === post.subjectId);
  if (!mine.some((p) => p.author === "assistant" && p.eventType === "assistant_text")) return false;
  /*
   * Not while the run is still going. Its last line so far is a progress note — "I'll start by
   * locating the PDF, then split the tasks" — and a verdict row under that asked whether a reply
   * had answered before the reply existed. The daemon says when a run ends; until it has, there is
   * nothing to judge.
   */
  if (!ended.has(post.subjectId)) return false;
  return [...mine].reverse().find(closes) === post;
}

/**
 * One press to carry on.
 *
 * A run cut by its time limit ends with a note naming the setting that would raise it, which sends
 * the person to Settings for a limit they may not want to change. The conversation already carries
 * the earlier turn to the next one, so a message asking the model to continue is the whole of what
 * is needed, and this sends it.
 */
function renderAskAgainRow(run: string, asked: string, askAgain: NonNullable<MessengerViewOptions["askAgain"]>): HTMLElement {
  const row = document.createElement("li");
  row.className = "space-post-plan";
  row.dataset.subjectId = run;
  const control = document.createElement("button");
  control.type = "button";
  control.className = "space-post-plan-button";
  control.dataset.askAgain = run;
  control.textContent = tt("journey.askAgain");
  control.setAttribute("aria-label", tt("journey.askAgainLabel"));
  control.addEventListener("click", () => askAgain(asked));
  row.append(control);
  return row;
}

function renderContinueRow(post: Post, continueRun: NonNullable<MessengerViewOptions["continueRun"]>): HTMLElement {
  const row = document.createElement("li");
  row.className = "space-post-plan";
  row.dataset.subjectId = post.subjectId ?? "";
  const control = document.createElement("button");
  control.type = "button";
  control.className = "space-post-plan-button";
  control.dataset.continueRun = post.subjectId ?? "";
  control.textContent = tt("chat.continueRun");
  control.setAttribute("aria-label", tt("chat.continueRunLabel"));
  control.addEventListener("click", () => {
    control.disabled = true;
    continueRun(tt("chat.continueMessage"));
  });
  row.append(control);
  return row;
}

/** One thing the model wrote while working, as a line of the folded notes. */
function workingNoteText(text: string): HTMLElement {
  const line = document.createElement("p");
  line.textContent = text;
  return line;
}

/** What the model wrote before its tool calls, folded into one line: it is how the answer was reached, not the answer. */
function renderWorkingNotes(notes: readonly string[], run: string): HTMLElement {
  const row = document.createElement("li");
  row.className = "working-notes";
  row.dataset.subjectId = run;
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = tt("journey.workingNotes");
  details.append(summary, ...notes.map((note) => workingNoteText(note)));
  row.append(details);
  return row;
}

function renderPost(post: Post, policy: MessengerViewOptions, previous?: Post, working = false, unanswered = false): HTMLElement {
  if (post.eventType === "goal.progress" || post.eventType === "run.approval_changed") {
    const row = document.createElement("li"); row.className = "run-control-note";
    row.dataset.postId = post.postId; row.dataset.subjectId = post.subjectId ?? "";
    const note = document.createElement("p"); note.textContent = post.summary; row.append(note);
    if (post.researchCheckpoint) {
      const details = document.createElement("details"), summary = document.createElement("summary");
      summary.textContent = tt("actions.notes");
      const checkpoint = document.createElement("p"); checkpoint.textContent = post.researchCheckpoint;
      const qualification = document.createElement("p"); qualification.className = "muted";
      qualification.textContent = tt("actions.qualification");
      details.append(summary, qualification, checkpoint);
      if (post.researchNextAction) { const next = document.createElement("p"); next.textContent = post.researchNextAction; details.append(next); }
      row.append(details);
    }
    return row;
  }

  if (post.eventType === "feedback.verdict") {
    const row = document.createElement("li"); row.className = "verdict-note"; row.dataset.postId = post.postId;
    row.dataset.subjectId = post.subjectId ?? "";
    const note = document.createElement("p"); note.textContent = post.summary; row.append(note); return row;
  }
  if (post.eventType === "reply.corrected") {
    // Why the reply below replaced the first: it declined the objective, it was a tool call written as
    // text and no answer at all, or it stated figures nothing in the run held, and the daemon asked again.
    const row = document.createElement("li");
    row.className = "run-control-note";
    row.dataset.postId = post.postId;
    row.dataset.corrected = post.subjectId ?? "";
    const note = document.createElement("p");
    note.className = "muted";
    note.textContent = post.correctionKind === "unfound_figures"
      ? tt("chat.replyCorrectedUnfoundFigures", { figures: (post.correctionFigures ?? []).join(", ") })
      : tt(
        post.correctionKind === "not_an_answer" ? "chat.replyCorrectedNotAnAnswer"
          : post.correctionKind === "echoed_note" ? "journey.replyCorrectedEchoedNote"
          : post.correctionKind === "incomplete_plan" ? "chat.replyCorrectedIncompletePlan"
            : "chat.replyCorrected",
      );
    row.append(note);
    return row;
  }
  /*
   * A run held, let go, or ended before words reached it: a line about the run, not a message in it.
   * Drawn like the routing note — small, and with nothing to copy or select — because a copy button on
   * "Paused." offers to take somewhere a sentence nobody would want to.
   */
  if (post.eventType === "paused" || post.eventType === "resumed" || post.eventType === "steer_undelivered") {
    const row = document.createElement("li");
    row.className = "run-control-note";
    row.dataset.postId = post.postId;
    if (post.eventType === "steer_undelivered") row.dataset.undelivered = "true";
    row.textContent = post.summary;
    return row;
  }
  if (post.eventType === "model_selected" && policy.detail !== "full") {
    // One line, no disclosure: who answered, without the arithmetic that chose them. While the run is
    // still at it, who is answering: the line is the run's status until the answer arrives.
    const row = document.createElement("li"); row.className = "model-routing-note"; row.dataset.postId = post.postId;
    const model = /^\S+\s+(\S+)/.exec(post.summary)?.[1] ?? "";
    const line = document.createElement("p"); line.className = "muted";
    line.textContent = !model ? post.summary : working ? tt("chat.workingWith", { model })
      // A run that failed before its model said a word was not answered by it: "Answered by ghost-three" stood
      // over "Configured model request failed" for a server that was never reached (2026-09-30).
      : unanswered ? tt("journey.didNotAnswer", { model }) : `${tt("journey.answeredBy")} ${model}`;
    if (working) row.setAttribute("role", "status");
    row.append(line); return row;
  }
  if (post.eventType === "model_selected") {
    const row = document.createElement("li"); row.className = "model-routing-note"; row.dataset.postId = post.postId;
    const details = document.createElement("details"), summary = document.createElement("summary"), explanation = document.createElement("p");
    summary.textContent = tt("chat.modelSelection"); explanation.textContent = post.summary; details.append(summary, explanation); row.append(details); return row;
  }

  const displayAuthor = (value: Post): string => policy.experience === "simple"
    ? value.author === policy.me ? tt("chat.you") : "Imbra"
    : value.author;
  const row = document.createElement("li");
  row.className = "space-post";
  row.dataset.postId = post.postId;
  row.dataset.subjectId = post.subjectId ?? post.problemId ?? "";
  row.dataset.kind = post.kind;
  row.dataset.author = post.author;
  if (needsYou(post)) row.dataset.needsYou = "true";
  if (policy.me !== null && post.author === policy.me) row.dataset.mine = "true";

  // Repeating a name against every line of a run makes a conversation hard to skim. An addressed
  // message always keeps its header, because "→ someone" is the part that changed.
  // Grouped only within one exchange. Two consecutive replies from *different* runs are two
  // separate answers, and hiding the second's author line made a lecture about metals read as the
  // continuation of a one-word reply to an unrelated question.
  const grouped =
    previous !== undefined &&
    displayAuthor(previous) === displayAuthor(post) &&
    previous.problemId === post.problemId &&
    !post.addressedTo;
  row.dataset.grouped = String(grouped);

  const avatar = document.createElement("span");
  avatar.className = "space-post-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = initialsOf(displayAuthor(post));

  const header = document.createElement("span");
  // Hidden from sight when grouped, kept in the tree regardless: a screen reader moving message by
  // message has no "the line above" to carry an author down from.
  header.className = grouped ? "space-post-header visually-hidden" : "space-post-header";
  const author = document.createElement("span");
  author.className = "space-post-author";
  author.textContent = policy.experience === "simple" ? displayAuthor(post)
    : post.addressedTo ? `${post.author} → ${post.addressedTo}` : post.author;
  const time = document.createElement("time");
  time.className = "space-post-time";
  time.dateTime = post.occurredAt;
  time.setAttribute(
    "title",
    post.status ? `${post.kind} · ${post.status} · ${post.occurredAt}` : `${post.kind} · ${post.occurredAt}`,
  );
  // The time alone. The status is the runtime's code (`budget_exhausted` beside "Stopped after the 1
  // second allowed…"), and every status that reaches a post is already said in words: the body says how a
  // run ended, and a message still sending carries its own note below. The code stays in the title.
  time.textContent = clockTime(post.occurredAt);
  header.append(author, time);
  if (post.executionLabel) {
    const environment = document.createElement("span"); environment.className = "muted";
    environment.textContent = post.executionLabel; environment.title = tt("actions.selected");
    header.append(environment);
  }

  const body = document.createElement(post.eventType === "assistant_text" || post.modelResponses || post.evidenceBrief ? "div" : "p");
  body.className = "space-post-body";
  if (!post.evidenceBrief && !post.modelResponses) body.dataset["copyText"] = post.summary;
  /*
   * A command is not prose, and must never be read as markdown.
   *
   * A delegate proposed `find … \( -name '*.ts' -o -name '*.tsx' \)`, and the emphasis rule paired
   * the two asterisks: the screen showed `-name '.ts' -o -name '.tsx'`, which matches only files
   * literally called `.ts`. Both asterisks were deleted, and `'*test*'` went the same way.
   *
   * On an approval line that is not a formatting complaint. Somebody deciding whether to allow a
   * command was shown a *different command* from the one that would run — the decision is made on
   * the displayed text, and the displayed text was wrong in a way nothing on screen indicated.
   *
   * The underscore rule could take a word-boundary guard because CommonMark draws that line too.
   * Asterisks cannot: `un*frozen*able` really is emphasis. The category error is upstream of the
   * rule — this text is a shell command and was never markdown.
   */
  if (post.evidenceBrief) {
    body.append(renderResearchEvidence(post.evidenceBrief, policy.draftEvidenceReview, policy.artifactUrl));
  } else if (post.modelResponses) {
    const judge = policy.judgeReply;
    // Each answer as a reply is drawn -- its lists, tables and a model's LaTeX -- not as one line of inline text.
    body.append(renderModelResponses(post.modelResponses, post.modelAnswers, (node, text) => renderScientificAnswer(node, text, renderInline), policy.artifactUrl,
      judge ? (runId) => renderVerdictRow(runId, post.modelVerdicts?.[runId] ?? null, judge, "div") : undefined, post.modelNotes));
  } else if (isCommandPost(post.eventType)) {
    body.classList.add("space-post-literal");
    // Keep the approval request visible and show the exact script when the reader expands it.
    const lines = post.summary.split("\n");
    if (lines.length > 4 || post.summary.length > 320) {
      body.textContent = commandHeadline(lines);
      const rest = document.createElement("details");
      rest.className = "space-post-code";
      const open = document.createElement("summary");
      open.textContent = tt("chat.showTheCode", { count: lines.length });
      const code = document.createElement("pre");
      code.textContent = post.summary;
      rest.append(open, code);
      body.append(rest);
    } else body.textContent = post.summary;
  } else if (post.eventType === "assistant_text") {
    renderScientificAnswer(body, withoutShownFigures(post), renderInline);
    // A cited item's id is for looking the passage up, not for reading.
    if (citesIds(post.summary ?? "")) quietItemIds(body, tt("chat.citedPassage"));
    // A file the answer names, and the run read, opens from the name.
    if (post.sourceFiles && policy.fileSource) {
      const source = policy.fileSource;
      linkSourceFiles(body, post.sourceFiles, (path, origin) => requestResourcePreview(origin, source(path)));
    }
  } else {
    renderInline(body, post.summary);
  }

  // Media shown where it was said. Listing a picture as `73475cb4…` in a table on another screen tells
  // a reader nothing about whether it is the one they meant.
  if (post.status === "sending") {
    // Not a spinner: a spinner says "working" without saying on what. This is the message itself,
    // marked as not yet acknowledged, which is the thing the reader is actually waiting on.
    row.dataset.pending = "true";
    const note = document.createElement("span");
    note.className = "muted";
    note.textContent = tt("chat.sending");
    header.append(note);
  } else if (post.eventType === "steered") {
    // Added while the run worked. Waiting until the model's next request carries it, and marked after
    // that too, because a message in the middle of an answer reads as out of order unless it says why.
    if (post.status === "waiting") row.dataset.pending = "true";
    const note = document.createElement("span");
    note.className = "muted";
    note.textContent = post.status === "waiting" ? tt("chat.waitingForNextStep") : tt("chat.addedMidRun");
    header.append(note);
  }

  const media = renderMedia(post, policy);
  if (media) body.append(media);

  row.append(avatar, header, body);
  if (post.teamReceipt) row.append(renderTeamReceipt(post.teamReceipt));
  if (post.codingActivity) row.append(renderCodingActivity(post.codingActivity));
  if (post.tokenUsage && policy.detail !== "minimal") row.append(renderTokenUsage(post.tokenUsage));

  // What the model was actually given, on the message it was given for. The packet is otherwise the
  // one part of the system nobody can inspect: the model sees it, the runtime built it, and the
  // person it was assembled for never does.
  // The context ledger stays reachable at standard, folded to one line; only minimal drops it.
  if (policy.detail !== "minimal" && (post.manifest || post.contextReceipt || post.configurationReceipt || post.modelConnectionReceipt)) {
    const details = document.createElement("details");
    details.className = "post-manifest";
    details.dataset["disclosureKey"] = "context";
    const summary = document.createElement("summary");
    // What it opens, not what the run was classified as. This read "Analyse raw data" — the routing
    // objective, hardcoded — so a person clicking it for an answer about analysing data got a token
    // ledger instead, and the one disclosure in the app that explains the system was the one mislabelled.
    summary.textContent = post.contextReceipt ? tt("chat.contextSourcesAndGaps") : post.configurationReceipt ? tt("chat.contextAgentAndSkills") : post.modelConnectionReceipt ? tt("chat.contextModelConnection") : manifestLabel(post.manifest ?? "");
    details.append(summary);
    if (post.modelConnectionReceipt) details.append(renderModelConnectionReceipt(post.modelConnectionReceipt));
    if (post.contextReceipt) details.append(renderContextReceipt(post.contextReceipt));
    if (post.configurationReceipt) details.append(renderConfigurationReceipt(post.configurationReceipt));
    if (post.manifest) {
      const raw = document.createElement("details");
      raw.dataset["disclosureKey"] = "context-materials";
      const label = document.createElement("summary"); label.textContent = manifestLabel(post.manifest);
      const pre = document.createElement("pre"); pre.textContent = post.manifest;
      raw.append(label, pre); details.append(raw);
    }
    row.append(details);
  }
  return row;
}

/**
 * The label on the context disclosure.
 *
 * The size of the change goes in the label rather than behind it: the question a reader has before
 * opening it is "did this message cost anything", and answering that without a click is most of the
 * value. The full itemisation is still one click away.
 *
 * The number in the manifest is a *change*, and this label used to print it as though it were the
 * amount — a context that shrank rendered as "What the model was given (-165 tokens)", which is not a
 * quantity anything can be given. Found on screen in the running app. So the label now says the size
 * first and the change second, which is both true and the order the question is asked in.
 */
function manifestLabel(manifest: string): string {
  const line = manifest.split("\n")[0] ?? "";
  const measured = /(\d+)\s*(?:→|->)\s*(\d+)\s*tokens?\s*\(([+-])(\d+)\)/.exec(line);
  if (!measured) return tt("chat.whatTheModelWasGiven4");
  const now = Number(measured[2]);
  const change = Number(measured[4]);
  const size = (now === 1 ? tt("chat.token", { now }) : tt("chat.tokens", { now }));
  // No change at all is worth saying plainly rather than as "0 more", which reads like a rounding.
  if (change === 0) return tt("chat.whatTheModelWasGiven3", { size });
  return (measured[3] === "-" ? tt("chat.whatTheModelWasGiven", { size, change }) : tt("chat.whatTheModelWasGiven2", { size, change }));
}
